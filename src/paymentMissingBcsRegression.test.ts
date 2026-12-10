import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeEditorData, updateEditorPerson } from "./bcsEditorData";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import type { SharedEditorBridge } from "./editorShared";
import { adoptRestoredBcsAttendance, applyPaymentBcsEdit, paymentBcsFingerprint, paymentBcsLiveSource, type PaymentBcsLiveBinding } from "./paymentBcsLive";
import { createPbdWorkspace } from "./pbdModel";
import { paymentCellLabel } from "./PaymentsWorkspace";
import { createPaymentsWorkspace, effectivePaymentDay, effectivePaymentStatus, restorePaymentsWorkspace, setPaymentDays, type PaymentsWorkspaceState } from "./paymentsModel";
import { resolvePaymentWorkspace } from "./paymentsWorkspaceState";
import { createBlock, emptyPerson } from "./structure";

const TODAY = "2026-12-09";
const YESTERDAY = "2026-12-08";
const TOMORROW = "2026-12-10";
const markers = ["ВІДП", "ВІДР", "ЛІК", "НАВЧ", "ПТЗ"] as const;

function persistedBcs(location: string, paymentDataDate: string | null, reportDate = TODAY) {
  const block = { ...createBlock("companyManagement"), id: "current-roster", slots: 1 };
  const data = normalizeEditorData([block], {
    "current-roster:0": { ...emptyPerson(block.id), fullName: "УМОВНИЙ Іван Тестович", rank: "солдат", location },
  });
  const payload = JSON.stringify({
    version: 1, unitName: "УМОВНА РОТА", reportDate, paymentDataDate,
    paymentDataFingerprint: paymentBcsFingerprint(data), structureType: "company", authorizedStrength: 1, ...data,
  });
  const restored = restoreWorkspaceDraft(JSON.parse(payload));
  if (!restored) throw new Error("Valid saved BCS fixture must restore");
  return restored;
}

function savedPayments(data: ReturnType<typeof persistedBcs>["data"]): PaymentsWorkspaceState {
  const state = createPaymentsWorkspace("2026-12", "УМОВНА РОТА", data);
  state.months["2026-12"].people[0].automaticDays = {
    [TODAY]: { status: "30", source: "bcs", bcsLocation: "ОХ", details: "Попередній автоматичний результат — 30.", sourceIds: [`bcs:${TODAY}:current-roster:0`] },
  };
  return restorePaymentsWorkspace(JSON.parse(JSON.stringify(state)));
}

function sourceBridge(data: ReturnType<typeof persistedBcs>["data"], binding: PaymentBcsLiveBinding, reportDate = TODAY): SharedEditorBridge {
  return {
    unitName: "УМОВНА РОТА", reportDate, data, commanderByBlock: {},
    ready: true, blocked: false, busy: false,
    paymentLiveSource: paymentBcsLiveSource(binding, true, false), paymentRosterData: data,
    paymentAccounting: binding.paymentAccounting,
    setUnitName: () => undefined, setReportDate: () => undefined,
  };
}

/** Exercise the persisted editor -> committed bridge -> payroll path, not a
 * preconstructed BCS snapshot which bypasses the broken source binding. */
function reopenAndCalculate(location: string, bindingDate: string | null, reportDate = TODAY, edit?: (state: PaymentsWorkspaceState) => PaymentsWorkspaceState) {
  const restored = persistedBcs(location, bindingDate, reportDate);
  const adopted = adoptRestoredBcsAttendance(restored.data, restored.draft.paymentDataDate, restored.draft.reportDate, restored.draft.paymentDataFingerprint);
  const bridge = sourceBridge(adopted.data, adopted.binding, reportDate);
  const state = edit ? edit(savedPayments(adopted.data)) : savedPayments(adopted.data);
  const result = resolvePaymentWorkspace(state, createPbdWorkspace(TODAY), TODAY, bridge, new Date()).state;
  return { state: result, person: result.months["2026-12"].people[0], bridge, data: adopted.data };
}

