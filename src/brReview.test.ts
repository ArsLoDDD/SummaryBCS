import { describe, expect, it } from "vitest";
import { BR_FORM_MARKERS } from "./brFormModel";
import { createBrDocument } from "./brModel";
import { brReview } from "./brReview";

function draft() {
  const doc = createBrDocument({ fileName: "Примірник.docx", bytes: [80, 75, 3, 4],
    paragraphs: [...BR_FORM_MARKERS].map((text, i) => ({ text, id: "p:" + i })) });
  doc.fieldValues = {
    "{{Номер БР}}": "№ 07", "{{Дата документа}}": "29.02.2028", "{{Час документа}}": "23:59",
    "{{Кому адресована БР}}": "Адресат", "{{Посада підписанта}}": "Керівник",
    "{{Звання підписанта}}": "Звання", "{{Підписант}}": "Ім’я ПРИКЛАД",
  };
  return doc;
}

describe("draft review before export", () => {
  it("detects a duplicate only in another draft on the same day", () => {
    const doc = draft(), other = draft();
    other.fieldValues["{{Номер БР}}"] = "07";
    expect(brReview(doc, [doc])).toEqual([]);
    expect(brReview(doc, [doc, other])).toEqual([expect.stringContaining("інша чернетка")]);
    other.fieldValues["{{Дата документа}}"] = "01.03.2028";
    expect(brReview(doc, [doc, other])).toEqual([]);
  });
  it("flags impossible dates, incomplete people and an empty item without changing a draft", () => {
    const doc = draft();
    Object.assign(doc.fieldValues, { "{{Дата документа}}": "29.02.2026", "{{Час документа}}": "24:00",
      "{{Номер БР}}": "№", "{{Підписант}}": " " });
    doc.acknowledgements = [{ id: "a", rank: "", fullName: "", position: "" }];
    doc.sectionThreeBlocks = [{ id: "b", text: "Заголовок", items: [{ id: "i", text: "" }] }];
    const before = structuredClone(doc);
    const warnings = brReview(doc, [doc]).join(" ");
    for (const term of ["дату", "час", "номер", "підписанта", "ПІБ", "порожній пункт"]) expect(warnings).toContain(term);
    expect(doc).toEqual(before);
  });
  it("does not impose the built-in fields on a custom template", () => {
    const doc = draft();
    doc.template.paragraphs = [{ id: "p:0", text: "{{Дата документа}}" }];
    doc.fieldValues = {};
    expect(brReview(doc, [])).toEqual([]);
  });
});
