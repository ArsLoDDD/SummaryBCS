import { describe, expect, it } from "vitest";
import { createBlock, emptyPerson, personKey } from "./structure";
import { documentDirectory, groupDisplay } from "./documentDirectory";
import { newSpreadsheetPattern, spreadsheetPattern } from "./documentPlaceholders";
import { changePersonParagraph, personRecords, resizePersonRecords } from "./personRecords";
import { rosterPattern } from "./rosterPattern";
import { fillDocumentText, missingFields, personRequirements, restoreDocumentFill, startDocumentText, toggleHoursPattern } from "./documentTextFields";

const a = { id: "a", name: "Олена ПРИКЛАД", rank: "Ранг А", job: "Редактор" };
const b = { id: "b", name: "Іван ЗРАЗОК", rank: "Ранг Б", job: "Діловод", attachedFrom: "Інший відділ" };
const c = { ...a, id: "c", name: "Софія ФОРМА" };
const sample = "солдат ТЕСТ Тест Тест";
const list = "Перелік\n" + [sample, sample, sample + " (5 РУБАК (якщо прикомандировані з іншого підрозділу))", sample + " (5 РУБАК)"].join(";\n") + ".";

describe("personnel lists in spreadsheet cells", () => {
  it("removes the conditional example and expands a list to the number of selected names", () => {
    const pattern = spreadsheetPattern(list);
    expect(pattern).toBe("Перелік\n{{Список осіб}}.");
    expect(personRequirements(pattern)).toMatchObject({ indexed: false, minimum: 1 });
    for (const people of [[a], [b, a], [a,b,c,{ ...a, id: "d" }, { ...c, id: "e" }]]) {
      const out = fillDocumentText({ pattern, people }, 4000);
      expect(out.text.split("\n").length).toBe(people.length + 1);
      expect(out.text).not.toMatch(/5 РУБАК|прикоманд|\{\{/u);
      expect(out.text.includes("(Інший відділ)")).toBe(people.includes(b));
      expect(restoreDocumentFill(JSON.parse(JSON.stringify(out.fill)), out.text, 4000)).toEqual(out.fill);
    }
    expect(spreadsheetPattern("Заголовок (без змін)")).toBe("Заголовок (без змін)");
    const saved = "{{Звання і ПІБ 1}};\n{{Звання і ПІБ 2}} (5 РУБАК).";
    expect(rosterPattern(saved)).toBe("{{Список осіб}}.");
  });

  it("associates the unit with the person and requires a missing unit only if marked attached", () => {
    const group = { ...createBlock("crew"), id: "one", slots: 2 };
    const other = { ...createBlock("attached"), id: "two", slots: 1 };
    const data = { blocks: [group, other], positions: [], positionByBlock: {}, peopleBySlot: {
      [personKey("one", 0)]: { ...emptyPerson("one"), fullName: a.name, rank: a.rank },
      [personKey("one", 1)]: { ...emptyPerson("one"), fullName: b.name, rank: b.rank, attachedFrom: b.attachedFrom },
      [personKey("two", 0)]: { ...emptyPerson("two"), fullName: c.name, rank: c.rank },
    } };
    const roster = groupDisplay(data, "one").people;
    const attached = documentDirectory(data).people.find((row) => row.name === c.name)!;
    expect(roster.map((p) => p.attachedFrom)).toEqual([undefined, b.attachedFrom]);
    const pattern = "{{Звання і ПІБ}}";
    expect(missingFields({ pattern, people: [...roster, attached] })).toEqual(["Рідний підрозділ особи 3"]);
    const out = fillDocumentText({ pattern, people: [roster[1], roster[0]] }, 4000);
    expect(out.text).toBe("Ранг Б Іван ЗРАЗОК (Інший відділ), Ранг А Олена ПРИКЛАД");
    const invalid = { pattern, people: [{ ...b, attachedFrom: "x\ny" }, a] };
    expect(() => restoreDocumentFill(invalid, out.text, 4000)).toThrow();
  });

  it("initializes a new form date only once and leaves dates of completed entries in place", () => {
    const literal = "З 11:00 08.09.2026 року";
    const pattern = newSpreadsheetPattern(literal + " " + sample, "2026-12-12");
    expect(pattern).toBe("З 11:00 12.12.2026 року {{Звання і ПІБ}}");
    expect(newSpreadsheetPattern(literal, "2026-12-12")).toBe(literal);
    const first = fillDocumentText({ pattern, people: [a] }, 4000);
    expect(restoreDocumentFill(first.fill, first.text, 4000).pattern).toBe(pattern);
  });

  it("expands only pure time rows and preserves independent comments", () => {
    const period = "з 12:30 год 03.02.2025 по 15:30 год 03.02.2025";
    const rows = ["-" + sample + " – " + period, "-" + sample + " – " + period];
    const pattern = spreadsheetPattern("Перелік\n" + rows.join(";\n") + ".");
    expect(pattern).toBe("Перелік\n{{Чергування}}.");
    expect(toggleHoursPattern(pattern)).toBe("Перелік\n{{Список осіб}}.");
    expect(toggleHoursPattern(toggleHoursPattern(pattern))).toBe(pattern);
    const reverse = "Запис " + period + "; " + period + " — " + sample;
    expect(spreadsheetPattern(reverse + ";\n" + reverse + ".")).toBe("Запис {{Чергування}}.");
    expect(spreadsheetPattern(sample + " з 10:00 по 11:00, " + sample + " з 11:00 по 12:00.")).toBe("{{Чергування}}.");
    const annotated = spreadsheetPattern(sample + " — перший текст;\n" + sample + " — інший текст.");
    expect(personRequirements(annotated)).toMatchObject({ indexed: true, minimum: 2 });
    expect(toggleHoursPattern(annotated)).toBe(annotated);
  });
});

describe("repeating personal paragraphs", () => {
  const input = "Реєстр\n" + sample + ":\nФорма А.\n" + sample + ":\nФорма Б.";
  const pattern = spreadsheetPattern(input);
  it("starts with a single heading, keeps an edit on reordering and adds only blank extra rows", () => {
    const initial = startDocumentText(pattern, 4000);
    expect(initial.text).not.toContain("Форма Б");
    expect(personRequirements(pattern)).toMatchObject({ indexed: false, minimum: 1 });
    const next = resizePersonRecords(initial.fill!.pattern, [], [a, b], pattern);
    expect(next).toBe(pattern);
    const changed = resizePersonRecords(next.replace("Форма А", "Правка"), [a, b], [b, a], pattern);
    const out = fillDocumentText({ pattern: changed, people: [b, a] }, 4000);
    expect(out.text).toBe("Реєстр\nРанг Б Іван ЗРАЗОК (Інший відділ):\nФорма Б.\nРанг А Олена ПРИКЛАД:\nПравка.");
    expect(resizePersonRecords(changed, [b, a], [b], pattern)).not.toContain("Правка");
    const more = resizePersonRecords(changed, [b, a], [b, a, c], pattern);
    expect(personRecords(more)?.records.length).toBe(3);
    expect(missingFields({ pattern: more, people: [b, a, c] })).toEqual(["Текст під ПІБ 3"]);
    const completed = changePersonParagraph(more, 2, "Нова примітка.");
    expect(missingFields({ pattern: completed, people: [b, a, c] })).toEqual([]);
    expect(fillDocumentText({ pattern: completed, people: [b, a, c] }, 4000).text).toContain("Софія ФОРМА:\nНова примітка.");
  });
  it("leaves a separate footer independent of the number of records", () => {
    const combined = spreadsheetPattern(input + "\n\nОкремо " + sample + ".");
    expect(combined).toContain("{{Інші особи}}");
    const out = fillDocumentText({ pattern: combined, people: [a], additional: [b,c] }, 4000);
    expect(out.text).toBe("Реєстр\nРанг А Олена ПРИКЛАД:\nФорма А.\n\nОкремо Ранг Б Іван ЗРАЗОК (Інший відділ), Ранг А Софія ФОРМА.");
    expect(restoreDocumentFill(out.fill, out.text, 4000)).toEqual(out.fill);
  });
});
