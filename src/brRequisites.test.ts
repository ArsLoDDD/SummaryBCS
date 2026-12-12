import { describe, expect, it, vi } from "vitest";
import { DEFAULT_BATTALION_HEADING } from "./bcsSettings";
import { buildBrParagraphEdits, createBrDocument, createBrWorkspace, duplicateBrDocument, restoreBrWorkspace, serializeBrWorkspace, type ImportedManualDocument } from "./brModel";
import { applyBrAdministrativeDefaults, brAdministrativeDefaults, createNewBrDraft, type BrAdministrativeSource } from "./brRequisites";

const now = new Date("2026-12-11T09:12:00.000Z");
const imported = (): ImportedManualDocument => ({ fileName: "Стандартний приклад.docx", bytes: [80, 75, 3, 4], paragraphs: [
  { id: "p:0", text: "№{{Номер БР}} від {{Дата документа}} {{Час документа}}" },
  { id: "p:1", text: "КОРОТКА_НАЗВА_ПІДРОЗДІЛУ (ПОВНА НАЗВА ПІДРОЗДІЛУ) {{Старший підрозділ}}" },
  { id: "p:2", text: "{{Посада підписанта}} {{Звання підписанта}} {{Підписант}}" },
  { id: "p:3", text: "{{Повна назва підрозділу в родовому відмінку}} {{Номер військової частини}} АКТУАЛЬНИЙРІК" },
  { id: "p:4", text: "НАЗВА_ІНШОГО_ПОЛЯ {{Довільний текст}}" },
] });
const source = (): BrAdministrativeSource => ({ unitName: "УМОВНИЙ ПІДРОЗДІЛ", battalionHeading: "Налаштований старший підрозділ", battalionHeadingConfigured: true,
  documentRequisites: { unitFullName: "Повна умовна назва", unitFullNameGenitive: "Повної умовної назви", militaryUnit: "А0000", seniorUnitShortName: "СТАРШИЙ ПІДРОЗДІЛ", signerPosition: "Керівник\nпідрозділу", signerRank: "Умовне звання", signerFullName: "ПРИКЛАД Іван" } });

describe("administrative BR snapshots", () => {
  it("fills available administrative markers without inventing a number or arbitrary text", () => {
    const original = createBrDocument(imported(), now); const before = structuredClone(original);
    const filled = applyBrAdministrativeDefaults(original, brAdministrativeDefaults(source(), now));
    expect(filled.fieldValues).toMatchObject({
      "КОРОТКА_НАЗВА_ПІДРОЗДІЛУ": "УМОВНИЙ ПІДРОЗДІЛ", "ПОВНА НАЗВА ПІДРОЗДІЛУ": "Повна умовна назва",
      "{{Старший підрозділ}}": "СТАРШИЙ ПІДРОЗДІЛ", "{{Посада підписанта}}": "Керівник\nпідрозділу",
      "{{Звання підписанта}}": "Умовне звання", "{{Підписант}}": "ПРИКЛАД Іван",
      "{{Повна назва підрозділу в родовому відмінку}}": "Повної умовної назви", "{{Номер військової частини}}": "А0000",
      "{{Дата документа}}": "11.12.2026", "{{Час документа}}": "11:12", "АКТУАЛЬНИЙРІК": "2026",
    });
    expect(filled.fieldValues).not.toHaveProperty("{{Номер БР}}");
    expect(filled.fieldValues).not.toHaveProperty("НАЗВА_ІНШОГО_ПОЛЯ");
    expect(filled.fieldValues).not.toHaveProperty("{{Довільний текст}}");
    expect(buildBrParagraphEdits(filled)[0].text).toBe("№{{Номер БР}} від 11.12.2026 11:12");
    expect(original).toEqual(before);
  });
  it("does not promote the old sample heading to a configured unit or fill missing settings", () => {
    const defaults = brAdministrativeDefaults({ unitName: " ", battalionHeading: DEFAULT_BATTALION_HEADING, documentRequisites: { signerRank: " " } }, now);
    expect(defaults).not.toHaveProperty("{{Старший підрозділ}}");
    expect(defaults).not.toHaveProperty("КОРОТКА_НАЗВА_ПІДРОЗДІЛУ");
    expect(defaults).not.toHaveProperty("{{Звання підписанта}}");
    expect(brAdministrativeDefaults({ battalionHeading: "Дійсне налаштоване значення", battalionHeadingConfigured: true }, now)["{{Старший підрозділ}}"])
      .toBe("Дійсне налаштоване значення");
    expect(brAdministrativeDefaults({ battalionHeading: DEFAULT_BATTALION_HEADING, battalionHeadingConfigured: true }, now)["{{Старший підрозділ}}"])
      .toBe(DEFAULT_BATTALION_HEADING);
  });
  it("keeps existing manual values including an intentional empty value when defaults are applied", () => {
    const document = createBrDocument(imported(), now);
    document.fieldValues = { "КОРОТКА_НАЗВА_ПІДРОЗДІЛУ": "Ручне значення", "{{Підписант}}": "", "{{Дата документа}}": "01.01.2020" };
    const filled = applyBrAdministrativeDefaults(document, brAdministrativeDefaults(source(), now));
    expect(filled.fieldValues["КОРОТКА_НАЗВА_ПІДРОЗДІЛУ"]).toBe("Ручне значення");
    expect(filled.fieldValues["{{Підписант}}"]).toBe("");
    expect(filled.fieldValues["{{Дата документа}}"]).toBe("01.01.2020");
  });
  it("uses Kyiv issuing metadata, not a reporting day from another workspace", () => {
    const values = { ...source(), reportDate: "2040-05-04" };
    const defaults = brAdministrativeDefaults(values, new Date("2026-12-31T23:15:00.000Z"));
    expect(defaults["{{Дата документа}}"]).toBe("01.01.2027");
    expect(defaults["{{Час документа}}"]).toBe("01:15"); expect(defaults.АКТУАЛЬНИЙРІК).toBe("2027");
  });
  it("creates a new document with new settings while keeping the saved historical one unchanged", () => {
    const old = applyBrAdministrativeDefaults(createBrDocument(imported(), now), brAdministrativeDefaults(source(), now));
    old.fieldValues["{{Номер БР}}"] = "17";
    const before = structuredClone(old);
    const changedSource = source(); changedSource.unitName = "НОВЕ ЗНАЧЕННЯ";
    const copy = applyBrAdministrativeDefaults(duplicateBrDocument(old, now), brAdministrativeDefaults(changedSource, now));
    expect(copy.fieldValues["КОРОТКА_НАЗВА_ПІДРОЗДІЛУ"]).toBe("НОВЕ ЗНАЧЕННЯ");
    expect(copy.fieldValues).not.toHaveProperty("{{Номер БР}}");
    expect(old).toEqual(before);
    expect(restoreBrWorkspace({ version: 1, selectedId: old.id, documents: [old] }).documents[0]).toEqual(old);
  });
});

