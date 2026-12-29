import { describe, expect, it } from "vitest";
import { assignEditorPerson, clearEditorSlot, normalizeEditorData, updateEditorPerson } from "./bcsEditorData";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { commitInlinePaymentNames } from "./paymentAliases";
import { recordPaymentBcsAccounting } from "./paymentBcsAccounting";
import { mergePaymentDuplicates } from "./paymentNames";
import { snapshotBcsPayments } from "./paymentSources";
import { buildPaymentReport, createPaymentsWorkspace, openPaymentsMonth, restorePaymentsWorkspace,
  serializePaymentsWorkspace, syncPaymentPeople, type PaymentsWorkspaceState } from "./paymentsModel";
import { mergePaymentBcsSnapshot, refreshPaymentWorkspace } from "./paymentsWorkspaceState";
import { createPbdWorkspace, pbdParticipants } from "./pbdModel";
import { createPbdCrew, createPbdMember, createPbdStrip, emptyPbdStructured } from "./pbdStructured";
import { createBlock, emptyPerson, peopleForExport } from "./structure";

const month = "2026-12", day = "2026-12-04", today = "2026-12-09", now = new Date(today + "T12:00:00Z");
const initial = "ТЕСТОВИЙ Адам", corrected = "ТЕСТОВИЙ Андрій";
const roster = (fullName = initial) => normalizeEditorData([
  { ...createBlock("companyManagement"), id: "a", slots: 2 }, { ...createBlock("crew"), id: "b", slots: 1 },
], { "a:0": { ...emptyPerson("a"), fullName, rank: "солдат", location: "ВІДП" } });
const reload = (state: PaymentsWorkspaceState) => restorePaymentsWorkspace(JSON.parse(serializePaymentsWorkspace(state)));
const payments = (data = roster()) => {
  const state = createPaymentsWorkspace(month, "Тест", data);
  const person = state.months[month].people[0];
  person.days[day] = "БР";
  person.dayMarkers = { "2026-12-05": "ЛІК" };
  person.taxId = "0000000001";
  person.paymentTableIds = ["local-test"];
  person.includedInReport = false;
  return mergePaymentBcsSnapshot(state, snapshotBcsPayments(day, data, "confirmed", now));
};

describe("name corrections in the payment ledger", () => {
  it("preserves identity across renaming and moving, payroll refresh, old PBD and reopening both workspaces", () => {
    const data = roster();
    const before = payments(data);
    const prior = before.months[month].people[0];
    const accounting = recordPaymentBcsAccounting(undefined, data, day);
    const pbd = createPbdWorkspace(today, "Тест");
    const crew = { ...createPbdCrew("Тест"), inBro: false, flightState: "none" as const,
      members: [createPbdMember(pbdParticipants(data)[0], today)] };
    pbd.days[today].structured = { ...emptyPbdStructured(), modes: { flight_operations: "structured" }, strips: [{ ...createPbdStrip(), crews: [crew] }] };
    const snapshot = structuredClone({ data, pbd, before });
    const updated = assignEditorPerson(data, { blockId: "a", index: 0 }, "b", { ...data.peopleBySlot["a:0"], fullName: corrected });
    const draft = restoreWorkspaceDraft({ version: 1, structureType: "company", reportDate: today, unitName: "Тест", authorizedStrength: 10, ...updated })!;
    const changed = draft.data;
    expect(changed.peopleBySlot["b:0"].paymentAliases).toEqual([{ sourceKey: "a:0", fullName: initial }]);
    expect(peopleForExport(changed.blocks, changed.peopleBySlot).every((row) => !row.paymentAliases)).toBe(true);
    expect(snapshotBcsPayments(today, changed, "confirmed", now).people[0]).not.toHaveProperty("paymentAliases");
    const ledger = recordPaymentBcsAccounting(accounting, changed, today, data);
    expect(ledger.people).toHaveLength(1);
    expect(ledger.people[0].changes[0].date).toBe(day);
    const resolved = refreshPaymentWorkspace(before, pbd, today, changed, ledger).state;
    for (const current of [resolved, reload(resolved), refreshPaymentWorkspace(reload(resolved), pbd, today, changed, ledger).state]) {
      expect(current.months[month].people).toHaveLength(1);
      const person = current.months[month].people[0];
      expect(person).toMatchObject({ id: prior.id, sourceKey: "b:0", fullName: corrected, days: prior.days,
        dayMarkers: prior.dayMarkers, taxId: prior.taxId, paymentTableIds: ["local-test"], includedInReport: false });
      expect(person.automaticDays?.[day]?.bcsLocation).toBe("ВІДП");
      expect(person.automaticDays?.[today]?.source).toBe("pbd");
      expect(person.baseline30Windows).toEqual([{ from: day, through: today }]);
      expect(buildPaymentReport(current.months[month], "duty").people[0]).not.toHaveProperty("paymentAliases");
    }
    expect(refreshPaymentWorkspace(resolved, pbd, today, changed, ledger).state).toBe(resolved);
    expect({ data, pbd, before }).toEqual(snapshot);
  });
  it("retains only committed inline names, including chained corrections, and updates already-open months", () => {
    const first = roster();
    const second = commitInlinePaymentNames(first, roster("ТЕСТОВИЙ Андр"));
    const last = updateEditorPerson(second, "a", 0, { fullName: corrected });
    const before = openPaymentsMonth(payments(first), "2026-11", "Тест", first);
    const after = refreshPaymentWorkspace(before, null, today, last).state;
    for (const item of Object.values(after.months)) {
      expect(item.people).toHaveLength(1);
      expect(item.people[0].fullName).toBe(corrected);
      expect(item.people[0].paymentAliases?.map((p) => p.fullName)).toEqual([initial, "ТЕСТОВИЙ Андр"]);
    }
    const repeated = syncPaymentPeople(after.months[month], last);
    expect(repeated.people[0].paymentAliases).toHaveLength(2);
    expect(repeated.people[0].days[day]).toBe("БР");
  });
  it("does not mistake slot reuse for a correction after exclusion or when loading an unrelated roster", () => {
    const old = roster();
    const before = payments(old);
    const vacant = clearEditorSlot(old, "a", 0);
    const fresh = assignEditorPerson(vacant, null, "a", { ...emptyPerson("a"), fullName: corrected });
    for (const source of [fresh, roster(corrected)]) {
      const after = refreshPaymentWorkspace(before, null, today, source).state.months[month];
      expect(after.people).toHaveLength(2);
      expect(after.people.find((person) => person.fullName === corrected)).toMatchObject({ taxId: "", days: {} });
      expect(after.people.find((person) => person.fullName === initial)?.days[day]).toBe("БР");
    }
  });
  it("keeps a correction reversible and does not merge a different current namesake", () => {
    const old = roster();
    const renamed = updateEditorPerson(old, "a", 0, { fullName: corrected });
    const first = refreshPaymentWorkspace(payments(old), null, today, renamed).state;
    const restored = updateEditorPerson(renamed, "a", 0, { fullName: initial });
    const back = refreshPaymentWorkspace(first, null, today, restored).state.months[month];
    expect(back.people).toHaveLength(1);
    expect(back.people[0]).toMatchObject({ fullName: initial, days: { [day]: "БР" } });
    const second = updateEditorPerson(renamed, "a", 1, { fullName: initial });
    const refreshed = refreshPaymentWorkspace(first, null, today, second).state.months[month];
    expect(refreshed.people).toHaveLength(2);
    expect(refreshed.people.find((p) => p.fullName === initial)?.days).toEqual({});
    expect(refreshed.people.find((p) => p.fullName === initial)?.automaticDays?.[day]).toBeUndefined();
    expect(refreshed.people.find((p) => p.fullName === corrected)?.automaticDays?.[day]?.bcsLocation).toBe("ВІДП");
  });
});

