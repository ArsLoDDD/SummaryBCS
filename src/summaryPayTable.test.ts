import { describe, expect, it } from "vitest";
import type { PaymentTable, PaymentTablePerson } from "./paymentTable";
import { changePayDays, indexPaySources, newSummaryPay, payMonthRows } from "./summaryPayModel";
import { payReportPreview } from "./summaryPayReport";
import { payPersonId, restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import { applyPayTable, preparePayTable, removePayTable } from "./summaryPayTable";
import type { PayBcsFile, SummaryPayState } from "./summaryPayTypes";

const month = "2026-12", now = month + "-31";
const date = (n: number) => month + "-" + String(n).padStart(2, "0");
const original = "ОСОБА Макет", corrected = "ОСОБА Макетна";
const id = payPersonId(original);
const entry = (patch: Partial<PaymentTablePerson> = {}): PaymentTablePerson => ({
  id: "row-a", fullName: original, rank: "Звання", position: "Посада", unitName: "Група", includedInReport: true,
  category: "regular", discipline: "", days: { [date(1)]: "БР", [date(2)]: "БР30", [date(3)]: "ВІДП", [date(4)]: "ПУСТО" },
  ...patch,
});
const table = (...people: PaymentTablePerson[]): PaymentTable => ({ month, unitName: "Один", people });
const bcs = (when: string, ...names: string[]): PayBcsFile => ({
  kind: "bcs", date: when, fileName: "Зведений.xlsx", warnings: [],
  people: names.map((fullName) => ({ fullName, rank: "Звання", position: "Посада", location: "ШТАБ", unit: "Один" })),
});
const base = (): SummaryPayState => ({ ...newSummaryPay(), month });
const reload = (s: SummaryPayState) => restoreSummaryPay(JSON.parse(serializeSummaryPay(s)));
const merge = (state: SummaryPayState, ...people: PaymentTablePerson[]) => applyPayTable(preparePayTable(state, table(...people), now), new Set());
const choices = (s: SummaryPayState) => payMonthRows(s, undefined, now)[0].cells.map((cell) => cell.choice);

describe("Місячна таблиця Редактора в Зведенні", () => {
  it("imports on confirmation only, without BCS, and makes rows available to manual changes and reports", () => {
    const before = { ...base(), month: "2027-01" };
    const loaded = table(entry(), entry({ fullName: "ЗРАЗОК Данило", category: "attached", id: "b" }));
    const snapshot = structuredClone([before, loaded]);
    const plan = preparePayTable(before, loaded, now);
    expect(plan.added).toHaveLength(2);
    expect(plan.filled).toBe(8);
    const state = reload(applyPayTable(plan, new Set()));
    expect([before, loaded]).toEqual(snapshot);
    expect(state.month).toBe(month);
    expect(state.files).toEqual([]);
    expect(choices(state).slice(0, 5)).toEqual(["БР", "БР30", "ВІДП", "ПУСТО", undefined]);
    const index = indexPaySources(state.files, month, state.editorTables?.[month]);
    const rows = payMonthRows(state, index, now);
    expect(index.bcsDays.size).toBe(0);
    expect(rows[0].cells[0].bcs).toBeUndefined();
    expect(rows[0].firstSeen).toBe("");
    expect(rows[0].cells[0].imported).toBe("БР");
    const preview = payReportPreview(state, rows, index, index.units, [], "", ["100", "30"]);
    expect(preview.people.map((row) => row.category)).toEqual(["regular", "attached"]);
    expect(preview.people[0]).toMatchObject({ rank: "Звання", position: "Посада", days: { [date(1)]: "БР", [date(2)]: "БР30" } });
    const edited = changePayDays(state, id, date(2), date(2), "30Б");
    expect(choices(edited)[1]).toBe("30Б");
    expect(choices(changePayDays(edited, id, date(2), date(2), undefined))[1]).toBe("БР30");
    expect(payMonthRows({ ...state, month: before.month })).toHaveLength(0);
  });

  it("merges different units, skips repeats and blank cells, and replaces only selected conflicts", () => {
    const first = merge(base(), entry());
    const repeated = merge(first, entry());
    expect(repeated).toBe(first);
    const plan = preparePayTable(first, table(entry({ days: { [date(1)]: "30Б", [date(4)]: "30", [date(5)]: "НАВЧ" } })), now);
    expect(plan.conflicts).toHaveLength(2);
    expect(choices(applyPayTable(plan, new Set())).slice(0, 5)).toEqual(["БР", "БР30", "ВІДП", "ПУСТО", "НАВЧ"]);
    const accepted = applyPayTable(plan, new Set([0]));
    expect(choices(accepted).slice(0, 5)).toEqual(["30Б", "БР30", "ВІДП", "ПУСТО", "НАВЧ"]);
    expect(choices(first)[0]).toBe("БР");
    const second = { ...table(entry({ id: "b", fullName: "ЗРАЗОК Інший" })), unitName: "Два" };
    expect(payMonthRows(applyPayTable(preparePayTable(accepted, second), new Set())).map((r) => r.unit)).toEqual(["Один", "Два"]);
  });

  it("keeps manual days, sanctions and service periods even when all differences are accepted", () => {
    const state: SummaryPayState = { ...base(), files: [bcs(date(3), original)],
      profiles: { [id]: { periods: [{ from: date(2) }] } },
      edits: { [id]: { [date(2)]: "30Б" } },
      reportPeople: { [id]: { taxId: "Макет", sanctions: { [month]: { order: "Зразок", unit: "Один", from: date(4), through: date(4) } } } },
    };
    const plan = preparePayTable(state, table(entry()), now);
    expect(plan.protectedDays).toBe(3);
    expect(plan.conflicts).toHaveLength(1);
    expect(choices(applyPayTable(plan, new Set()))[2]).toBe("30");
    const next = reload(applyPayTable(plan, new Set([0])));
    expect(choices(next).slice(0, 4)).toEqual([undefined, "30Б", "ВІДП", undefined]);
    expect(next.reportPeople).toEqual(state.reportPeople);
    const removed = removePayTable(next, month);
    expect(choices(removed)[2]).toBe("30");
    expect(removed.edits).toEqual(state.edits);
  });

  it("keeps one card after a corrected export, including old BCS evidence and manual entries", () => {
    const first = merge({ ...base(), files: [bcs(date(10), original)] }, entry());
    const edited = changePayDays(first, id, date(5), date(5), "ЛІК");
    const plan = preparePayTable(edited, table(entry({ fullName: corrected, days: { [date(6)]: "30Б" } })), now);
    expect(plan.renamed).toEqual([original + " → " + corrected]);
    const next = reload(applyPayTable(plan, new Set()));
    const after = { ...next, files: [...next.files, bcs(date(11), corrected)] };
    const rows = payMonthRows(after, undefined, now);
    expect(rows).toHaveLength(1);
    expect(rows[0].fullName).toBe(corrected);
    expect(choices(after).slice(0, 6)).toEqual(["БР", "БР30", "ВІДП", "ПУСТО", "ЛІК", "30Б"]);
    expect(choices(after).slice(9, 11)).toEqual(["30", "30"]);
    expect(payMonthRows({ ...next, files: [bcs(date(11), original, corrected)] }, undefined, now)).toHaveLength(2);
  });

  it("skips excluded, disciplinary and ambiguous rows rather than inferring an entitlement", () => {
    const state = base();
    const people = [entry({ discipline: "АЛКО" }), entry({ id: "b", fullName: "ЗРАЗОК Другий", includedInReport: false }),
      entry({ id: "c", fullName: "ПОВТОР Картка" }), entry({ id: "d", fullName: "Повтор  КАРТКА" })];
    const plan = preparePayTable(state, table(...people), now);
    expect(plan.skipped).toHaveLength(4);
    expect(applyPayTable(plan, new Set())).toBe(state);
    const other = merge(state, entry());
    expect(merge(other, entry({ id: "other" }))).toBe(other);
  });

  it("follows successive corrections even when the BCS arrives before the next table", () => {
    const first = merge({ ...base(), files: [bcs(date(10), original)] }, entry());
    const withBcs = { ...first, files: [...first.files, bcs(date(11), corrected)] };
    const second = merge(withBcs, entry({ fullName: corrected }));
    const third = reload(merge(second, entry({ fullName: "ОСОБА Уточнена" })));
    expect(payMonthRows(third, undefined, now).map((r) => r.fullName)).toEqual(["ОСОБА Уточнена"]);
    expect(choices(third).slice(9, 11)).toEqual(["30", "30"]);
    const conflicting = { ...first, files: [bcs(date(10), original, corrected)] };
    expect(merge(conflicting, entry({ fullName: corrected }))).toBe(conflicting);
  });

  it("keeps matching source days, and requires a manual decision for a disciplinary BCS status in either import order", () => {
    const blocked = bcs(date(2), original);
    blocked.people[0].location = "СЗЧ";
    const files = [bcs(date(1), original), blocked];
    const person = entry({ days: { [date(1)]: "30", [date(2)]: "БР" } });
    const first = merge({ ...base(), files }, person);
    expect(choices({ ...first, files: [] }).slice(0, 2)).toEqual(["30", undefined]);
    expect(choices({ ...merge(base(), person), files }).slice(0, 2)).toEqual(["30", undefined]);
  });

  it("rejects foreign dates, duplicate identifiers and damaged stored editor data", () => {
    const state = base();
    expect(() => merge(state, entry({ days: { "2027-01-01": "БР" } }))).toThrow();
    expect(() => merge(state, entry(), entry())).toThrow();
    const raw = JSON.parse(serializeSummaryPay(merge(state, entry())));
    raw.editorTables[month][0].days["2026-11-30"] = "БР";
    expect(() => restoreSummaryPay(raw)).toThrow();
  });
});
