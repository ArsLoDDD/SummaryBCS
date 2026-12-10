import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeEditorData } from "./bcsEditorData";
import { createBlock, emptyPerson } from "./structure";
import { createPaymentsWorkspace, effectivePaymentDay, effectivePaymentStatus, openPaymentsMonth, paymentCounts, buildPaymentReport, restorePaymentsWorkspace, setPaymentDays } from "./paymentsModel";
import { refreshPaymentWorkspace as refreshWorkspace } from "./paymentsWorkspaceState";
import { recordPaymentBcsAccounting, type PaymentBcsAccounting } from "./paymentBcsAccounting";
let accounting: PaymentBcsAccounting | undefined;
// These policy tests explicitly commit a BCS roster before each observation.
const refreshPaymentWorkspace: typeof refreshWorkspace = (state, pbd, today, data) => {
  if (data) accounting = recordPaymentBcsAccounting(accounting, data, today);
  return refreshWorkspace(state, pbd, today, data, accounting);
};
const day = (date: string) => { vi.setSystemTime(new Date(date + "T12:00:00Z")); return date; };
function roster(names = ["ПРИКЛАД Іван"], id = "crew") {
  const block = { ...createBlock("crew"), id, slots: Math.max(1, names.length) };
  return normalizeEditorData([block], Object.fromEntries(names.map((fullName, index) => [`${id}:${index}`, { ...emptyPerson(id), fullName, rank: "солдат", location: "ОХ" }])));
}
beforeEach(() => { accounting = undefined; vi.useFakeTimers(); day("2026-12-09"); });
afterEach(() => vi.useRealTimers());
describe("forward-only baseline30 policy", () => {
  it("starts today, stays compact and has no attendance proof", () => {
    const data = roster(); const state = createPaymentsWorkspace("2026-12", "Рота", data);
    const result = refreshPaymentWorkspace(state, null, day("2026-12-09"), data).state;
    const person = result.months["2026-12"].people[0];
    expect(person.baseline30Windows).toEqual([{ from: "2026-12-09", through: "2026-12-09" }]);
    expect(person.automaticDays).toEqual({}); expect(result.bcsSnapshots).toBeUndefined();
    expect(effectivePaymentDay(person, "2026-12-09")).toMatchObject({ status: "30", source: "default", sourceIds: [] });
    expect(effectivePaymentStatus(person, "2026-12-08")).toBeUndefined();
    expect(effectivePaymentStatus(person, "2026-12-10")).toBeUndefined();
    expect(refreshPaymentWorkspace(result, null, "2026-12-09", data).state).toBe(result);
    expect(restorePaymentsWorkspace(structuredClone(result))).toEqual(result);
  });
  it("freezes removed people and never fills a removal/rejoin gap", () => {
    const data = roster(); let state = refreshPaymentWorkspace(createPaymentsWorkspace("2026-12", "Рота", data), null, day("2026-12-09"), data).state;
    state = refreshPaymentWorkspace(state, null, day("2026-12-10"), roster([])).state;
    expect(state.months["2026-12"].people[0].baseline30Active).toBe(false);
    state = refreshPaymentWorkspace(state, null, day("2026-12-12"), data).state;
    const person = state.months["2026-12"].people[0];
    expect(person.baseline30Windows).toEqual([{ from: "2026-12-09", through: "2026-12-09" }, { from: "2026-12-12", through: "2026-12-12" }]);
    expect(effectivePaymentStatus(person, "2026-12-10")).toBeUndefined(); expect(effectivePaymentStatus(person, "2026-12-11")).toBeUndefined();
    expect(effectivePaymentStatus(person, "2026-12-12")).toBe("30");
  });
  it("does not apply defaults to a never-current historical row, and a new person starts on their own first seen date", () => {
    const data = roster(); let state = createPaymentsWorkspace("2026-12", "Рота", data);
    state.months["2026-12"].people.push({ ...state.months["2026-12"].people[0], id: "historical", sourceKey: "old:0", sourceName: "ІСТОРИЧНИЙ ПЕТРО", fullName: "ІСТОРИЧНИЙ Петро", days: {} });
    state = refreshPaymentWorkspace(state, null, day("2026-12-09"), data).state;
    expect(state.months["2026-12"].people.find((person) => person.id === "historical")?.baseline30Windows).toBeUndefined();
    state = refreshPaymentWorkspace(state, null, day("2026-12-12"), roster(["ПРИКЛАД Іван", "НОВИЙ Андрій"])).state;
    const added = state.months["2026-12"].people.find((person) => person.fullName === "НОВИЙ Андрій")!;
    expect(added.baseline30Windows).toEqual([{ from: "2026-12-12", through: "2026-12-12" }]);
    expect(effectivePaymentStatus(added, "2026-12-11")).toBeUndefined();
  });
  it("carries continuous policy across months without restarting at the late opening date or backfilling before activation", () => {
    const data = roster(); let state = refreshPaymentWorkspace(createPaymentsWorkspace("2026-12", "Рота", data), null, day("2026-12-09"), data).state;
    state = openPaymentsMonth(state, "2027-01", "Рота", data);
    state = refreshPaymentWorkspace(state, null, day("2027-01-23"), data).state;
    expect(effectivePaymentStatus(state.months["2027-01"].people[0], "2027-01-01")).toBe("30");
    expect(paymentCounts(state.months["2027-01"].people[0], "2027-01").thirty).toBe(23);
    expect(effectivePaymentStatus(state.months["2026-12"].people[0], "2026-12-08")).toBeUndefined();
    expect(paymentCounts(state.months["2026-12"].people[0], "2026-12").thirty).toBe(23);
  });
  it("keeps a unique moved person's defaults and manual decisions", () => {
    const data = roster(); let state = refreshPaymentWorkspace(createPaymentsWorkspace("2026-12", "Рота", data), null, day("2026-12-09"), data).state;
    const id = state.months["2026-12"].people[0].id;
    state.months["2026-12"] = setPaymentDays(state.months["2026-12"], id, ["2026-12-09"], "ПУСТО");
    state = refreshPaymentWorkspace(state, null, day("2026-12-10"), roster(["ПРИКЛАД Іван"], "other")).state;
    expect(state.months["2026-12"].people).toHaveLength(1);
    expect(state.months["2026-12"].people[0].id).toBe(id);
    expect(effectivePaymentStatus(state.months["2026-12"].people[0], "2026-12-09")).toBe("ПУСТО");
    expect(effectivePaymentStatus(state.months["2026-12"].people[0], "2026-12-10")).toBe("30");
  });
  it("never shows future automatic defaults from an imported window or clock rollback, but preserves manual future choices", () => {
    const data = roster(); let state = refreshPaymentWorkspace(createPaymentsWorkspace("2026-12", "Рота", data), null, day("2026-12-09"), data).state;
    state = refreshPaymentWorkspace(state, null, day("2026-12-15"), data).state;
    const person = state.months["2026-12"].people[0]; const windows = structuredClone(person.baseline30Windows);
    day("2026-12-10");
    expect(effectivePaymentStatus(person, "2026-12-11")).toBeUndefined(); expect(person.baseline30Windows).toEqual(windows);
    person.days["2026-12-11"] = "БР";
    expect(effectivePaymentStatus(person, "2026-12-11")).toBe("БР");
  });
  it("keeps real source facts and explicit monthly decisions above defaults, with consistent totals and native report", () => {
    const data = roster(); const state = refreshPaymentWorkspace(createPaymentsWorkspace("2026-12", "Рота", data), null, day("2026-12-09"), data).state;
    const month = state.months["2026-12"]; const person = month.people[0];
    person.automaticDays = { "2026-12-09": { status: "БР", source: "pbd", details: "Реальний політ", sourceIds: ["pbd:2026-12-09:flight"] } };
    expect(effectivePaymentDay(person, "2026-12-09").source).toBe("pbd");
    expect(paymentCounts(person, "2026-12").hundred).toBe(1);
    expect(buildPaymentReport(month, "duty").people[0].days["2026-12-09"]).toBe("БР");
    person.discipline = "СЗЧ"; expect(effectivePaymentStatus(person, "2026-12-09")).toBe("ПУСТО");
  });
  it("rejects malformed, overlapping, unsorted or oversized baseline metadata without changing old drafts", () => {
    const data = roster(); const valid = refreshPaymentWorkspace(createPaymentsWorkspace("2026-12", "Рота", data), null, day("2026-12-09"), data).state;
    for (const patch of [
      { baseline30Windows: [{ from: "bad", through: "2026-12-09" }] },
      { baseline30Windows: [{ from: "2026-12-10", through: "2026-12-09" }] },
      { baseline30Windows: [{ from: "2026-12-09", through: "2026-12-10" }, { from: "2026-12-10", through: "2026-12-12" }] },
      { baseline30Windows: Array.from({ length: 1001 }, () => ({ from: "2026-12-09", through: "2026-12-09" })) },
      { baseline30Active: "yes" },
    ]) { const broken = structuredClone(valid); Object.assign(broken.months["2026-12"].people[0], patch); expect(() => restorePaymentsWorkspace(broken)).toThrow(); }
    const legacy = createPaymentsWorkspace("2026-12", "Рота", data);
    expect(restorePaymentsWorkspace(structuredClone(legacy))).toEqual(legacy);
  });
  it("does not grant defaults to an ambiguous exactduplicate or merge its historical decisions", () => {
    const data = roster(); let state = refreshPaymentWorkspace(createPaymentsWorkspace("2026-12", "Рота", data), null, day("2026-12-09"), data).state;
    const original = state.months["2026-12"].people[0];
    original.days["2026-12-09"] = "БР";
    state.months["2026-12"].people.push({ ...original, id: "ambiguous-copy", days: { "2026-12-10": "ПУСТО" }, baseline30Windows: undefined, baseline30Active: undefined });
    const before = structuredClone(state);
    state = refreshPaymentWorkspace(state, null, day("2026-12-10"), data).state;
    const saved = state.months["2026-12"].people.find((person) => person.id === original.id)!;
    const duplicate = state.months["2026-12"].people.find((person) => person.id === "ambiguous-copy")!;
    expect(saved.baseline30Windows).toEqual([{ from: "2026-12-09", through: "2026-12-09" }]);
    expect(saved.baseline30Active).toBe(false);
    expect(saved.days).toEqual(before.months["2026-12"].people[0].days);
    expect(effectivePaymentStatus(saved, "2026-12-10")).toBeUndefined();
    expect(duplicate.baseline30Windows).toBeUndefined();
    expect(duplicate.days).toEqual({ "2026-12-10": "ПУСТО" });
    expect(refreshPaymentWorkspace(state, null, "2026-12-10", data).state).toBe(state);
  });
});
