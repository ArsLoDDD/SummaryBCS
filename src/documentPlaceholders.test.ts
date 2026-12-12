import { describe, expect, it } from "vitest";
import { spreadsheetPattern } from "./documentPlaceholders";
import { changeNameFormat, currentNameFormat, presentFields, fieldSummary, fillDocumentText, makeSpreadsheetFill, missingFields, personRequirements, restoreDocumentFill } from "./documentTextFields";
import { changeSampleDate, sampleDates } from "./DocumentSampleDates";
import { appendBrSectionThreeItem, blockIssue } from "./BrSectionThreeFields";
import { restoreBrSectionThree } from "./brSectionThree";

const people = [
  { id: "a", name: "Ірина ТЕСТОВА", rank: "Ранг А", job: "Діловод" },
  { id: "b", name: "Марко ПРИКЛАД", rank: "Ранг Б", job: "Редактор" },
];

describe("spreadsheet labels in document text", () => {
  it("converts known mixed-case and misspelled markers, leaves other writing alone", () => {
    const text = "Тест_Екіпаж, ТЕСТЕКІПАж, ТестПозиція, ТЕСТРОЗИЦІЯ, ТЕСТ_НП, ТЕСТНП.";
    const pattern = spreadsheetPattern(text);
    expect(pattern).toBe("{{Екіпаж}}, {{Екіпаж}}, {{Позиція}}, {{Позиція}}, {{Населений пункт}}, {{Населений пункт}}.");
    expect(spreadsheetPattern(pattern)).toBe(pattern);
    expect(fieldSummary(pattern)).toEqual(["Екіпаж", "Позиція", "Населений пункт"]);
    const unchanged = "{{Поле автора}} ТЕСТНП2 НетестЕКІПАЖ Назва міста, назва позиції. Тестовий запис.";
    expect(spreadsheetPattern(unchanged)).toBe(unchanged);
  });
  it("turns explicit coordinate samples into one editable field and leaves literals alone", () => {
    const pattern = spreadsheetPattern("ТЕСТКОРИ Тест_Координати ТЕСТ MGRS {{MGRS}} Код ТЕСТ-01 ТЕСТКОРИ2");
    expect(pattern).toBe("{{Координати}} {{Координати}} {{Координати}} {{MGRS}} Код ТЕСТ-01 ТЕСТКОРИ2");
    expect(fieldSummary(pattern)).toEqual(["Координати"]);
    expect(fillDocumentText({ pattern, coordinates: "ТЕСТ-02" }, 400).text)
      .toBe("ТЕСТ-02 ТЕСТ-02 ТЕСТ-02 ТЕСТ-02 Код ТЕСТ-01 ТЕСТКОРИ2");
    expect(presentFields("ТЕСТ_КОРИ ТЕСТКООРДИНАТИ ТЕСТMGRS {{Координати позиції}}")).toEqual(["coordinates"]);
  });
  it("replaces an explicit role, rank and sample name once, including tabs or missing spaces", () => {
    const pattern = spreadsheetPattern("діловод, старший солдат\tТЕСТ Тест Тест.");
    expect(pattern).toBe("{{Посада, звання і ПІБ}}.");
    expect(fillDocumentText({ pattern, people }, 4000).text).toBe("Діловод, Ранг А Ірина ТЕСТОВА, Редактор, Ранг Б Марко ПРИКЛАД.");
    expect(spreadsheetPattern("солдатТЕСТ Тест Тестч.")).toBe("{{Звання і ПІБ}}.");
    expect(spreadsheetPattern("Адресат — штаб-сержанту ТЕСТ Тест Тест.")).toBe("Адресат — {{Звання і ПІБ}}.");
  });
  it("expands a simple sample list once, with no multiplication by the number of examples", () => {
    const pattern = spreadsheetPattern("Список\\nсолдат ТЕСТ Тест Тест;\\nстарший солдат ТЕСТ Тест Тест;\\nсержант ТЕСТ Тест Тест.".replaceAll("\\n", "\n"));
    expect(pattern).toBe("Список\n{{Список осіб}}.");
    expect(fillDocumentText({ pattern, people }, 4000).text).toBe("Список\nРанг А Ірина ТЕСТОВА;\nРанг Б Марко ПРИКЛАД.");
    expect(personRequirements(pattern)).toMatchObject({ minimum: 1, indexed: false });
  });
  it("preserves individual notes, prevents blank slots and follows explicit order", () => {
    const pattern = spreadsheetPattern("солдат ТЕСТ Тест Тест — версія А;\nсолдат ТЕСТ Тест Тест — версія Б.");
    expect(personRequirements(pattern)).toMatchObject({ minimum: 2, indexed: true });
    expect(missingFields({ pattern, people: [people[0]] })).toEqual(["Особа 2"]);
    const value = fillDocumentText({ pattern, people: [...people].reverse() }, 4000);
    expect(value.text).toBe("Ранг Б Марко ПРИКЛАД — версія А;\nРанг А Ірина ТЕСТОВА — версія Б.");
    expect(restoreDocumentFill(value.fill, value.text, 4000)).toEqual(value.fill);
  });
  it("allows manual values and applies the saved administrative names only when requested", () => {
    const pattern = spreadsheetPattern("КОРОТКА_НАЗВА_ПІДРОЗДІЛУ, НАЗВАКСП, ТЕСТАВТО, ТЕСТНОМЕРА, ТЕСТ1 / ТЕСТ2.");
    const input = makeSpreadsheetFill(pattern, "Відділ", "Офіс");
    expect(missingFields(input)).toEqual(["Автомобіль","Номер авто","Значення 1","Значення 2"]);
    const out = fillDocumentText({ ...input, vehicle: "Авто", plate: "123", extra1: "А", extra2: "Б" }, 4000);
    expect(out.text).toBe("Відділ, Офіс, Авто, 123, А / Б.");
    expect(restoreDocumentFill(out.fill, out.text, 4000)).toEqual(out.fill);
  });
  it("validates new drafts and keeps completed text independent of its Excel template", () => {
    const block = appendBrSectionThreeItem({ id: "b", text: "Редакція", items: [] }, "ТЕСТНП · ТЕСТ Тест Тест", "Рядок")!;
    expect(blockIssue(block)).toContain("Населений пункт");
    const full = { ...block, items: block.items.map((entry) => ({ ...entry,
      ...fillDocumentText({ ...entry.fill!, people, locality: "Місто" }, 4000) })) };
    expect(blockIssue(full)).toBe("");
    expect(restoreBrSectionThree([full])).toEqual([full]);
    expect(block.items[0].text).toContain("{{ПІБ}}");
  });
  it("keeps date corrections limited to identical whole values and never rewrites invalid or unselected values", () => {
    const text = "01.12.2026 09:30 / 02.12.2026 09:30 / 109:301";
    expect(sampleDates(text)).toEqual([["01.12.2026",1],["02.12.2026",1],["09:30",2]]);
    expect(changeSampleDate(text,"09:30","10:15")).toBe("01.12.2026 10:15 / 02.12.2026 10:15 / 109:301");
    expect(changeSampleDate(text,"01.12.2026","2026-02-29")).toBe(text);
    expect(changeSampleDate(text,"01.12.2026","2027-01-02")).toContain("02.01.2027 09:30 / 02.12.2026");
  });
});


