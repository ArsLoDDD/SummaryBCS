import { describe, expect, it } from "vitest";
import type { PaymentTable, PaymentTablePerson } from "./paymentTable";
import { changePayDays, indexPaySources, newSummaryPay, payMonthRows } from "./summaryPayModel";
import { payReportPreview } from "./summaryPayReport";
import { payPersonId, restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import { applyPayTable, preparePayTable } from "./summaryPayTable";
import { buildSharedTable } from "./summaryPayTransfer";
import type { SummaryPayState } from "./summaryPayTypes";

const month = "2026-12", last = month + "-31";
const day = (d: number) => month + "-" + String(d).padStart(2, "0");
const first = "1 рота", second = "2 рота";
const names = ["МАКЕТ Іван", "ПРИКЛАД Олена"];
const id = payPersonId(names[0]);
const empty = (): SummaryPayState => ({ ...newSummaryPay(), month });
const index = (s: SummaryPayState) => indexPaySources(s.files, month, s.editorTables?.[month]);
const rows = (s: SummaryPayState) => payMonthRows(s, index(s), last);
const reload = (s: SummaryPayState) => restoreSummaryPay(JSON.parse(serializeSummaryPay(s)));
const file = (unit: string, days: PaymentTablePerson["days"], prefix = unit): PaymentTable => ({
  month, unitName: unit,
  people: names.map((fullName, i) => ({
    id: prefix + "-" + i, fullName, unitName: "Взвод", rank: "Звання", position: "Посада",
    category: "regular", includedInReport: true, discipline: "", days,
  })),
});
const a = file(first, { [day(1)]: "30", [day(2)]: "30", [day(3)]: "БР" });
const b = file(second, { [day(4)]: "БР", [day(5)]: "БР30" });
const merge = (s: SummaryPayState, t: PaymentTable) => reload(applyPayTable(preparePayTable(s, t, last), new Set()));
const report = (s: SummaryPayState, unit: string) => payReportPreview(s, rows(s), index(s), index(s).units, [], unit, ["100", "30", "10"]);

describe("Виплати з двох Excel-таблиць Редактора", () => {
  it.each([false, true])("keeps both people's own company days in either order, reversed=%s", (reverse) => {
    const [one, two] = reverse ? [b, a] : [a, b];
    const s = merge(merge(empty(), one), two);
    expect(rows(s)).toHaveLength(2);
    expect(index(s).units).toEqual(expect.arrayContaining([first, second]));
    for (const row of rows(s)) {
      expect(row.cells.filter((c) => c.choice).map((c) => c.unit)).toEqual([first, first, first, second, second]);
    }
    expect(report(s, first).people.map((p) => p.days)).toEqual(a.people.map((p) => p.days));
    expect(report(s, second).people.map((p) => p.days)).toEqual(b.people.map((p) => p.days));
    expect(report(s, "").counts["100"]).toEqual({ people: 2, days: 4 });
    expect(report(s, "").counts["30"]).toEqual({ people: 2, days: 6 });
    const shared = buildSharedTable(s, rows(s), index(s));
    const copy = reload(applyPayTable(preparePayTable(empty(), shared, last), new Set()));
    expect(rows(copy).map((r) => r.cells.map((c) => [c.unit, c.choice])))
      .toEqual(rows(s).map((r) => r.cells.map((c) => [c.unit, c.choice])));
    expect(merge(merge(s, a), b)).toEqual(s);
    expect(rows(s)[0].cells.slice(5).every((c) => c.unit === second && !c.choice)).toBe(true);
    const edited = changePayDays(s, id, day(2), day(5), "30Б", second);
    expect(rows(edited)[0].cells.slice(0, 5).map((c) => c.choice)).toEqual(["30", "30", "БР", "30Б", "30Б"]);
  });

  it.each([true, false])("offers the owner for equal and different codes, with same IDs=%s", (sameId) => {
    const s = merge(empty(), a);
    const snapshot = structuredClone(s);
    const incoming = file(second, { [day(2)]: "30", [day(3)]: "БР30", [day(4)]: "БР" }, sameId ? first : second);
    const plan = preparePayTable(s, incoming, last);
    expect(plan.skipped).toEqual([]);
    expect(plan.conflicts).toHaveLength(4);
    expect(plan.conflicts[0]).toMatchObject({ currentUnit: first, incomingUnit: second, date: day(2), current: "30", incoming: "30" });
    const pick = reload(applyPayTable(plan, new Set([0, 3])));
    const keep = reload(applyPayTable(plan, new Set()));
    expect(s).toEqual(snapshot);
    expect(rows(keep).map((r) => r.cells.slice(0, 4).map((c) => c.unit))).toEqual(Array(2).fill([first, first, first, second]));
    expect(rows(pick)[0].cells.slice(0, 4).map((c) => [c.unit, c.choice]))
      .toEqual([[first, "30"], [second, "30"], [first, "БР"], [second, "БР"]]);
    expect(rows(pick)[1].cells.slice(0, 4).map((c) => [c.unit, c.choice]))
      .toEqual([[first, "30"], [first, "30"], [second, "БР30"], [second, "БР"]]);
    const again = preparePayTable(pick, a, last);
    expect(again.conflicts.map((c) => c.date)).toEqual([day(2), day(3)]);
    expect(again.conflicts[0]).toMatchObject({ currentUnit: second, incomingUnit: first });
  });

  it("keeps local dates, explicit unit periods, manual days and sanctions, and still links a corrected second ID", () => {
    const s = merge(empty(), a);
    s.profiles[id] = { periods: [{ from: day(2), through: day(6) }], units: [{ from: day(5), through: day(5), unit: first }] };
    s.reportPeople = { [id]: { sanctions: { [month]: { order: "Макет", unit: first, from: day(6), through: day(6) } } } };
    s.edits[id] = { [day(2)]: "ЛІК" };
    const t = file(second, { [day(1)]: "30", [day(2)]: "30", [day(4)]: "БР", [day(5)]: "30", [day(6)]: "БР" });
    const plan = preparePayTable(s, t, last);
    expect(plan.protectedDays).toBe(3);
    const next = reload(applyPayTable(plan, new Set()));
    const changed = structuredClone(t);
    changed.people[0].fullName = "МАКЕТ Іван Іванович";
    const corrected = merge(next, changed);
    expect(rows(corrected)).toHaveLength(2);
    const row = rows(corrected).find((r) => r.id === id)!;
    expect(row.fullName).toBe(changed.people[0].fullName);
    expect(row.cells.slice(0, 6).map((c) => c.choice)).toEqual([undefined, "ЛІК", "БР", "БР", "30", undefined]);
    expect(row.cells.slice(3, 5).map((c) => c.unit)).toEqual([second, first]);
    expect(corrected.profiles).toEqual(s.profiles);
  });

  it("repairs dates previously attributed to the first unit by reimporting the original workbook", () => {
    const wrong = merge(empty(), file(first, { ...a.people[0].days, ...b.people[0].days }));
    const plan = preparePayTable(wrong, b, last);
    expect(plan.conflicts.map((c) => c.date)).toEqual([day(4), day(5), day(4), day(5)]);
    expect(plan.filled).toBe(0);
    const repaired = reload(applyPayTable(plan, new Set(plan.conflicts.keys())));
    expect(report(repaired, second).people.map((p) => p.days)).toEqual(b.people.map((p) => p.days));
    expect(merge(repaired, b)).toEqual(repaired);
  });

  it("leaves an uncertain gap unassigned, scopes a manual edit, and never changes either source period", () => {
    const later = file(second, { [day(6)]: "30Б" });
    const s = merge(merge(empty(), a), later);
    expect(rows(s)[0].cells.slice(3, 5).map((c) => c.unit)).toEqual(["", ""]);
    const edited = changePayDays(s, id, day(1), day(6), "БР", null);
    expect(edited.edits[id]).toEqual({ [day(4)]: "БР", [day(5)]: "БР" });
    expect(report(edited, first).people.map((p) => p.days)).toEqual(a.people.map((p) => p.days));
    expect(report(edited, second).people.map((p) => p.days)).toEqual(later.people.map((p) => p.days));
  });

  it("keeps the chosen owner after adding a sending-unit BCS and editing the mark", () => {
    const s = merge(merge(empty(), a), b);
    s.files = [{ kind: "bcs", date: day(4), fileName: "test.xlsx", warnings: [], people: names.map((fullName) =>
      ({ unit: first, fullName, rank: "", position: "", location: "ВІДР" })) }];
    const next = reload(changePayDays(s, id, day(4), day(4), "30", second));
    expect(rows(next)[0].cells[3]).toMatchObject({ unit: second, manual: "30", bcs: { unit: first } });
    const incoming = file(first, { [day(5)]: "БР30" });
    const plan = preparePayTable(next, incoming, last);
    expect(plan.conflicts[0]).toMatchObject({ currentUnit: second, incomingUnit: first });
    expect(rows(applyPayTable(plan, new Set([0])))[0].cells[4]).toMatchObject({ choice: "БР30", unit: first });
  });

  it("skips contradictory identifiers within the same company and rejects damaged saved links", () => {
    const s = merge(merge(empty(), a), b);
    const t = file(second, { [day(7)]: "БР" }, "unrelated");
    const plan = preparePayTable(s, t, last);
    expect(plan.skipped).toHaveLength(2);
    expect(applyPayTable(plan, new Set())).toBe(s);
    const broken = structuredClone(s);
    broken.editorTables![month][1].otherEditors![0].id = b.people[0].id;
    expect(() => reload(broken)).toThrow();
  });
});
