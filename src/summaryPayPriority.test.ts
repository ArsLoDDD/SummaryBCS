import { describe, expect, it } from "vitest";
import type { PaymentTable } from "./paymentTable";
import { changePayDays, indexPaySources, newSummaryPay, payMonthRows, setPayProfile } from "./summaryPayModel";
import { payReportPreview } from "./summaryPayReport";
import { payPersonId, restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import { applyPayTable, preparePayTable, type MonthlyPayTable } from "./summaryPayTable";
import { buildSharedTable, parseSharedTable } from "./summaryPayTransfer";
import type { PayBcsFile, SummaryPayState } from "./summaryPayTypes";

const month = "2026-11", last = month + "-30";
const day = (n: number) => month + "-" + String(n).padStart(2, "0");
const name = "МАКЕТ Тест", id = payPersonId(name);
const unit = "Група А", second = "Група Б";
const bcs = (n: number, group = unit, fullName = name): PayBcsFile => ({
  kind: "bcs", date: day(n), fileName: "test.xlsx", warnings: [],
  people: [{ fullName, unit: group, location: "ШТАБ", rank: "Звання", position: "Посада" }],
});
const base = (...files: PayBcsFile[]): SummaryPayState => ({ ...newSummaryPay(), files, month });
const sources = (s: SummaryPayState) => indexPaySources(s.files, s.month, s.editorTables?.[s.month]);
const rows = (s: SummaryPayState) => payMonthRows(s, sources(s), last);
const row = (s: SummaryPayState) => rows(s).find((p) => p.id === id)!;
const exportTable = (s: SummaryPayState, version: 1 | 2 = 2) =>
  parseSharedTable(JSON.stringify(buildSharedTable(s, rows(s), sources(s), version)));
const reload = (s: SummaryPayState) => restoreSummaryPay(JSON.parse(serializeSummaryPay(s)));
function accept(s: SummaryPayState, file: MonthlyPayTable) {
  const plan = preparePayTable(s, file, last);
  return reload(applyPayTable(plan, new Set(plan.conflicts.keys())));
}
const editor: PaymentTable = { month, unitName: second, people: [{
  id: "demo", fullName: name, unitName: second, rank: "Інше", position: "Інша", category: "regular",
  includedInReport: true, discipline: "", days: { [day(9)]: "БР", [day(10)]: "БР30", [day(11)]: "ЛІК",
    [day(12)]: "30", [day(13)]: "30Б", [day(14)]: "ВІДП", [day(15)]: "ПУСТО" },
}] };
const periods = [{ from: day(10), through: day(11) }, { from: day(13), through: day(14) }];

describe("Пріоритет джерела під час імпорту виплат", () => {
  it("uses the local 10th, not the commander's 9th, and protects gaps and the end date even with all replacements selected", () => {
    const local = setPayProfile(base(bcs(9), bcs(10)), id, { periods, units: [{ from: day(1), unit }] });
    const plan = preparePayTable(local, editor, last);
    expect(plan.outside.map((item) => item.date)).toEqual([9, 12, 15].map(day));
    expect(plan.conflicts.map((item) => item.date)).toEqual([day(10)]);
    const next = accept(local, editor);
    expect(next.profiles).toEqual(local.profiles);
    expect(row(next).cells.slice(8, 15).map((cell) => cell.choice))
      .toEqual([undefined, "БР30", "ЛІК", undefined, "30Б", "ВІДП", undefined]);
    expect(next.editorTables![month][0].days).not.toHaveProperty(day(9));
    expect(row(setPayProfile(next, id, { periods: [{ from: day(9) }] })).cells[8].choice).toBe("30");
    expect(exportTable(next).people[0].days).not.toHaveProperty(day(9));
  });

  it.each([1, 2] as const)("never reopens staffing gaps from a v%i Summary after an Editor upload", (version) => {
    const sender = setPayProfile(base(bcs(10)), id, { periods });
    const imported = accept(base(), exportTable(sender, version));
    const next = accept(imported, editor);
    expect(row(next).cells.filter((cell) => cell.active).map((cell) => cell.date)).toEqual([10, 11, 13, 14].map(day));
    expect(row(next).servicePeriods).toEqual(periods);
    expect(row(next).rank).toBe("Звання");
    expect(row(next).unit).toBe(unit);
    expect(exportTable(next).people[0].card?.profile.periods).toEqual(periods);
    expect(accept(next, editor)).toEqual(next);
  });

  it("transfers full monthly cards, manual decisions and rates without modifying the other people or months", () => {
    const profile = { periods: [{ from: day(9), through: day(11) }, { from: day(13) }],
      units: [{ from: day(9), through: day(11), unit }, { from: day(13), unit: second }] };
    const sender = setPayProfile(base(bcs(9), bcs(10), bcs(13, second)), id, profile);
    sender.edits[id] = { [day(9)]: "БР", [day(10)]: "30Б", [day(11)]: "ВІДП", [day(13)]: "БР30" };
    const sanction = { order: "Зразок", unit, from: day(10), through: day(10) };
    sender.reportPeople = { [id]: { taxId: "0000000000", attachedMonths: [month], sanctions: { [month]: sanction } } };
    const file = exportTable(sender);
    const other = "ПРИКЛАД Інший";
    const local = setPayProfile(base(bcs(9, second), bcs(12), bcs(14, unit, other)), id, { periods: [{ from: day(10) }] });
    local.month = "2026-12";
    local.edits[id] = { [day(11)]: "30", "2026-12-12": "ЛІК" };
    local.reportPeople = { [id]: { sanctions: { "2026-12": { order: "Збережено", unit } } } };
    const before = structuredClone(local);
    const next = accept(local, file);
    expect(local).toEqual(before);
    expect(next.month).toBe(month);
    expect(next.files).toEqual(local.files);
    expect(row(next).servicePeriods).toEqual(profile.periods);
    expect(row(next).unitPeriods).toEqual(profile.units);
    expect(row(next).cells.slice(8, 13).map((cell) => cell.choice)).toEqual(["БР", "30Б", "ВІДП", undefined, "БР30"]);
    expect(row(next).cells[8].unit).toBe(unit);
    expect(row(next).cells[11].active).toBe(false);
    expect(row(next).sanction).toEqual(sanction);
    expect(rows(next).find((p) => p.fullName === other)?.cells[13].choice).toBe("30");
    expect(row({ ...next, month: "2026-12" }).servicePeriods).toEqual(local.profiles[id].periods);
    expect(next.edits[id]["2026-12-12"]).toBe("ЛІК");
    expect(next.reportPeople?.[id]?.sanctions?.["2026-12"]).toEqual(local.reportPeople[id].sanctions?.["2026-12"]);
    expect(exportTable(next).people.find((p) => p.fullName === name)).toEqual(file.people[0]);
    const preview = payReportPreview(next, rows(next), sources(next), sources(next).units, [], "", ["100", "30", "10"]);
    expect(preview.people.find((p) => p.id === id)).toMatchObject({ category: "attached", taxId: "0000000000",
      days: { [day(9)]: "БР", [day(13)]: "БР30" } });
    expect(preview.counts.sanctions.days).toBe(1);
    expect(preview.counts["10"].days).toBe(0);
    const reverted = reload(changePayDays(next, id, day(9), day(11), undefined));
    expect(row(reverted).cells.slice(8, 11).map((cell) => cell.choice)).toEqual(["30", "30", undefined]);
    expect(applyPayTable(preparePayTable(next, file, last), new Set())).toBe(next);
    const corrected = setPayProfile(next, id, { periods: [{ from: day(10) }] });
    expect(row(accept(corrected, editor)).cells[8].active).toBe(false);
  });

  it("imports profile-only changes, including an entirely inactive month, and keeps the marks-only option separate", () => {
    const sender = setPayProfile(base(bcs(9)), id, { periods: [{ from: day(9) }] });
    const local = setPayProfile(base(bcs(9)), id, { periods: [{ from: day(10) }] });
    const plan = preparePayTable(local, exportTable(sender), last, true);
    expect(plan.full).toBeUndefined();
    expect(plan.protectedDays).toBe(1);
    expect(row(applyPayTable(plan, new Set())).cells[8].active).toBe(false);
    const next = accept(local, exportTable(sender));
    const corrected = setPayProfile(sender, id, { periods: [{ from: day(9), through: last }] });
    const changed = accept(next, exportTable(corrected));
    expect(row(changed).servicePeriods).toEqual([{ from: day(9), through: last }]);
    const none = accept(changed, exportTable(setPayProfile(sender, id, { periods: [{ from: "2026-12-01" }] })));
    expect(row(accept(none, editor)).cells.every((cell) => !cell.active)).toBe(true);
    expect(exportTable(none).people[0].card?.profile.periods).toEqual([]);
  });

  it("keeps transferred blanks distinct from existing automatic suggestions while allowing later sources", () => {
    const sender = base(bcs(9));
    const local = base(bcs(9), bcs(10));
    const transferred = accept(local, exportTable(sender));
    expect(row(transferred).cells[9]).toMatchObject({ active: true, choice: undefined, automatic: "30", tableBlank: true });
    expect(exportTable(transferred).people[0].days).toEqual({ [day(9)]: "30" });
    const added = reload({ ...transferred, files: [...transferred.files, bcs(11)] });
    expect(row(added).cells[10].choice).toBe("30");
    expect(row(accept(added, editor)).cells[9].choice).toBe("БР30");
  });

  it("skips conflicting tax IDs without showing the numbers or partially applying the row", () => {
    const sender = base(bcs(9)), local = base(bcs(10));
    sender.reportPeople = { [id]: { taxId: "1111111111" } };
    local.reportPeople = { [id]: { taxId: "2222222222" } };
    for (const marksOnly of [true, false]) {
      const plan = preparePayTable(local, exportTable(sender), last, marksOnly);
      expect(plan.skipped).toHaveLength(1);
      expect(plan.skipped[0]).not.toMatch(/[12]{10}/);
      expect(applyPayTable(plan, new Set())).toBe(local);
    }
  });
});