describe("legacy payment duplicates", () => {
  function duplicate() {
    const data = roster(corrected);
    const before = refreshPaymentWorkspace(payments(), null, today, data).state;
    const [old, keep] = before.months[month].people;
    keep.days[today] = "30Б";
    return { data, before, old, keep };
  }
  it("preserves both sets of decisions and does not recreate the old name from historical sources", () => {
    const { data, before, old, keep } = duplicate();
    const active = recordPaymentBcsAccounting(recordPaymentBcsAccounting(undefined, roster(), day), data, today, roster());
    const snapshot = structuredClone(before);
    const next = mergePaymentDuplicates(before, keep.id, old.id, data);
    const state = refreshPaymentWorkspace(reload(next), null, today, data, active).state;
    expect(state.months[month].people).toHaveLength(1);
    expect(state.months[month].people[0]).toMatchObject({ id: keep.id, fullName: corrected, taxId: old.taxId, dayMarkers: old.dayMarkers,
      includedInReport: false, days: { [day]: "БР", [today]: "30Б" }, paymentTableIds: ["local-test", old.id] });
    expect(state.months[month].people[0].automaticDays?.[day]?.bcsLocation).toBe("ВІДП");
    expect(before).toEqual(snapshot);
  });
  it("blocks conflicting identification, discipline and overlapping manual decisions", () => {
    const { data, before, old, keep } = duplicate();
    const merge = () => mergePaymentDuplicates(before, keep.id, old.id, data);
    expect(() => mergePaymentDuplicates(before, old.id, keep.id, data)).toThrow(/чинній картці/u);
    keep.taxId = "0000000002";
    expect(merge).toThrow(/різні ІПН/u);
    keep.taxId = "";
    keep.discipline = "АЛКО";
    old.discipline = "СЗЧ";
    expect(merge).toThrow(/дисциплінарні/u);
    keep.discipline = "";
    keep.dayMarkers = { [day]: "ПТЗ" };
    expect(merge).toThrow(/04.12.2026/u);
    expect(before.months[month].people).toHaveLength(2);
  });
  it("rejects malformed aliases and imported IDs during draft restoration", () => {
    const { before, old } = duplicate();
    old.paymentTableIds = ["", ""];
    expect(() => reload(before)).toThrow();
    old.paymentTableIds = ["valid"];
    old.paymentAliases = [{ sourceKey: "slot", fullName: "" }];
    expect(() => reload(before)).toThrow();
  });
});