describe("saved BCS cannot disappear behind baseline 30", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-09T10:00:00Z")); });
  afterEach(() => vi.useRealTimers());

  for (const [label, bindingDate] of [["null", null], ["stale", YESTERDAY], ["future", TOMORROW]] as const) {
    it.each(markers)(`restores today's %s from saved BCS despite ${label} hidden binding, without reselecting a location`, (marker) => {
      const result = reopenAndCalculate(marker === "ПТЗ" ? "ПТЗ Новостав" : marker, bindingDate);
      expect(paymentCellLabel(result.person, TODAY)).toBe(marker);
      expect(effectivePaymentDay(result.person, TODAY)).toMatchObject({ source: "bcs", bcsLocation: marker === "ПТЗ" ? "ПТЗ Новостав" : marker });
      expect(effectivePaymentStatus(result.person, YESTERDAY)).toBeUndefined();
      expect(effectivePaymentStatus(result.person, TOMORROW)).toBeUndefined();
      expect(Object.keys(result.state.bcsSnapshots ?? {})).toEqual([TODAY]);
      const savedAgain = restorePaymentsWorkspace(JSON.parse(JSON.stringify(result.state)));
      expect(paymentCellLabel(resolvePaymentWorkspace(savedAgain, createPbdWorkspace(TODAY), TODAY, result.bridge, new Date()).state.months["2026-12"].people[0], TODAY)).toBe(marker);
    });
  }

  it("keeps a deliberately chosen manual 30 distinct from an obsolete automatic 30", () => {
    const result = reopenAndCalculate("ВІДП", null, TODAY, (state) => {
      const record = state.months["2026-12"];
      return { ...state, months: { ...state.months, "2026-12": setPaymentDays(record, record.people[0].id, [TODAY], "30") } };
    });
    expect(paymentCellLabel(result.person, TODAY)).toBe("30");
    expect(effectivePaymentDay(result.person, TODAY).source).toBe("manual");
    expect(result.person.automaticDays?.[TODAY]?.bcsLocation).toBe("ВІДП");
    const clearedMonth = setPaymentDays(result.state.months["2026-12"], result.person.id, [TODAY], "");
    expect(paymentCellLabel(clearedMonth.people[0], TODAY)).toBe("ВІДП");
  });

  it("never creates an automatic future payment, but preserves an explicit manual future choice", () => {
    const automatic = reopenAndCalculate("ВІДП", TOMORROW, TOMORROW);
    expect(effectivePaymentStatus(automatic.person, TOMORROW)).toBeUndefined();
    expect(automatic.state.bcsSnapshots?.[TOMORROW]).toBeUndefined();
    const manual = reopenAndCalculate("ВІДП", TOMORROW, TOMORROW, (state) => {
      const record = state.months["2026-12"];
      return { ...state, months: { ...state.months, "2026-12": setPaymentDays(record, record.people[0].id, [TOMORROW], "БР") } };
    });
    expect(effectivePaymentDay(manual.person, TOMORROW)).toMatchObject({ source: "manual", status: "БР" });
  });

  it("resolves a fresh same-day BCS edit in one calculation, with no effect roundtrip or duplicate people", () => {
    const { data } = persistedBcs("ОХ", null);
    const unbound: PaymentBcsLiveBinding = { paymentMetadataPending: false };
    const initial = resolvePaymentWorkspace(savedPayments(data), createPbdWorkspace(TODAY), TODAY, sourceBridge(data, unbound), new Date()).state;
    const previousPersonId = initial.months["2026-12"].people[0].id;
    // Opening Payments with an untouched, unbound roster is not the first BCS
    // edit. An obsolete generated result cannot activate baseline accounting.
    expect(paymentCellLabel(initial.months["2026-12"].people[0], TODAY)).toBe("");

    const editedData = updateEditorPerson(data, "current-roster", 0, { location: "ВІДП" });
    const editedBinding = applyPaymentBcsEdit(unbound, data, editedData, TODAY, true);
    const bridge = sourceBridge(editedData, editedBinding);
    const calculated = resolvePaymentWorkspace(initial, createPbdWorkspace(TODAY), TODAY, bridge, new Date()).state;
    const person = calculated.months["2026-12"].people[0];
    expect(paymentCellLabel(person, TODAY)).toBe("ВІДП");
    expect(effectivePaymentDay(person, TODAY)).toMatchObject({ source: "bcs", bcsLocation: "ВІДП" });
    expect(person.baseline30Windows).toEqual([{ from: TODAY, through: TODAY }]);
    expect(calculated.months["2026-12"].people).toHaveLength(1);
    expect(person.id).toBe(previousPersonId);
    expect(restorePaymentsWorkspace(JSON.parse(JSON.stringify(calculated)))).toEqual(calculated);
    expect(resolvePaymentWorkspace(calculated, createPbdWorkspace(TODAY), TODAY, bridge, new Date()).state).toBe(calculated);
  });

  it("is referentially idempotent for an unchanged restored proof, so React cannot start a save loop", () => {
    const result = reopenAndCalculate("ЛІК", null);
    const before = JSON.stringify(result.state);
    for (const timestamp of ["2026-12-09T10:00:00Z", "2026-12-09T10:00:00.001Z", "2026-12-09T12:30:00Z"]) {
      const repeated = resolvePaymentWorkspace(result.state, createPbdWorkspace(TODAY), TODAY, result.bridge, new Date(timestamp)).state;
      expect(repeated).toBe(result.state);
      expect(repeated.months["2026-12"].people.map((person) => person.id)).toEqual([result.person.id]);
      expect(JSON.stringify(repeated)).toBe(before);
    }
  });
});
