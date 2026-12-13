import { describe, expect, it } from "vitest";
import {
  documentFieldNames, editDocumentText, fieldMarker, fillDocumentText, missingFields,
  patchDocumentText, personRequirements, presentFields, withPositionCoordinates, restoreDocumentFill, type DocumentField, type DocumentFill,
} from "./documentTextFields";

const limit = 4000;
const crew = { id: "g1", name: "Весна" };
const position = { id: "p1", name: "Канцелярія" };
const people = [
  { id: "a", name: "Ірина ТЕСТ", rank: "Ранг А", job: "Діловод" },
  { id: "b", name: "Олег ПРИКЛАД", rank: "Ранг Б", job: "Редактор" },
];
function render(pattern: string) {
  return fillDocumentText({ pattern, crew, position, people, area: "Центральний" }, limit);
}

describe("display fields in a document fragment", () => {
  it("recognizes each canonical marker, normalized labels and whole legacy tokens in source order", () => {
    for (const key of Object.keys(documentFieldNames) as DocumentField[]) {
      expect(presentFields(fieldMarker(key))).toEqual([key]);
    }
    const pattern = "ТЕСТПОЗИЦІЯ «ТЕСТ_ЕКІПАЖ» {{ НАЗВА_ПОЗИЦІЇ }}\nТЕСТ_ПОЗИЦІЯ ТЕСТЕКІПАЖ КОРОТКА_НАЗВА_ЕКІПАЖУ {{назва  екіпажу}}";
    expect(presentFields(pattern)).toEqual(["position", "crew"]);
    expect(render(pattern).text).toBe("Канцелярія «Весна» Канцелярія\nКанцелярія Весна Весна Весна");
  });
  it("leaves similar words, other application fields and punctuation untouched", () => {
    const literal = "  аТЕСТ_ЕКІПАЖ ТЕСТ_ПОЗИЦІЯ2 ТЕСТЕКІПАЖ_Б {{Назва}} {{ПІБ автора}}\n";
    expect(render(literal)).toEqual({ text: literal });
    expect(render(literal + "({{ПІБ}}).").text).toBe(literal + "(Ірина ТЕСТ, Олег ПРИКЛАД).");
  });
  it("changes every occurrence of one selection, keeping literal lookalikes and other fields intact", () => {
    const first = render("Весна · {{Екіпаж}} · {{Позиція}} · ТЕСТ_ЕКІПАЖ");
    const changed = fillDocumentText({ ...first.fill!, crew: { id: "g2", name: "Осінь" } }, limit);
    expect(changed.text).toBe("Весна · Осінь · Канцелярія · Осінь");
    expect(first.text).toBe("Весна · Весна · Канцелярія · Весна");
    expect(first.fill).not.toHaveProperty("people");
    expect(first.fill).not.toHaveProperty("area");
    const cleared = fillDocumentText({ ...changed.fill!, crew: undefined }, limit);
    expect(cleared.text).toBe("Весна · {{Екіпаж}} · Канцелярія · ТЕСТ_ЕКІПАЖ");
    expect(missingFields(cleared.fill!)).toEqual(["Екіпаж"]);
  });
  it("treats values as literal data even when they contain a recognized token or replacement syntax", () => {
    const name = "$& {{Посада}} ТЕСТ_ПОЗИЦІЯ";
    const filled = fillDocumentText({ pattern: "{{Екіпаж}} / {{Позиція}}", crew: { ...crew, name }, position }, limit);
    expect(filled.text).toBe(name + " / Канцелярія");
    expect(missingFields(filled.fill!)).toEqual([]);
  });
  it("retains multiple names in the selected order and associates ranks with the correct person", () => {
    const pattern = "{{ПІБ осіб}}\n{{звання та піб}}\n{{посада}}\n{{Звання}}";
    const combined = fillDocumentText({ pattern, people: [people[1], people[0]] }, limit);
    expect(combined.text).toBe("Олег ПРИКЛАД, Ірина ТЕСТ\nРанг Б Олег ПРИКЛАД, Ранг А Ірина ТЕСТ\nРедактор, Діловод\nРанг Б, Ранг А");
    const single = fillDocumentText({ ...combined.fill!, people: [people[0]] }, limit);
    expect(single.text).toBe("Ірина ТЕСТ\nРанг А Ірина ТЕСТ\nДіловод\nРанг А");
    expect(render("{{Людина}} / {{Особи}}").text).toBe("Ірина ТЕСТ, Олег ПРИКЛАД / Ірина ТЕСТ, Олег ПРИКЛАД");
  });
  it("shows the missing field when one of several required values is empty", () => {
    const result = fillDocumentText({
      pattern: "{{ПІБ}} · {{Посада}} · {{Район}}", people: [people[0], { ...people[1], job: "" }], area: "  ",
    }, limit);
    expect(result.text).toBe("Ірина ТЕСТ, Олег ПРИКЛАД · {{Посада}} · {{Район}}");
    expect(missingFields(result.fill!)).toEqual(["Посада", "Район"]);
  });
});

