import { describe, expect, it } from "vitest";
import template from "./pbdTemplate.json";
import { parsePbdSource } from "./pbdSummaryParse";
import {
  changeSources, editSection, encodePbdSummary, generateParts, importPbdBatch, newPbdSummary,
  restorePbdSummary, summaryDocument, type PbdSummaryState,
} from "./pbdSummaryModel";

const part = (state: PbdSummaryState, id: string) => generateParts(state).find((record) => record.id === id)!;
const tenth = "10. ЗАГАЛЬНЕ КІЛЬКІСНО–ЯКІСНЕ СПІВВІДНОШЕННЯ СИЛ І ЗАСОБІВ СТОРІН";
const field = (id: string) => template.paragraphs.find((p) => p.startsWith(id + "."))!;
function company(sequence: number, tenthSection = false) {
  const unit = "ПІДР-ТЕСТ-" + String(sequence).padStart(3, "0");
  return {
    fileName: "ПБД_ТЕСТ_" + sequence + "_02.01.2027.docx",
    fingerprint: "unit-" + sequence,
    paragraphs: [
      "Форма 5.18", "Командиру батальйону (через групу планування штабу)",
      "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ №12 від 02.01.2027 року командира " + unit + " Група Б 18:00 год 02.01.2027.Карта 1:100 000.",
      field("1"), "Загальний абзац.", field("2"), field("2.1"), "Відсутні.",
      field("2.2"), "Склад та бойовий порядок:", unit + ": Опис " + sequence,
      "Укомплектованість", "о/с – 90%", "Управління підрозділами здійснюється:", "Текст " + sequence,
      field("3"), field("3.3"), "Смуга А", "Запис " + sequence, "08:10 (02.01.2027), тест " + sequence,
      field("3.4"), "В поточному періоді не працювали.", field("3.5"), "Заходи з фортифікаційного обладнання не велись.",
      field("4"), "Зміни не відбувалися.", field("5"), "Опис.", field("6"), field("6.1"), field("6.2"),
      "7. ВІДОМОСТІ ЩОДО ВИТРАТ МАТЕРІАЛІВ",
      "Відомості щодо витрат боєприпасів, інженерних та авіаційних засобів ураження:", "Папір — 2 шт.",
      field("8"), "Пункт 1", field("9"), ...(tenthSection ? [tenth, "Додатковий висновок."] : ["-Відсутні."]),
      "Командир відділу", "Звання\t\t\tІм’я ТЕСТЕНКО-010", "02.01.2027", "\\",
      "Надруковано один примірник.", "Виконав і надрукував Друкар",
    ],
  };
}

const batch = async () => importPbdBatch(newPbdSummary(), ["2.docx", "1.docx"], async (path) => company(Number(path[0]), path[0] === "1"));

