import { describe, expect, it } from "vitest";
import { crewBcsFooter } from "./crewBcs";
import { mergeCrewWorkbooks, type CrewWorkbook } from "./crewBcsSummary";

const full = (name: string, ready = "Боєготовий", unit = "Зразок (1 група)") =>
  [unit, "Тип", "КОД 1", "Тест А", "старий підсумок", name, "Ротація 13:00",
    "Модель 1\nМодель 2", ready, "БРО", "Район", "Напрямок", "Примітка\nДруга"];
const compact = (name: string, unit = "Зразок (1 група)") => [unit, "Тип", name, "Небоєготовий", "Модель", "=1+1"];
const band = (title: string, ...rows: string[][]) => ({ title, compact: false, rows });
const other = (...rows: string[][]) => ({ title: "Екіпажі, що формуються, та неактивні екіпажі", compact: true, rows });
const file = (path: string, ...sections: CrewWorkbook["sections"]) => ({ path, workbook: { footerLabel: "Зразок", sections } });

describe("Зведення БЧС екіпажів", () => {
  it("keeps rosters aligned on regrouping, flags conflicts, and fills blanks in old sections", () => {
    const second = full("Б");
    second[2] = "КОД 2";
    const first = { ...band("Смуга 119 обр ТрО", full("А"), second), personnel: [["А1"], ["Б1"]] };
    const another = { ...band("Смуга 119 обр ТрО", full("В"), full("А")), personnel: [["В1", "В2"], ["А2"]] };
    const files = [file("1.xlsx", first), file("2.xlsx", another, other(compact("Г")))];
    const result = mergeCrewWorkbooks(files, null, "", true);
    expect(result.warnings).toHaveLength(1);
    expect(result.sections[0].rows.map((row) => row[5])).toEqual(["А", "В", "А", "Б"]);
    expect(result.sections[0].personnel).toEqual([["А1"], ["В1", "В2"], ["А2"], ["Б1"]]);
    expect(result.sections[1].personnel).toEqual([[]]);
    expect(mergeCrewWorkbooks(files)).toMatchObject({ active: 3, compact: 1, duplicates: 1, warnings: [] });
  });
  it("handles an empty selection without inventing a date, unit or section", () => {
    expect(mergeCrewWorkbooks([])).toEqual({ sections: [], units: [], active: 0, compact: 0, positions: 0,
      missingReadiness: 0, duplicates: 0, warnings: [], suggestedName: "", battalion: "", conflict: false, unknownStrips: 0 });
  });

  it("merges matching sectors and positions across units, reorders nonadjacent rows and recalculates totals", () => {
    const another = full("Б", "");
    another[2] = "КОД 2";
    const files = [
      file("one.xlsx", band("   Смуга 119 обр ТрО", full("А", "Небоєготовий", "Зразок\n(1 група)"), another), other(compact("Г"))),
      file("two.xlsx", band("смуга: 119   ОБР ТРО", full("В", "Боєготовий", "Зразок (2 група)")),
        band("Смуга 4 прикз", full("Д", "Небоєготовий")), other(compact("Е"))),
    ];
    const original = structuredClone(files);
    const merged = mergeCrewWorkbooks(files);
    expect(files).toEqual(original);
    expect(merged).toMatchObject({ units: ["Зразок (1 група)", "Зразок (2 група)"], active: 4, compact: 2, positions: 3,
      missingReadiness: 1, duplicates: 0, suggestedName: "Зразок", warnings: [] });
    const [a, b, last] = merged.sections;
    expect(merged.sections.map((s) => s.title)).toEqual(["Смуга 119 обр ТрО", "Смуга 4 прикз", other().title]);
    expect(a.rows.map((row) => row[5])).toEqual(["А", "В", "Б"]);
    expect(a.rows[0][0]).toBe("Зразок (1 група)");
    expect(a.rows[0][4]).toBe("Боєздатна");
    expect(a.rows[1].slice(0, 5)).toEqual(["Зразок (2 група)", "Тип", "", "", ""]);
    expect(a.rows[1].slice(6)).toEqual(full("В").slice(6));
    expect(a.rows[2][4]).toBe("");
    expect(a.merges).toEqual([2, 3, 4].map((col) => ({ col, first: 0, last: 1 })));
    expect(a.totals.map((t) => [t.count, t.crewCount])).toEqual([[2, 3], [1, 1], [0, 1]]);
    expect(b.totals.map((t) => [t.count, t.crewCount])).toEqual([[1, 1], [0, 0], [1, 1]]);
    expect(last.compact).toBe(true);
    expect(last.rows[1]).toEqual(["", "", ...compact("Е").slice(2)]);
    expect(last.totals.map((t) => t.crewCount)).toEqual([2, 2]);
    expect(last.merges).toEqual([0, 1].map((col) => ({ col, first: 0, last: 1 })));
  });

  it("leaves old unsupported sectors unassigned and counts both tables after duplicate removal", () => {
    const x = file("old.xlsx", band("Смуга БРО-1", full("A")), other(compact("Б")));
    const result = mergeCrewWorkbooks([x, file("new.xlsx", band("Смуга 22 ОМБр", full("В")), other(compact("Б")))]);
    expect(result.sections.map((s) => s.title)).toEqual(["Смугу не вказано", "Смуга 22 ОМБр", other().title]);
    expect(result.unknownStrips).toBe(1);
    expect(result.duplicates).toBe(1);
    expect(crewBcsFooter(result.battalion, "МАКЕТ П", result.sections)).toBe("ЗАГАЛЬНА КІЛЬКІСТЬ ЕКІПАЖІВ Зразок МАКЕТ П - 3");
  });

  it("skips exact repeats, including wrapped labels and stale position formulas, but reports conflicting crew records", () => {
    const same = full("А");
    same[0] = "Зразок\n(1 група)";
    same[4] = "";
    const changed = full("А");
    changed[12] = "Уточнено";
    const result = mergeCrewWorkbooks([
      file("/tmp/one.xlsx", band("Смуга 119 обр ТрО", full("А")), other(compact("Б"))),
      file("C:\\source\\two.xlsx", band("Смуга 119 обр ТрО", same, changed, full("А", "", "Зразок (2 група)")), other(compact("Б"))),
    ]);
    expect(result.duplicates).toBe(2);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("one.xlsx");
    expect(result.warnings[0]).toContain("two.xlsx");
    expect(result.warnings[0]).not.toContain("source");
    expect(result.active).toBe(3);
    expect(result.compact).toBe(1);
    expect(result.sections[0].rows[1][12]).toBe("Уточнено");
  });

  it("keeps unassigned crews separate and leaves an unknown readiness undetermined", () => {
    const blank = full("А", "Перевірити");
    blank[2] = blank[3] = "";
    const blank2 = full("Б");
    blank2[2] = blank2[3] = "";
    const report = mergeCrewWorkbooks([file("x.xlsx",
      band("Смугу не вказано", blank, blank2, full("В", "Не БГ"), full("Г", "Перевірити")))]);
    const [section] = report.sections;
    expect(report.positions).toBe(1);
    expect(report.missingReadiness).toBe(2);
    expect(section.title).toBe("Смугу не вказано");
    expect(section.rows[0][8]).toBe("Перевірити");
    expect(section.rows.every((row) => row[4] === "")).toBe(true);
    expect(section.merges.filter((m) => m.col === 4)).toEqual([{ col: 4, first: 2, last: 3 }]);
    expect(section.totals.map((t) => [t.count, t.crewCount])).toEqual([[1, 4], [0, 1], [0, 1]]);
  });

  it("does not guess a shared name or silently discard a conflicting compact row", () => {
    const result = mergeCrewWorkbooks([file("first.xlsx", band("Смуга 1", full("А"))),
      file("second.xlsx", other(compact("А"), compact("Б", "Інший (2 група)")))]);
    expect(result.suggestedName).toBe("");
    expect(result.warnings).toHaveLength(1);
    expect(result.active + result.compact).toBe(3);
    expect(mergeCrewWorkbooks([file("x.xlsx", other(compact("В", "Без назви старшого")))]).suggestedName).toBe("");
  });

  it("adds the saved or edited short name to full and compact rows only in Summary", () => {
    const files = [file("a.xlsx", band("Смуга 119 обр ТрО", full("А", "БГ", "1 РУБАК")), other(compact("Б", "ІСВ")))];
    const before = structuredClone(files);
    const saved = mergeCrewWorkbooks(files, null, "  000 ББпС  ");
    expect(saved.battalion).toBe("000 ББпС");
    expect(saved.sections.map((s) => s.rows[0][0])).toEqual(["000 ББпС (1 РУБАК)", "000 ББпС (ІСВ)"]);
    expect(mergeCrewWorkbooks(files, "Інший", "000 ББпС").sections[1].rows[0][0]).toBe("Інший (ІСВ)");
    expect(mergeCrewWorkbooks(files, "   ", "000 ББпС").battalion).toBe("");
    expect(files).toEqual(before);
  });

  it("deduplicates old and new rows before adding the display prefix and can rename the parent", () => {
    const files = [
      file("old.xlsx", band("Смуга 119 обр ТрО", full("А", "БГ", "000 ББпС\n(1 РУБАК)")), other(compact("Б", "000 ББпС (ІСВ)"))),
      file("new.xlsx", band("Смуга 119 обр ТрО", full("А", "БГ", "1 РУБАК")), other(compact("Б", "ІСВ"))),
    ];
    const merged = mergeCrewWorkbooks(files, "ПРИКЛАД");
    expect(merged).toMatchObject({ duplicates: 2, active: 1, compact: 1, warnings: [], suggestedName: "000 ББпС" });
    expect(merged.sections.map((s) => s.rows[0][0])).toEqual(["ПРИКЛАД (1 РУБАК)", "ПРИКЛАД (ІСВ)"]);
    expect(mergeCrewWorkbooks(files).units).toEqual(["000 ББпС (1 РУБАК)", "000 ББпС (ІСВ)"]);
  });

  it("preserves qualifiers, accepts a known custom parent, and keeps competing legacy battalions apart", () => {
    const names = (units: string[]) => [file("rows.xlsx", other(...units.map((unit) => compact("А", unit))))];
    const named = mergeCrewWorkbooks(names(["Група (нічна)", "Група (денна)"]), null, "Бат");
    expect(named.units).toEqual(["Бат (Група (нічна))", "Бат (Група (денна))"]);
    expect(mergeCrewWorkbooks(names(["Назва (Команда)"]), "Назва").units).toEqual(["Назва (Команда)"]);
    const different = mergeCrewWorkbooks(names(["Перший (ІСВ)", "Другий (ІСВ)"]), "Перший");
    expect(different).toMatchObject({ conflict: true, battalion: "", duplicates: 0, compact: 2 });
  });

  it("rejects an incompatible row instead of losing a column", () => {
    expect(() => mergeCrewWorkbooks([file("bad.xlsx", band("Смуга 119 обр ТрО", [...full("А"), "Зайве"]))])).toThrow("bad.xlsx");
    expect(() => mergeCrewWorkbooks([file("bad.xlsx", other(compact("")))])).toThrow("bad.xlsx");
  });
});