describe("manual edits of resolved text", () => {
  it("numbers a second and third person independently after the first replacement is visible", () => {
    const first = fillDocumentText({ pattern: fieldMarker("person"), people: [people[0]] }, limit);
    const second = patchDocumentText(first, first.text.length, first.text.length, " / " + fieldMarker("person"), limit);
    expect(second.text).toBe("Ранг А Ірина ТЕСТ / {{Звання і ПІБ 2}}");
    expect(missingFields(second.fill!)).toEqual(["Особа 2"]);
    const populated = fillDocumentText({ ...second.fill!, people }, limit);
    const third = patchDocumentText(populated, populated.text.length, populated.text.length, " / " + fieldMarker("profile"), limit);
    expect(third.text).toBe("Ранг А Ірина ТЕСТ / Ранг Б Олег ПРИКЛАД / {{Посада, звання і ПІБ 3}}");
    expect(personRequirements(third.fill!.pattern)).toMatchObject({ minimum: 3, indexed: true });
    const complete = fillDocumentText({ ...third.fill!, people: [...people, { ...people[0], id: "c", name: "Софія" }] }, limit);
    expect(complete.text).toBe("Ранг А Ірина ТЕСТ / Ранг Б Олег ПРИКЛАД / Діловод, Ранг А Софія");
    expect(restoreDocumentFill(JSON.parse(JSON.stringify(complete.fill)), complete.text, limit)).toEqual(complete.fill);
  });
  it("does not displace a selected person when inserting a name before that field", () => {
    const first = fillDocumentText({ pattern: "Відділ {{ПІБ}}", people: [people[0]] }, limit);
    const next = patchDocumentText(first, 0, 0, "{{ПІБ}} · ", limit);
    expect(next.text).toBe("{{ПІБ 2}} · Відділ Ірина ТЕСТ");
    expect(fillDocumentText({ ...next.fill!, people }, limit).text).toBe("Олег ПРИКЛАД · Відділ Ірина ТЕСТ");
  });
  it("pairs repeated component fields, while preserving deliberate references and variable-length lists", () => {
    const row = "{{Посада}}, {{Звання}} {{ПІБ}}";
    const text = editDocumentText({ text: "" }, row + "\n" + row, limit);
    expect(fillDocumentText({ ...text.fill!, people }, limit).text)
      .toBe("Діловод, Ранг А Ірина ТЕСТ\nРедактор, Ранг Б Олег ПРИКЛАД");
    const explicit = fillDocumentText({ pattern: "{{ПІБ 1}} = {{ПІБ 1}}. {{ПІБ}} · {{Список ПІБ}}", people }, limit);
    expect(explicit.text).toBe("Ірина ТЕСТ = Ірина ТЕСТ. Олег ПРИКЛАД · Ірина ТЕСТ;\nОлег ПРИКЛАД");
  });
  it("reads old linked fields without silently rewriting an archived text", () => {
    const old = { pattern: "{{Звання і ПІБ}}, {{Звання і ПІБ}}", people: [people[0]] };
    const text = "Ранг А Ірина ТЕСТ, Ранг А Ірина ТЕСТ";
    expect(restoreDocumentFill(old, text, limit)).toEqual(old);
    expect(fillDocumentText(old, limit).text).toBe("Ранг А Ірина ТЕСТ, {{Звання і ПІБ 2}}");
  });
  it("does not turn the 101st inserted field into a copy of all selected names", () => {
    const initial = fillDocumentText({ pattern: fieldMarker("person").repeat(100) }, limit);
    expect(personRequirements(initial.fill!.pattern).minimum).toBe(100);
    expect(() => patchDocumentText(initial, initial.text.length, initial.text.length, fieldMarker("person"), limit)).toThrow("100");
  });
  it("keeps substitutions active when adjacent text changes before or after a field", () => {
    const first = render("«{{Екіпаж}}»");
    const withPrefix = editDocumentText(first, "Назва «Весна»", limit);
    const withSuffix = editDocumentText(withPrefix, "Назва «Весна» у реєстрі", limit);
    expect(withSuffix.fill?.pattern).toBe("Назва «{{Екіпаж}}» у реєстрі");
    expect(fillDocumentText({ ...withSuffix.fill!, crew: { id: "g2", name: "Літо" } }, limit).text)
      .toBe("Назва «Літо» у реєстрі");
  });
  it("preserves bare Excel tokens when letters or numbers are inserted exactly at their edges", () => {
    const before = render("ТЕСТ_ЕКІПАЖ");
    const edited = patchDocumentText(before, before.text.length, before.text.length, "2", limit);
    expect(edited.text).toBe("Весна2");
    expect(edited.fill?.crew).toEqual(crew);
    const prefixed = editDocumentText(edited, "АВесна2", limit);
    expect(prefixed.text).toBe("АВесна2");
    expect(fillDocumentText({ ...prefixed.fill!, crew: { id: "g2", name: "Літо" } }, limit).text).toBe("АЛіто2");
  });
  it("keeps the visible spelling of unresolved Excel markers on unrelated edits", () => {
    const before = fillDocumentText({ pattern: "ТЕСТ_ЕКІПАЖ / ТЕСТ_ПОЗИЦІЯ", crew }, limit);
    const edited = editDocumentText(before, before.text + ".", limit);
    expect(edited.text).toBe("Весна / ТЕСТ_ПОЗИЦІЯ.");
    expect(missingFields(edited.fill!)).toEqual(["Позиція"]);
    expect(fillDocumentText({ ...edited.fill!, position }, limit).text).toBe("Весна / Канцелярія.");
  });
  it("detaches only the edited occurrence, keeping the other one active", () => {
    const before = render("{{Екіпаж}} / {{Екіпаж}}");
    const edited = editDocumentText(before, "Весна / Веселка", limit);
    expect(edited.fill?.pattern).toBe("{{Екіпаж}} / Веселка");
    expect(fillDocumentText({ ...edited.fill!, crew: { id: "g2", name: "Осінь" } }, limit).text)
      .toBe("Осінь / Веселка");
    expect(editDocumentText(edited, "Осока / Веселка", limit)).toEqual({ text: "Осока / Веселка" });
  });
  it("marks a selected literal range and removes obsolete selections when replacing the field", () => {
    const marked = patchDocumentText({ text: "Автор — зразок" }, 8, 14, fieldMarker("name"), limit);
    expect(marked.text).toBe("Автор — {{ПІБ}}");
    const named = fillDocumentText({ ...marked.fill!, people: [people[0]] }, limit);
    const changed = patchDocumentText(named, 8, named.text.length, fieldMarker("job"), limit);
    expect(changed.text).toBe("Автор — Діловод");
    const removed = patchDocumentText(changed, 8, changed.text.length, "невідомий", limit);
    expect(removed).toEqual({ text: "Автор — невідомий" });
  });
});

