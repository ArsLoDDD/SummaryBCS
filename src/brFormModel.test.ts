import { describe, expect, it } from "vitest";
import { BR_ACKNOWLEDGEMENTS_MARKER, BR_FORM_SECTION_MARKERS, BR_SECTION_THREE_LEAD_KEY, isBrFormTemplate, restoreBrAcknowledgements } from "./brFormModel";
import { applyBrAdministrativeDefaults, brAdministrativeDefaults, createNewBrDraft } from "./brRequisites";
import { buildBrParagraphEdits, createBrDocument, duplicateBrDocument, restoreBrWorkspace, serializeBrWorkspace } from "./brModel";

const now = new Date("2026-12-11T09:10:00Z");
const fixture = () => createBrDocument({
  fileName: "Тестова форма.docx", bytes: [80, 75, 3, 4],
  paragraphs: [
    "{{Кому адресована БР}} КОРОТКА_НАЗВА_ПІДРОЗДІЛУ",
    "{{Чия БР}} {{Старший підрозділ}} ({{Повна назва підрозділу}}) №{{Номер БР}} {{Назва КСП}} {{Населений пункт КСП}}",
    ...BR_FORM_SECTION_MARKERS, "{{Посада підписанта}} {{Звання підписанта}} {{Підписант}}", BR_ACKNOWLEDGEMENTS_MARKER,
  ].map((text, index) => ({ id: `p:${index}`, text })),
}, now);
const entries = [{ id: "a", position: "Посада 1", rank: "Звання 1", fullName: "Приклад 1" },
  { id: "b", position: "Посада 2", rank: "", fullName: "Приклад 2" }];

