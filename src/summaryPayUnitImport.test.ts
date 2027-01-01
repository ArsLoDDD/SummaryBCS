import { describe, expect, it } from "vitest";
import type { PaymentTable } from "./paymentTable";
import { indexPaySources, newSummaryPay, payMonthRows } from "./summaryPayModel";
import { payPersonId, restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import { applyPayTable, preparePayTable, retargetPayTable, type PayTablePlan } from "./summaryPayTable";
import type { SummaryPayState } from "./summaryPayTypes";

const month = "2026-12";
const date1 = month + "-01", date2 = month + "-02";
const today = month + "-31";
const first = "1 РУБАК", second = "2 РУБАК";
const names = ["ПРИКЛАД Іван", "МАКЕТ Олена"];
const base = (): SummaryPayState => ({ ...newSummaryPay(), month });
function file(unitName: string, date: string, source: string): PaymentTable {
  return { month, unitName, people: names.map((fullName, index) => ({
    fullName, id: source + index, unitName: "Група " + index, rank: "", position: "", category: "regular",
    discipline: "", includedInReport: true, days: { [date]: "30" },
  })) };
}
function accept(plan: PayTablePlan, selected = new Set<number>()) {
  return restoreSummaryPay(JSON.parse(serializeSummaryPay(applyPayTable(plan, selected))));
}
function units(state: SummaryPayState) {
  return indexPaySources(state.files, month, state.editorTables?.[month]).units;
}

describe("Підрозділ імпорту виплат з Excel", () => {
  it("never turns crew labels into companies, and offers the roster's existing units for an old file", () => {
    const state = accept(preparePayTable(base(), file(first, date1, "one"), today));
    state.profiles[payPersonId("МАКЕТ Інший")] = { units: [{ unit: second, from: date1 }] };
    const workbook = file("  ", date2, "two");
    const plan = preparePayTable(state, workbook, today);
    expect(plan.excel?.units).toEqual([first, second]);
    expect(plan.unitName).toBe("");
    expect(() => accept(plan)).toThrow("Оберіть підрозділ");
    const fixed = accept(retargetPayTable(plan, second));
    expect(units(fixed)).toEqual([first, second]);
    for (const row of payMonthRows(fixed)) expect(row.cells.slice(0, 2).map((c) => c.unit)).toEqual([first, second]);
    expect(workbook.unitName).toBe("  ");
    expect(preparePayTable(state, file("Екіпаж «Група»", date2, "two"), today).unitName).toBe("");
  });

  it("recognizes previously used aliases and recalculates ownership conflicts after a unit change", () => {
    const state = accept(preparePayTable(base(), file(second, date1, "one"), today));
    const plan = preparePayTable(state, file("  2   РОТА  ", date1, "one"), today);
    expect(plan.unitName).toBe(second);
    expect(plan.conflicts).toEqual([]);
    const other = retargetPayTable(plan, first);
    expect(other.conflicts).toHaveLength(2);
    expect(other.conflicts[0]).toMatchObject({ currentUnit: second, incomingUnit: first });
    expect(retargetPayTable(other, second).conflicts).toEqual([]);
  });

  it("uses the chosen company on accepted days even if the first workbook follows a sending-unit BCS", () => {
    const s = base();
    s.files = [{ kind: "bcs", fileName: "test.xlsx", date: date1, warnings: [], people: names.map((fullName) =>
      ({ unit: first, fullName, rank: "", position: "", location: "ШТАБ" })) }];
    const plan = retargetPayTable(preparePayTable(s, file("", date1, "two"), today), second);
    expect(plan.conflicts[0]).toMatchObject({ currentUnit: first, incomingUnit: second });
    const fixed = accept(plan, new Set([0]));
    expect(units(fixed)).toContain(second);
    const rows = payMonthRows(fixed);
    expect(rows.find((row) => row.fullName === names[0])!.cells[0]).toMatchObject({ unit: second, bcs: { unit: first } });
    expect(rows.find((row) => row.fullName === names[1])!.cells[0].unit).toBe(first);
  });

  it("repairs rows previously imported into different crew groups only on accepted dates", () => {
    const state = base();
    const input = file("", date2, "two");
    state.editorTables = { [month]: input.people.map((p) => ({
      id: payPersonId(p.fullName), editorId: p.id, fullName: p.fullName, unit: p.unitName, days: p.days, rank: "", position: "",
    })) };
    const plan = retargetPayTable(preparePayTable(state, input, today), second);
    expect(plan.conflicts.map((c) => c.currentUnit)).toEqual(["Група 0", "Група 1"]);
    const partial = accept(plan, new Set([0]));
    expect(new Set(units(partial))).toEqual(new Set(["Група 1", second]));
    const fixed = accept(plan, new Set(plan.conflicts.keys()));
    expect(units(fixed)).toEqual([second]);
    expect(payMonthRows(fixed).map((r) => r.cells[1].unit)).toEqual([second, second]);
    const again = retargetPayTable(preparePayTable(fixed, input, today), second);
    expect(again.conflicts).toEqual([]);
    expect(again.skipped).toEqual([]);
  });
});
