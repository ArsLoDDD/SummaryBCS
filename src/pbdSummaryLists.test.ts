import { describe, expect, it } from "vitest";
import { mergeExpenses, mergeIssues } from "./pbdSummaryLists";
import template from "./pbdTemplate.json";

const intro = "Відомості щодо витрат боєприпасів, інженерних та авіаційних засобів ураження:";
const first = template.paragraphs.find((p) => p.startsWith("8.1."))!;
const second = template.paragraphs.find((p) => p.startsWith("8.2."))!;

describe("consolidated list in section 7", () => {
  it("omits the editable introduction and repeated negative answers", () => {
    expect(mergeExpenses(["-не застосовувалися.", intro + " Відсутні", "– не застосовувались"])).toEqual({ text: "Відсутні" });
    expect(mergeExpenses([intro + "\nПапір – 5 шт.", "Витрат не було."])).toEqual({ text: "Папір – 5 шт." });
  });

  it("keeps quantities, repeated items and ordering without adding or parsing totals", () => {
    const row = "Зразок 5-А – 2 шт.;";
    const inputs = [intro + "\r\n" + row, "Немає.", intro + " " + row + "\nПримітка.", "Б – 1шт."];
    expect(mergeExpenses(inputs)).toEqual({ text: [row, row, "Примітка.", "Б – 1шт."].join("\n") });
  });

  it("keeps non-standard prose and tabular data", () => {
    const content = "Відомості щодо витрат паперу:\nОблік не здійснювався.\n1\tA\t2\t\t\t";
    expect(mergeExpenses([content])).toEqual({ text: content });
  });

  it.each(["", "не заповнено.", intro, "—"])("does not turn an incomplete report into a negative %#", (blank) => {
    const missing = mergeExpenses(["Відсутні.", blank]);
    expect(missing.text).toBe("");
    expect(missing.warning).toBeTruthy();
    expect(mergeExpenses(["А – 1 шт.", blank]).text).toBe("А – 1 шт.");
  });
});

describe("consolidated issues in section 8", () => {
  it("restarts the anonymous sequence once and does not deduplicate the anonymizer's placeholders", () => {
    const inputs = [second + "\nПункт 1\nПункт 2", "Пункт 1\nПункт 2", "Пункт 1"];
    const result = mergeIssues(inputs);
    expect(result.text).toBe("Пункт 1\nПункт 2\nПункт 3\nПункт 4\nПункт 5");
    expect(result.warning).toMatch(/знеособлено/u);
  });

  it("retains only exact textual duplicates once and respects differing quantities", () => {
    const result = mergeIssues(["Папір.\nПринтер.", "Папір.\nПотрібно 2 сканери.", "Потрібно 2 сканери.", "Відсутні."]);
    expect(result).toEqual({ text: "Папір.\nПринтер.\nПотрібно 2 сканери.\nПотрібно 2 сканери." });
    expect(mergeIssues(["Відсутні.", "Відсутні."])).toEqual({ text: "Відсутні." });
  });

  it("keeps the two populated issue levels separate and leaves numbered details intact", () => {
    const one = "1. Опис\nПримітка.\n2. Запит\nПримітка.";
    const two = "8.2. Внутрішній номер.\nПункт 4 потребує уточнення.";
    const inputs = [
      ["Загальне", first, one, second, "Папір."].join("\n"),
      [first, "Папір.", second, two].join("\n"),
    ];
    expect(mergeIssues(inputs)).toEqual({ text: ["Загальне", first, one, "Папір.", second, "Папір.", two].join("\n") });
  });

  it("retains a negative answer within its level and omits empty captions", () => {
    expect(mergeIssues([first + "\nВідсутні.\n" + second + "\nОпис."])).toEqual({ text: first + "\nВідсутні.\n" + second + "\nОпис." });
    expect(mergeIssues([first, second])).toEqual({ text: "" });
  });

  it("does not invent content for an empty workspace", () => {
    expect(mergeIssues([])).toEqual({ text: "" });
    expect(mergeExpenses([])).toEqual({ text: "" });
  });
});
