import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeEditorData, updateEditorPerson } from "./bcsEditorData";
import { createBlock, emptyPerson } from "./structure";
import { createPbdWorkspace } from "./pbdModel";
import { createPaymentsWorkspace, effectivePaymentDay, effectivePaymentStatus, paymentCounts, restorePaymentsWorkspace, setPaymentDays, updatePaymentMonth } from "./paymentsModel";
import { mergeLivePaymentBcsSource, refreshPaymentWorkspace } from "./paymentsWorkspaceState";
import { recordPaymentBcsAccounting } from "./paymentBcsAccounting";

function roster() {
  const block = { ...createBlock("companyManagement"), id: "roster", slots: 1 };
  return normalizeEditorData([block], { "roster:0": { ...emptyPerson(block.id), fullName: "УМОВНИЙ Іван", rank: "солдат", location: "ОХ" } });
}

describe("forward-only default and actual BCS status integration", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-09T10:00:00Z")); });
  afterEach(() => vi.useRealTimers());

  it("starts at today without inventing dated BCS or filling old and future blanks", () => {
    const data = roster();
    const initial = createPaymentsWorkspace("2026-12", "УМОВНА РОТА", data);
    const result = refreshPaymentWorkspace(initial, createPbdWorkspace("2026-12-09"), "2026-12-09", data, recordPaymentBcsAccounting(undefined, data, "2026-12-09")).state;
    const person = result.months["2026-12"].people[0];
    expect(effectivePaymentStatus(person, "2026-12-08")).toBeUndefined();
    expect(effectivePaymentStatus(person, "2026-12-09")).toBe("30");
    expect(effectivePaymentStatus(person, "2026-12-10")).toBeUndefined();
    expect(effectivePaymentDay(person, "2026-12-09")).toMatchObject({ source: "default", sourceIds: [] });
    expect(result.bcsSnapshots ?? {}).toEqual({});
    expect(person.automaticDays?.["2026-12-09"]).toBeUndefined();
    expect(paymentCounts(person, "2026-12").thirty).toBe(1);
    expect(restorePaymentsWorkspace(JSON.parse(JSON.stringify(result)))).toEqual(result);
  });

  it("does not copy tomorrow's leave to today, but an actual selected-day leave replaces the base", () => {
    const data = updateEditorPerson(roster(), "roster", 0, { location: "ВІДП" });
    let state = createPaymentsWorkspace("2026-12", "УМОВНА РОТА", data);
    state = mergeLivePaymentBcsSource(state, { date: "2026-12-10", data }, new Date());
    state = refreshPaymentWorkspace(state, createPbdWorkspace("2026-12-09"), "2026-12-09", data, recordPaymentBcsAccounting(undefined, data, "2026-12-09")).state;
    expect(effectivePaymentStatus(state.months["2026-12"].people[0], "2026-12-09")).toBe("30");
    state = mergeLivePaymentBcsSource(state, { date: "2026-12-09", data }, new Date());
    state = refreshPaymentWorkspace(state, createPbdWorkspace("2026-12-09"), "2026-12-09", data).state;
    const person = state.months["2026-12"].people[0];
    expect(effectivePaymentDay(person, "2026-12-09")).toMatchObject({ source: "bcs", bcsLocation: "ВІДП" });
    expect(effectivePaymentStatus(person, "2026-12-09")).toBe("ПУСТО");
    expect(paymentCounts(person, "2026-12").thirty).toBe(0);
  });

  it("preserves an explicit manual choice over the current-day default", () => {
    const data = roster();
    let state = createPaymentsWorkspace("2026-12", "УМОВНА РОТА", data);
    const id = state.months["2026-12"].people[0].id;
    state = updatePaymentMonth(state, (month) => setPaymentDays(month, id, ["2026-12-09"], "БР"));
    state = refreshPaymentWorkspace(state, createPbdWorkspace("2026-12-09"), "2026-12-09", data).state;
    expect(effectivePaymentDay(state.months["2026-12"].people[0], "2026-12-09")).toMatchObject({ source: "manual", status: "БР" });
  });
});