describe("stored template data and limits", () => {
  it("reopens independent snapshots from JSON without consulting a directory", () => {
    const value = render("{{ПІБ}} · {{Екіпаж}} · {{Позиція}} · {{Район}}");
    const stored: DocumentFill = JSON.parse(JSON.stringify(value.fill));
    const restored = restoreDocumentFill(stored, value.text, limit);
    expect(restored).toEqual(value.fill);
    stored.people![0].name = "Зміна";
    stored.position!.name = "Зміна";
    expect(fillDocumentText(restored, limit)).toEqual(value);
  });
  it("rejects mismatches, unused properties, duplicates, hidden characters and unrecognized data", () => {
    const value = render("{{ПІБ}} · {{Екіпаж}}");
    const valid = value.fill!;
    for (const invalid of [
      null, {}, { ...valid, extra: true }, { ...valid, position }, { ...valid, pattern: value.text },
      { ...valid, crew: { ...crew, phone: "private" } }, { ...valid, crew: { ...crew, id: " " } },
      { ...valid, people: [people[0], { ...people[1], id: people[0].id }] },
      { ...valid, people: [{ ...people[0], job: "Нова\nлінія" }, people[1]] },
      { ...valid, people: Array.from({ length: 101 }, (_, i) => ({ ...people[0], id: String(i) })) },
    ]) expect(() => restoreDocumentFill(invalid, value.text, limit)).toThrow();
    expect(() => restoreDocumentFill(valid, value.text + "!", limit)).toThrow();
  });
  it("allows the exact UTF-16 boundary and rejects either a longer pattern or expanded result", () => {
    const tag = fieldMarker("crew");
    const input = { pattern: "а".repeat(limit - tag.length) + tag, crew: { id: "g", name: "🙂".repeat(tag.length / 2) } };
    const exact = fillDocumentText(input, limit);
    expect(exact.text.length).toBe(limit);
    expect(restoreDocumentFill(exact.fill, exact.text, limit)).toEqual(input);
    expect(() => fillDocumentText({ ...input, pattern: input.pattern + "!" }, limit)).toThrow();
    expect(() => fillDocumentText({ ...input, crew: { ...input.crew, name: input.crew.name + "!" } }, limit)).toThrow();
    expect(() => fillDocumentText({ pattern: tag + "!", crew: { ...crew, name: "а".repeat(12) } }, 12)).toThrow();
  });
});