describe("explicitly created BR drafts", () => {
  it("starts with no drafts and creates a blank numbered section only on request", async () => {
    const empty = createBrWorkspace();
    expect(restoreBrWorkspace(JSON.parse(serializeBrWorkspace(empty))).documents).toEqual([]);
    const load = vi.fn(async () => imported());
    const created = await createNewBrDraft(source(), load, now);
    expect(load).toHaveBeenCalledExactlyOnceWith();
    expect(created).toMatchObject({ title: "БР", sectionThreeBlocks: [], paragraphEdits: {} });
    expect(created.fieldValues).not.toHaveProperty("{{Номер БР}}");
    expect(empty.documents).toEqual([]);
  });
  it("captures administrative defaults before a delayed template load finishes", async () => {
    const values = source(); let complete!: (value: ImportedManualDocument) => void;
    const pending = createNewBrDraft(values, () => new Promise((resolve) => { complete = resolve; }), now);
    values.unitName = "ЗМІНЕНО ПІД ЧАС ЗАВАНТАЖЕННЯ"; values.documentRequisites!.signerFullName = "Змінений підписант";
    complete(imported()); const created = await pending;
    expect(created.fieldValues["КОРОТКА_НАЗВА_ПІДРОЗДІЛУ"]).toBe("УМОВНИЙ ПІДРОЗДІЛ");
    expect(created.fieldValues["{{Підписант}}"]).toBe("ПРИКЛАД Іван");
  });
  it("rejects failed builtin loading without returning a savable empty replacement and allows retry", async () => {
    await expect(createNewBrDraft(source(), async () => { throw new Error("Макет недоступний"); }, now)).rejects.toThrow("Макет недоступний");
    await expect(createNewBrDraft(source(), async () => imported(), now)).resolves.toMatchObject({ title: "БР" });
  });
  it("rejects invalid initialization markers instead of silently rebuilding a profile", () => {
    expect(() => restoreBrWorkspace({ ...createBrWorkspace(), initialized: "true" })).toThrow();
    expect(restoreBrWorkspace({ version: 1, selectedId: null, documents: [] })).not.toHaveProperty("initialized");
  });
});