describe("Consolidation of mixed company Word forms", () => {
  it("distinguishes signed ten-section reports from completed summaries even with a similar file name", () => {
    const input = company(5, true);
    const parsed = parsePbdSource(input);
    expect(parsed.unit).toBe("ПІДР-ТЕСТ-005");
    expect(parsed.sections["10"]).toBe("Додатковий висновок.");
    expect(parsed.sections["9"]).toBe("");
    expect(parsed.warnings.some((s) => s.includes("Назва"))).toBe(false);
    const summary = company(5);
    summary.paragraphs[0] = "Форма №5.18/КЦ";
    expect(() => parsePbdSource(summary)).toThrow(/Зведений/u);
    input.paragraphs[1] = "Іншому адресату";
    expect(() => parsePbdSource(input)).toThrow(/Зведений/u);
  });

  it("preserves custom battalion fields, automatic order and source paragraphs on reload", async () => {
    const state = await batch();
    expect(part(state, "2.2").warning).toContain("укомплектованість батальйону");
    expect(part(state, "2.2").text).not.toContain("90%");
    state.battalionData = { units: "А, Б, В.", completeness: "о/с – 75%", command: "Рядок 1\nРядок 2", intro: "Передмова", duty: "Додатковий текст" };
    const draft = restorePbdSummary(encodePbdSummary(state));
    expect(draft).toEqual(state);
    expect(part(draft, "2").auto).toBe("У складі батальйону: А, Б, В.");
    expect(part(draft, "2.2").text).toContain("ПІДР-ТЕСТ-001:\nОпис 1\nПІДР-ТЕСТ-002:\nОпис 2");
    expect(part(draft, "2.2").text).toContain("о/с – 75%");
    expect(part(draft, "2.2").text).toContain("Рядок 1\nРядок 2");
    expect(part(draft, "3.3").text).toMatch(/^Передмова.*Запис 1.*Запис 2.*Додатковий текст/su);
    expect(part(draft, "9").text).toBe("");
    expect(part(draft, "10").text).toBe("Додатковий висновок.");
    expect(newPbdSummary(state).battalionData).toEqual(state.battalionData);
    expect(() => encodePbdSummary({ ...state, battalionData: { duty: "\0" } })).toThrow();
  });

  it("reuses the five battalion fields across a fresh summary and a restart without carrying daily data", async () => {
    const original = await batch();
    original.header.shortName = "МАКЕТ";
    original.header.number = "12";
    original.header.commanderName = "Іван ТЕСТ";
    original.battalionData = { units: "Перша, Друга", completeness: "о/с – 75%", command: "Рядок 1\nРядок 2", intro: "Вступ", duty: "Чергування" };
    original.overrides["2"] = "Текст за попередню добу";
    original.additions["3.3"] = "Подія за попередню добу";
    original.zeroAbsent = { "6.1": true };
    const closed = changeSources(original, []);
    const next = newPbdSummary(restorePbdSummary(encodePbdSummary(closed)));
    expect(next).toEqual({ ...newPbdSummary(), header: { ...original.header, number: "" }, battalionData: original.battalionData });
    const reopened = restorePbdSummary(encodePbdSummary(next));
    const nextCompany = company(3);
    nextCompany.fileName = nextCompany.fileName.replace("02.01.2027", "03.01.2027");
    nextCompany.paragraphs = nextCompany.paragraphs.map((s) => s.replaceAll("02.01.2027", "03.01.2027"));
    const loaded = await importPbdBatch(reopened, ["next.docx"], async () => nextCompany);
    expect(loaded.sources[0].date).toBe("2027-01-03");
    const text = summaryDocument(loaded).lines.map((line) => line.text).join("\n");
    expect(text).toContain("Перша, Друга");
    expect(text).toContain("о/с – 75%");
    expect(text).toContain("Рядок 2");
    expect(text).toContain("Вступ");
    expect(text).toContain("Чергування");
    expect(text).not.toMatch(/за попередню добу|Запис [12]/u);
    const later = newPbdSummary(loaded);
    later.battalionData!.duty = "";
    expect(loaded.battalionData!.duty).toBe("Чергування");
    expect(newPbdSummary(later).battalionData!.duty).toBe("");
  });

  it("restores Word numbering in standard lists and keeps repeated records, with no duplicated introductions or signatures", async () => {
    const state = await batch();
    const lines = summaryDocument(state).lines.map((row) => row.text);
    expect(lines.filter((s) => s === state.introductions["7"])).toHaveLength(1);
    expect(lines).toEqual(expect.arrayContaining(["1. Папір — 2 шт.", "2. Папір — 2 шт.", "Пункт 1", "Пункт 2", "1) 08:10 (02.01.2027), тест 1"]));
    expect(lines.join("\n")).not.toMatch(/ТЕСТЕНКО|Друкар|Доукомплектування|3\.5\. /u);
    expect(summaryDocument(editSection(state, "7", "Моє формулювання — 1 шт.")).lines)
      .toContainEqual({ kind: "body", text: "Моє формулювання — 1 шт." });
    expect(summaryDocument(editSection(state, "7", "Відсутні")).lines)
      .toContainEqual({ kind: "body", text: state.introductions["7"] + " Відсутні" });
  });

  it("requires confirmation per incorrect period and resets decisions when replacing a file", async () => {
    const state = await batch();
    const templateBody = template.paragraphs.slice(template.paragraphs.indexOf(field("6.1")) + 1,
      template.paragraphs.indexOf(field("6.2"))).join("\n").replace("{{period_start_date}}", "01.01.2027")
      .replace("{{period_end_date}}", "02.01.2027").replace(/\{\{\w+\}\}/gu, "1");
    state.sources[1].sections["6.1"] = templateBody;
    const wrong = templateBody.replace("за період з 18:01 год 01.01.2027 по 18:00 год 02.01.2027",
      "за минулу добу (з 18:01 31.12.2026 по 18:00 01.01. 2027)") + "\nДодаток від 31.12.2026";
    state.sources[0].sections["6.1"] = wrong;
    const initial = part(state, "6.1");
    expect(initial.summed).toBe(false);
    expect(initial.warning).toContain("31.12.2026–01.01.2027");
    expect(initial.periods[0].expected).toBe("01.01.2027–02.01.2027");
    state.sources[0].confirmedPeriod = { "6.1": true };
    state.zeroAbsent = { "6.1": true };
    const after = part(restorePbdSummary(encodePbdSummary(state)), "6.1");
    expect(after.summed).toBe(true);
    expect(after.text).toContain("склали 2 осіб");
    expect(after.text).toContain("Додаток від 31.12.2026");
    expect(state.sources[0].sections["6.1"]).toBe(wrong);
    expect(changeSources(state, [...state.sources].reverse()).zeroAbsent).toEqual(state.zeroAbsent);
    const next = await importPbdBatch(state, ["new.docx"], async () => ({ ...company(1), fingerprint: "revision" }), 0);
    expect(next.zeroAbsent).toEqual({});
    expect(next.sources[0].confirmedPeriod).toBeUndefined();
  });
});


it("keeps the same order, list counts and source documents across a full 64-file batch", async () => {
  const files = Array.from({ length: 64 }, (_, i) => company(64 - i));
  const names = files.map((file) => file.fileName);
  const source = async (name: string) => files.find((file) => file.fileName === name)!;
  const state = await importPbdBatch(newPbdSummary(), names, source);
  const parts = generateParts(restorePbdSummary(encodePbdSummary(state)));
  const text = (id: string) => parts.find((p) => p.id === id)!.text;
  expect(text("2.2").match(/ПІДР-ТЕСТ-\d+:/gu)).toEqual(state.sources.map((s) => s.unit + ":"));
  expect(text("3.3").match(/Запис \d+/gu)).toEqual(Array.from({ length: 64 }, (_, i) => "Запис " + (i + 1)));
  expect(text("7").split("\n")).toHaveLength(64);
  expect(text("7")).toContain("64. Папір — 2 шт.");
  expect(text("8").split("\n")).toHaveLength(64);
  expect(state.sources.every((s) => !s.sections["7"].includes("1. Папір"))).toBe(true);
  await expect(importPbdBatch(state, ["extra.docx"], source)).rejects.toThrow(/64/u);
});