describe("manual BR form", () => {
  it("leaves the recipient unset on new documents and preserves an intentional blank", async () => {
    const imported = { fileName: "Форма.docx", bytes: [80, 75, 3, 4], paragraphs: fixture().template.paragraphs };
    const doc = await createNewBrDraft(null, async () => imported, now);
    expect(doc.fieldValues).not.toHaveProperty("{{Кому адресована БР}}");
    expect(doc.fieldValues).not.toHaveProperty("{{Номер БР}}");
    doc.fieldValues["{{Кому адресована БР}}"] = "";
    const restored = restoreBrWorkspace({ version: 1, documents: [doc], selectedId: doc.id });
    expect(restored.documents[0].fieldValues["{{Кому адресована БР}}"]).toBe("");
    expect(applyBrAdministrativeDefaults(fixture(), {}).fieldValues).not.toHaveProperty("{{Кому адресована БР}}");
  });
  it("inherits shared metadata; only issuance role and full unit names render uppercase", () => {
    const defaults = brAdministrativeDefaults({ unitName: "Умовна", battalionHeading: "Старшої організації",
      documentRequisites: { brIssuer: "керівника", unitFullName: "Мала організація", seniorUnitShortName: "СО",
        brKspName: "Умовна назва", brKspLocality: "Місто", signerPosition: "Керівник", signerRank: "Звання", signerFullName: "Умовна Особа" } }, now);
    const doc = applyBrAdministrativeDefaults(fixture(), defaults);
    doc.fieldValues["{{Кому адресована БР}}"] = "Одержувачу";
    doc.fieldValues["{{Номер БР}}"] = "123";
    expect(buildBrParagraphEdits(doc)).toEqual(expect.arrayContaining([
      { id: "p:0", text: "Одержувачу Умовна" },
      { id: "p:1", text: "КЕРІВНИКА Старшої організації (МАЛА ОРГАНІЗАЦІЯ) №123 Умовна назва Місто" },
      { id: "p:7", text: "Керівник Звання Умовна Особа" },
    ]));
    expect(doc.fieldValues["{{Чия БР}}"]).toBe("керівника");
  });

  it("fills only the supplied defaults; clearing fields and literal user text are respected", () => {
    const doc = applyBrAdministrativeDefaults(fixture(), {});
    expect(doc.fieldValues).toMatchObject({ "{{Розділ 1}}": "Згідно щоденного розвідувального зведення.", "{{Розділ 2}}": "По запиту.",
      "{{Розділ 4}}": "Без змін.", "{{Розділ 5}}": "З отриманням даного бойового розпорядження." });
    expect(doc.fieldValues).not.toHaveProperty("{{Розділ 3}}");
    doc.fieldValues["{{Розділ 2}}"] = "";
    doc.fieldValues["{{Розділ 3}}"] = "Введено вручну: {{Розділ 1}} & <приклад>";
    expect(buildBrParagraphEdits(doc)).toEqual(expect.arrayContaining([
      { id: "p:3", text: "" }, { id: "p:4", text: "Введено вручну: {{Розділ 1}} & <приклад>" },
    ]));
  });

  it("keeps acknowledgements apart from the main signer and preserves them on reload", () => {
    const doc = fixture(); doc.acknowledgements = entries;
    const payload = serializeBrWorkspace({ version: 1, documents: [doc], selectedId: doc.id });
    const reloaded = restoreBrWorkspace(JSON.parse(payload)).documents[0];
    expect(reloaded.acknowledgements).toEqual(entries);
    expect(buildBrParagraphEdits(reloaded)).toContainEqual({ id: "p:8", text: "Посада 1\nЗвання 1\tПриклад 1\n\nПосада 2\n\tПриклад 2" });
    expect(duplicateBrDocument(reloaded, now).acknowledgements).toEqual([]);
  });

  it("uses a single tab rather than template padding between rank and signer name", () => {
    const doc = fixture();
    doc.template.paragraphs[7].text = "{{Звання підписанта}}                       {{Підписант}}";
    doc.fieldValues["{{Звання підписанта}}"] = "старший секретар";
    doc.fieldValues["{{Підписант}}"] = "Ірина ПРИКЛАД";
    expect(buildBrParagraphEdits(doc)).toContainEqual({ id: "p:7", text: "старший секретар\tІрина ПРИКЛАД" });
  });

  it("places manual numbered text in section 3 only, preserves legacy text, and renumbers after removal", () => {
    const doc = fixture();
    doc.fieldValues["{{Розділ 3}}"] = "Збережений вступ";
    doc.literalInsertions = [{ id: "prior", paragraphId: "p:4", text: "Попередня вставка" }];
    doc.sectionThreeBlocks = [
      { id: "b1", text: "Ручний блок", items: [{ id: "i1", text: "Один" }, { id: "i2", text: "Два {{Розділ 1}} & <текст>" }] },
      { id: "b2", text: "Другий блок", items: [{ id: "i3", text: "Ручний пункт" }] },
    ];
    const render = (document: ReturnType<typeof fixture>) => buildBrParagraphEdits(document).find(({ id }) => id === "p:4")?.text;
    expect(render(doc)).toBe("Збережений вступ\nПопередня вставка\n3.1. Ручний блок\n3.1.1. Один\n3.1.2. Два {{Розділ 1}} & <текст>\n3.2. Другий блок\n3.2.1. Ручний пункт");
    const reloaded = restoreBrWorkspace(JSON.parse(serializeBrWorkspace({ version: 1, documents: [doc], selectedId: doc.id }))).documents[0];
    expect(reloaded.sectionThreeBlocks).toEqual(doc.sectionThreeBlocks);
    expect(render({ ...reloaded, sectionThreeBlocks: reloaded.sectionThreeBlocks?.slice(1) })).toBe("Збережений вступ\nПопередня вставка\n3.1. Другий блок\n3.1.1. Ручний пункт");
    expect(duplicateBrDocument(reloaded, now).sectionThreeBlocks).toEqual([]);
  });

  it("keeps the optional unnumbered line after legacy insertions and before 3.1, including on restore", () => {
    const doc = fixture();
    const render = (document: ReturnType<typeof fixture>) => buildBrParagraphEdits(document).find(({ id }) => id === "p:4")?.text;
    doc.fieldValues[BR_SECTION_THREE_LEAD_KEY] = "НАКАЗУЮ:";
    expect(render(doc)).toBe("НАКАЗУЮ:");
    doc.fieldValues["{{Розділ 3}}"] = "Вступ\n  Наказую:  ";
    doc.literalInsertions = [{ id: "past", paragraphId: "p:4", text: "Збережений текст" }];
    doc.sectionThreeBlocks = [
      { id: "b1", text: "Блок А", items: [{ id: "i1", text: "Пункт А" }] },
      { id: "b2", text: "Блок Б", items: [] },
    ];
    const reloaded = restoreBrWorkspace(JSON.parse(serializeBrWorkspace({ version: 1, documents: [doc], selectedId: doc.id }))).documents[0];
    expect(render(reloaded)).toBe("Вступ\nЗбережений текст\nНАКАЗУЮ:\n3.1. Блок А\n3.1.1. Пункт А\n3.2. Блок Б");
    expect(reloaded.fieldValues).toEqual(doc.fieldValues);
    expect(render({ ...reloaded, sectionThreeBlocks: doc.sectionThreeBlocks.slice(1) })).toBe("Вступ\nЗбережений текст\nНАКАЗУЮ:\n3.1. Блок Б");
    reloaded.fieldValues[BR_SECTION_THREE_LEAD_KEY] = "";
    expect(render(reloaded)).toContain("Вступ\n  Наказую:  \nЗбережений текст\n3.1.");
    reloaded.fieldValues["{{Розділ 3}}"] = "";
    reloaded.fieldValues[BR_SECTION_THREE_LEAD_KEY] = "Рядок {{Розділ 1}}";
    expect(render(reloaded)).toContain("Збережений текст\nРядок {{Розділ 1}}\n3.1.");
    expect(duplicateBrDocument(reloaded, now).fieldValues).not.toHaveProperty(BR_SECTION_THREE_LEAD_KEY);
  });

  it("rejects malformed numbered blocks and changes exceeding the Word paragraph limit", () => {
    const doc = fixture();
    const draft = (sectionThreeBlocks: unknown) => ({ version: 1, documents: [{ ...doc, sectionThreeBlocks }], selectedId: doc.id });
    expect(() => restoreBrWorkspace(draft([{ id: "a", text: "", items: [{ id: "a", text: "" }] }]))).toThrow("Некоректні блоки");
    expect(() => restoreBrWorkspace(draft([{ id: "a", text: "\u0000", items: [] }]))).toThrow("Некоректні блоки");
    expect(() => restoreBrWorkspace(draft([{ id: "a", text: "", items: [{ id: "b", text: "x".repeat(4001) }] }]))).toThrow("Некоректні блоки");
    expect(() => restoreBrWorkspace(draft([{ id: "a", text: "", items: Array.from({ length: 5 }, (_, i) => ({ id: `item-${i}`, text: "я".repeat(4000) })) }]))).toThrow("32 КБ");
  });

  it("validates duplicate, malformed, and oversized acknowledgement records", () => {
    expect(() => restoreBrAcknowledgements([entries[0], entries[0]])).toThrow();
    expect(() => restoreBrAcknowledgements([{ ...entries[0], position: "\u0000" }])).toThrow();
    expect(() => restoreBrAcknowledgements([{ ...entries[0], fullName: "x".repeat(501) }])).toThrow();
    expect(() => restoreBrAcknowledgements(Array(1))).toThrow();
    expect(restoreBrAcknowledgements([{ ...entries[0], fullName: "Тест ☑ 😀" }])).toHaveLength(1);
  });

  it("leaves old or custom templates unaffected unless the whole form contract is present", () => {
    const doc = fixture();
    doc.template.paragraphs = [{ id: "p:0", text: "{{Розділ 1}} {{Інший маркер}}" }];
    expect(isBrFormTemplate(doc.template.paragraphs)).toBe(false);
    expect(applyBrAdministrativeDefaults(doc, {}).fieldValues).toEqual({});
    expect(buildBrParagraphEdits(doc)).toEqual([]);
    const form = fixture();
    form.paragraphEdits["p:4"] = "{{Інший маркер}}";
    expect(buildBrParagraphEdits(form)).not.toContainEqual({ id: "p:4", text: "" });
  });
});