it("lets the author include job titles without losing row numbers, notes, or chosen people", () => {
  const text = "ст. сержант ТЕСТ Тест Тест · {{Район}}\nмол. сержант ТЕСТ Тест Тест · {{Район}}";
  const pattern = spreadsheetPattern(text);
  expect(pattern).toBe("{{Звання і ПІБ 1}} · {{Район}}\n{{Звання і ПІБ 2}} · {{Район}}");
  expect(currentNameFormat(presentFields(pattern))).toBe("person");
  const full = changeNameFormat(pattern, "profile");
  expect(fillDocumentText({ pattern: full, area: "Місто", people }, 4000).text)
    .toBe("Діловод, Ранг А Ірина ТЕСТОВА · Місто\nРедактор, Ранг Б Марко ПРИКЛАД · Місто");
  expect(changeNameFormat(full, "person")).toBe(pattern);
  expect(changeNameFormat("{{Список осіб}}.", "profile")).toBe("{{Список із посадами}}.");
  expect(changeNameFormat("{{Посада}}, {{ПІБ}}", "profile")).toBe("{{Посада}}, {{ПІБ}}");
  expect(spreadsheetPattern("ТЕСТ Тест Тест, редактор, солдат ТЕСТ Тест Тест."))
    .toBe("{{ПІБ 1}}, {{Посада, звання і ПІБ 2}}.");
});
it("leaves an overly long setting to fill manually and normalizes a multi-line setting", () => {
  const pattern = "{{Підрозділ}}, {{Назва КСП}}";
  const draft = makeSpreadsheetFill(pattern, "  Назва\n  відділу ", "а".repeat(251));
  expect(missingFields(draft)).toEqual(["Назва КСП"]);
  expect(fillDocumentText(draft, 4000).text).toBe("Назва відділу, {{Назва КСП}}");
});

it("keeps repeated custom uppercase labels together and other names independent", () => {
  const pattern = spreadsheetPattern("НАЗВА_ВІДДІЛУ · НАЗВА_РЕЄСТРУ · НАЗВА_ВІДДІЛУ");
  expect(spreadsheetPattern(pattern)).toBe(pattern);
  expect(missingFields({ pattern })).toEqual(["Назва ВІДДІЛУ", "Назва РЕЄСТРУ"]);
  const filled = fillDocumentText({ pattern, title1: "А", title2: "Б" }, 4000);
  expect(filled.text).toBe("А · Б · А");
  expect(restoreDocumentFill(filled.fill, filled.text, 4000)).toEqual(filled.fill);
  expect(spreadsheetPattern(pattern + " НАЗВА_ФОРМИ")).toContain("{{Назва 3 · ФОРМИ}}");
});