it("keeps earlier fields after the DOM normalizes Excel line endings", () => {
  const value = render("{{Екіпаж}}\r\n{{ПІБ}}\r\nПідпис");
  const changed = editDocumentText(value, value.text.replaceAll("\r\n", "\n") + " 1", limit);
  expect(changed.fill?.pattern).toBe("{{Екіпаж}}\n{{ПІБ}}\nПідпис 1");
  expect(changed.fill?.people).toEqual(people);
});

it("does not silently omit a missing rank when the combined field was requested", () => {
  const value = fillDocumentText({ pattern: "{{Звання і ПІБ}}", people: [{ ...people[0], rank: "" }] }, limit);
  expect(missingFields(value.fill!)).toEqual(["Звання і ПІБ"]);
});

it("adds the linked field once to an older position pattern and respects its closing quote", () => {
  const plain = "Зала «{{Позиція}}», {{Населений пункт}}.";
  const expanded = withPositionCoordinates(plain);
  expect(expanded).toBe("Зала «{{Позиція}}» ({{Координати}}), {{Населений пункт}}.");
  expect(withPositionCoordinates(expanded)).toBe(expanded);
  expect(withPositionCoordinates("{{MGRS}} / {{Позиція}}")).toBe("{{MGRS}} / {{Позиція}}");
  expect(withPositionCoordinates("{{Район}}")).toBe("{{Район}}");
  const value = fillDocumentText({ pattern: expanded, position, locality: "Місто", coordinates: "ТЕСТ-01" }, limit);
  expect(value.text).toBe("Зала «Канцелярія» (ТЕСТ-01), Місто.");
  expect(restoreDocumentFill(value.fill, value.text, limit)).toEqual(value.fill);
});
