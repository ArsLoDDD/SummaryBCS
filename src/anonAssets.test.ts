import { describe, expect, it } from "vitest";
import { anonymize } from "./anonEngine";
import type { SourceFile } from "./anonTypes";

const header = ["№ з/п", "Назва військового майна", "Заводський номер", "Код номенклатури",
  "Кількість, шт.", "Вартість за одиницю, грн", "Сума, грн"];
const rows = [
  header,
  ["1", "Безпілотний літальний апарат «Макет А»", "QQ-765432", "00012-345", "1", "247,50", "247,50"],
  ["2", "Боєприпас «Зразок Б»", "", "00012-346", "2", "103,45", "206,90"],
  ["", "Разом", "", "", "", "", "454,40"],
];
const masked = [
  header,
  ["1", "БПЛА-ТЕСТ-001", "SN-TEST-001", "КОД-ТЕСТ-001", "1", "0,00", "0,00"],
  ["2", "БК-ТЕСТ-001", "", "КОД-ТЕСТ-002", "2", "0,00", "0,00"],
  ["", "Разом", "", "", "", "", "0,00"],
];
function file(kind: SourceFile["kind"], sheet: string[][]): SourceFile {
  return { kind, name: "Тест", warnings: [], sheets: [sheet] };
}
function one(sheet: string[][], kind: SourceFile["kind"] = "word") {
  return anonymize([file(kind, sheet)], []).files[0].sheets[0];
}

describe("property records in the local anonymizer", () => {
  it("masks a full act and reuses the PBD identifiers in either input order", () => {
    const doc = file("act", rows);
    const report = file("pbd", [["08:30 (19.12.2026), Проба: «Макет А», s/n: QQ-765432; б\\к: Зразок Б: 1200г;"],
      ["7. Витрати боєприпасів:"], ["Зразок Б — 2 шт."]]);
    for (const batch of [[doc, report], [report, doc]]) {
      const result = anonymize(batch, []);
      expect(result.files[batch.indexOf(doc)].sheets[0]).toEqual(masked);
      expect(result.files[batch.indexOf(report)].sheets[0]).toEqual([
        ["08:30 (19.12.2026), ТИП-БПЛА-ТЕСТ-001: «БПЛА-ТЕСТ-001», s/n: SN-TEST-001; б\\к: БК-ТЕСТ-001: 1200г;"],
        ["7. Витрати боєприпасів:"], ["БК-ТЕСТ-001 — 2 шт."],
      ]);
    }
  });

  it("matches TSV text and spreadsheet cells, retaining all spacing and original row and column indices", () => {
    expect(one(rows.map((r) => [r.join("\t")]))).toEqual(masked.map((r) => [r.join("\t")]));
    const table = file("table", rows);
    table.source = { path: "table.xlsx", format: "xlsx", digest: "digest" };
    table.sheets.push([["Аркуш 1"]]);
    const copy = anonymize([table], []).files[0];
    expect(copy.sheets[0]).toEqual(masked);
    expect(copy.sheets[1]).toEqual(table.sheets[1]);
    const applied = rows.map((r) => [...r]);
    for (const e of copy.edits.slice().reverse()) {
      const cell = applied[e.r][e.c];
      applied[e.r][e.c] = cell.slice(0, e.start) + e.text + cell.slice(e.end);
    }
    expect(applied).toEqual(masked);
  });

  it("distinguishes adjacent numeric fields and preserves ordinary numbering, dates and quantities", () => {
    const title = ["Код\nноменклатури", "Заводський\u00a0№", "Найменування військового майна", "Дата", "Кількість", "Ціна за од.", "Сума (грн.)"];
    const numbers = title.map((_, i) => String(i + 1));
    const first = ["45678", "96785", "Приклад", "20.12.2026", "4", "73652", "294608"];
    const second = ["45678", "96786", "Приклад", "21.12.2026", "2", "73 652,00 грн", "147304.00"];
    expect(one([title, numbers, first, second, ["Разом", "442 012,00 грн."]])).toEqual([
      title, numbers,
      ["КОД-ТЕСТ-001", "SN-TEST-001", "БПЛА-ТЕСТ-001", "20.12.2026", "4", "0", "0"],
      ["КОД-ТЕСТ-001", "SN-TEST-002", "БПЛА-ТЕСТ-001", "21.12.2026", "2", "0,00 грн", "0.00"],
      ["Разом", "0,00 грн."],
    ]);
  });

  it("handles labels and values in prose or separate cells, with no spill into another paragraph", () => {
    expect(one([
      ["Код номенклатури", "567-012"],
      ["Заводський номер", "№ Q-222"],
      ["Вартість за одиницю", "48,36 грн."],
      ["Сума", "145,08 грн."],
      ["Код номенклатури"], ["567-012"],
      ["Назва військового майна: Боєприпас «Пробний»; Заводський номер № Q-222; Код номенклатури: 567-012"],
      ["Дата документа 21.12.2026, 247,50 грн."],
    ])).toEqual([
      ["Код номенклатури", "КОД-ТЕСТ-001"],
      ["Заводський номер", "№ SN-TEST-001"],
      ["Вартість за одиницю", "0,00 грн."],
      ["Сума", "0,00 грн."],
      ["Код номенклатури"], ["КОД-ТЕСТ-001"],
      ["Назва військового майна: БК-ТЕСТ-001; Заводський номер № SN-TEST-001; Код номенклатури: КОД-ТЕСТ-001"],
      ["Дата документа 21.12.2026, 247,50 грн."],
    ]);
  });

  it("keeps quantity-only subtotals and later signatures when the formula result was omitted by Excel", () => {
    const subtotal = ["", "Разом", "", "", "3"];
    const next = ["", "Посада", "ПІБ"];
    const sheet = one([...rows.slice(0, 3), subtotal, next, ["", "Секретар", "Іван УМОВНИЙ"]], "table");
    expect(sheet.slice(3)).toEqual([subtotal, next, ["", "Секретар", "Макет ТЕСТЕНКО-001"]]);
    expect(one([["Підрозділ — Навчальна назва"], ["Сума прописом: Двадцять гривень"]]))
      .toEqual([["Підрозділ — ПІДР-ТЕСТ-001"], ["Сума прописом: 0,00"]]);
  });

  it("handles split monetary cells, repeated headings, multi-paragraph values and grouped serials", () => {
    const split = ["Назва військового майна", "Заводський номер", "Код номенклатури", "Вартість за одиницю", "", "Сума", ""];
    const units = ["", "", "", "грн.", "коп.", "грн.", "коп."];
    const first = ["Макет", "S0001, S0002\nS0003", "Т-123", "512", "97", "1025", "94"];
    const second = ["Умовна назва", "", "Т-234", "316", "11", "632", "22"];
    expect(one([split, units, first, split, units, second])).toEqual([
      split, units, ["БПЛА-ТЕСТ-001", "SN-TEST-001, SN-TEST-002\nSN-TEST-003", "КОД-ТЕСТ-001", "0", "0", "0", "0"],
      split, units, ["БК-ТЕСТ-001", "", "КОД-ТЕСТ-002", "0", "0", "0", "0"],
    ]);
  });
});
