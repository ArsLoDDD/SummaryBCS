import { describe, expect, it } from "vitest";
import { spreadsheetPattern } from "./documentPlaceholders";
import {
  editablePlaceList, fieldSummary, fillDocumentText, missingFields, restoreDocumentFill, withPositionFields,
} from "./documentTextFields";

describe("spreadsheet place fields", () => {
  it.each([
    "населених пунктів ТЕСТ1, ТЕСТ2, ТЕСТ3, ТЕСТ4",
    "населених пунктів: ТЕСТ1, ТЕСТ2, ТЕСТ3, ТЕСТ4, ТЕСТ5",
    "у районі  ТЕСТ1, ТЕСТ2, ТЕСТ3, ТЕСТ4",
    "НП1, НП2, НП3, НП4, НП5",
    "населених пунктів {{Значення 1}}, {{Значення 2}}, {{Значення 3}}, {{Значення 4}}, {{Значення 5}}",
    "населених пунктів {{Населені пункти}}, {{Значення 5}}, {{Значення 12}}",
    "{{Населений пункт 1}}, {{Населений пункт 2}}",
    "ТЕСТНП1, ТЕСТНП2, ТЕСТНП3",
  ])("uses one repeated field for %s", (text) => {
    const pattern = spreadsheetPattern(text + ".");
    expect(spreadsheetPattern(pattern)).toBe(pattern);
    expect(fieldSummary(pattern)).toEqual(["Населені пункти"]);
    expect(pattern.endsWith("{{Населені пункти}}.")).toBe(true);
    expect(missingFields({ pattern, localities: " , ; \n" })).toEqual(["Населені пункти"]);
    for (const count of [1, 2, 4, 5, 12, 50]) {
      const names = Array.from({ length: count }, (_, i) => "Назва " + (i + 1));
      const fill = { pattern, localities: names.join("\n") };
      const result = fillDocumentText(fill, 4000);
      expect(missingFields(fill)).toEqual([]);
      expect(result.text.endsWith(names.join(", ") + ".")).toBe(true);
      expect(restoreDocumentFill(result.fill, result.text, 4000)).toEqual(fill);
    }
  });

  it("preserves old stored texts and offers their values as a list only while editing", () => {
    const before = {
      pattern: "У районі {{Значення 1}}, {{Значення 2}}, {{Значення 3}}, {{Значення 4}}.",
      extra1: "А", extra2: "Б", extra3: "В", extra4: "Г",
    };
    const previous = "У районі А, Б, В, Г.";
    const saved = restoreDocumentFill(before, previous, 4000);
    const next = editablePlaceList(saved);
    expect(next.localities).toBe("А\nБ\nВ\nГ");
    expect(fillDocumentText(next, 4000).text).toBe(previous);
    expect(saved).toEqual(before);
    expect(restoreDocumentFill(saved, previous, 4000)).toEqual(before);
    expect(fieldSummary(spreadsheetPattern("Версії ТЕСТ1, ТЕСТ2, ТЕСТ3, ТЕСТ4"))).toEqual([
      "Значення 1", "Значення 2", "Значення 3", "Значення 4",
    ]);
  });

  it("replaces only the blank attached example once and preserves independent text", () => {
    const sample = "37U XX 00000 00000";
    const pattern = spreadsheetPattern("«ТЕСТПОЗИЦІЯ» (" + sample + ") біля ТЕСТНП. (" + sample + ")");
    expect(pattern).toBe("«{{Позиція}}» ({{Координати}}) біля {{Населений пункт}}. (" + sample + ")");
    expect(withPositionFields(pattern)).toBe(pattern);
    expect(withPositionFields("«{{Позиція}}» ({{Координати}}) (" + sample + ")."))
      .toBe("«{{Позиція}}» ({{Координати}}), н. п. {{Населений пункт}}.");
    expect(spreadsheetPattern("ТЕСТЕКІПАЖ, «ТЕСТЕКІПАЖ» (36U XX 000\u00a0000)"))
      .toBe("{{Екіпаж}}, «{{Позиція}}» ({{Координати}})");
    expect(withPositionFields("{{Район}} {{Населені пункти}}")).toBe("{{Район}} {{Населені пункти}}");
    expect(spreadsheetPattern("«ТЕСТПОЗИЦІЯ» (код автора)")).toBe("«{{Позиція}}» (код автора)");
  });
});
