import { describe, expect, it, vi } from "vitest";
import {
  BR_MAX_DRAFT_BYTES, BR_MAX_TEMPLATE_BYTES, brDocumentMarkers, brFileName, brMarkerLabel, buildBrParagraphEdits,
  createBrDocument, createBrLiteralInsertion, createBrWorkspace, decodeManualDocumentBytes, duplicateBrDocument,
  encodeManualDocumentBytes, restoreBrWorkspace, serializeBrWorkspace, validateBrDraftPayload,
  type BrDocument, type ImportedManualDocument,
} from "./brModel";

// Innocent model-only fixture. Real DOCX archives/security are covered by native tests.
function imported(): ImportedManualDocument {
  return { fileName: "Приклад документа.docx", bytes: [80, 75, 3, 4, 0, 127, 255], paragraphs: [
    { id: "p:0", text: "Назва: {{Назва}}" },
    { id: "p:1", text: "Поле: НАЗВА_ОРГАНІЗАЦІЇ; {{Назва}}" },
    { id: "p:2", text: "Звичайний незмінний текст." },
    { id: "p:3", text: "" },
  ] };
}
function document(): BrDocument { return createBrDocument(imported(), new Date("2026-12-11T09:00:00.000Z")); }
function state(doc = document()) { return { ...createBrWorkspace(), selectedId: doc.id, documents: [doc] }; }

describe("manual Word document model", () => {
  it("starts with no invented document or business content", () => {
    expect(createBrWorkspace()).toEqual({ version: 1, selectedId: null, documents: [] });
    expect(restoreBrWorkspace(createBrWorkspace())).toEqual(createBrWorkspace());
  });
  it("retains the exact supplied original bytes and text without autofilling values", () => {
    const original = imported(); const before = structuredClone(original);
    const created = createBrDocument(original, new Date("2026-12-11T09:00:00.000Z"));
    expect(decodeManualDocumentBytes(created.template)).toEqual(original.bytes);
    expect(created.template.paragraphs).toEqual(original.paragraphs);
    expect(created.fieldValues).toEqual({}); expect(created.paragraphEdits).toEqual({});
    expect(buildBrParagraphEdits(created)).toEqual([]);
    expect(original).toEqual(before);
    original.bytes[4] = 99; original.paragraphs[0].text = "Стороння зміна";
    expect(decodeManualDocumentBytes(created.template)[4]).toBe(0);
    expect(created.template.paragraphs[0].text).toBe("Назва: {{Назва}}");
  });
  it("checks a shared maximum-size template once without decoding its full contents on restore", () => {
    const doc = document();
    const value = btoa("PK\x03\x04" + "\0".repeat(BR_MAX_TEMPLATE_BYTES - 4));
    doc.template.contentBase64 = value;
    const copy = structuredClone(doc);
    copy.id = "copy";
    const decode = vi.spyOn(globalThis, "atob");
    try {
      const restored = restoreBrWorkspace({ ...state(doc), documents: [doc, copy] });
      expect(restored.documents).toHaveLength(2);
      expect(decode.mock.calls.length).toBeLessThanOrEqual(2);
      expect(decode.mock.calls.every(([input]) => input.length <= 8)).toBe(true);
    } finally { decode.mockRestore(); }
    expect(decodeManualDocumentBytes(doc.template)).toHaveLength(BR_MAX_TEMPLATE_BYTES);
    // One extra byte fits the same encoded length by removing one padding character.
    copy.template.contentBase64 = value.slice(0, -4) + "AAA=";
    expect(() => restoreBrWorkspace({ ...state(doc), documents: [doc, copy] })).toThrow("Word");
  });
  it("accepts only canonical Base64 padding, a strict alphabet and the complete ZIP signature", () => {
    const doc = document();
    for (const [index, value] of ["UEsDBA==", "UEsDBAA=", "UEsDBAAA"].entries()) {
      doc.template.contentBase64 = value;
      expect(decodeManualDocumentBytes(restoreBrWorkspace(state(doc)).documents[0].template)).toHaveLength(index + 4);
    }
    for (const value of ["UEsDBB==", "UEsDBAB=", "UEsDBA=", "UEsDB===", "UEsD=A==", "UEsDBA==AAAA", "UEsDBA \n", "UEsDBA-_", "UEsDBQ=="]) {
      doc.template.contentBase64 = value;
      expect(() => restoreBrWorkspace(state(doc)), value).toThrow();
      expect(() => decodeManualDocumentBytes(doc.template), value).toThrow();
    }
  });
  it("derives fields only from markers in user text, never from roster or document semantics", () => {
    const doc = document();
    expect(brDocumentMarkers(doc)).toEqual(["{{Назва}}", "НАЗВА_ОРГАНІЗАЦІЇ"]);
    expect(brMarkerLabel("{{ Назва_поля }}")).toBe("Назва поля");
    expect(brMarkerLabel("НАЗВА_ОРГАНІЗАЦІЇ")).toBe("Назва організації");
    doc.paragraphEdits["p:2"] = "Новий {{Номер}}";
    expect(brDocumentMarkers(doc)).toContain("{{Номер}}");
  });
  it("recognizes raw named markers and uppercase parenthesized labels from a source", () => {
    const doc = document();
    doc.paragraphEdits["p:2"] = "НАЗВАНП АКТУАЛЬНИЙРІК (ПОВНА НАЗВА ОРГАНІЗАЦІЇ) звичайний текст";
    expect(brDocumentMarkers(doc)).toEqual(["{{Назва}}", "НАЗВА_ОРГАНІЗАЦІЇ", "НАЗВАНП", "АКТУАЛЬНИЙРІК", "ПОВНА НАЗВА ОРГАНІЗАЦІЇ"]);
  });
  it("replaces repeated markers but preserves blank values and literal dollar/XML characters", () => {
    const doc = document(); const original = structuredClone(doc.template);
    doc.fieldValues = { "{{Назва}}": "Приклад & <Тест> \"$&\"", "НАЗВА_ОРГАНІЗАЦІЇ": "" };
    expect(buildBrParagraphEdits(doc)).toEqual([
      { id: "p:0", text: "Назва: Приклад & <Тест> \"$&\"" },
      { id: "p:1", text: "Поле: НАЗВА_ОРГАНІЗАЦІЇ; Приклад & <Тест> \"$&\"" },
    ]);
    expect(doc.template).toEqual(original);
  });
  it("does not recursively substitute another marker typed as a literal value", () => {
    const doc = document();
    doc.fieldValues = { "{{Назва}}": "НАЗВА_ОРГАНІЗАЦІЇ", "НАЗВА_ОРГАНІЗАЦІЇ": "Приклад" };
    expect(buildBrParagraphEdits(doc)).toEqual([
      { id: "p:0", text: "Назва: НАЗВА_ОРГАНІЗАЦІЇ" }, { id: "p:1", text: "Поле: Приклад; НАЗВА_ОРГАНІЗАЦІЇ" },
    ]);
  });
  it("applies the longest exact token before its prefix and preserves a zero string", () => {
    const doc = document();
    doc.paragraphEdits["p:2"] = "НАЗВА_А НАЗВА_А_Б";
    doc.fieldValues = { "НАЗВА_А": "0", "НАЗВА_А_Б": "Повний" };
    expect(buildBrParagraphEdits(doc)).toEqual([{ id: "p:2", text: "0 Повний" }]);
  });
  it("allows direct manual changes, blank paragraphs, newlines and tabs without replacing unrelated text", () => {
    const doc = document();
    doc.paragraphEdits = { "p:2": "", "p:3": "Текст\nДругий рядок\tКінець 😀" };
    expect(buildBrParagraphEdits(doc)).toEqual([{ id: "p:2", text: "" }, { id: "p:3", text: "Текст\nДругий рядок\tКінець 😀" }]);
  });
  it("creates a clean new document from the immutable original template", () => {
    const doc = document(); doc.fieldValues["{{Назва}}"] = "Старе"; doc.paragraphEdits["p:2"] = "Зміна";
    const copy = duplicateBrDocument(doc, new Date("2026-12-12T09:00:00.000Z"));
    expect(copy.id).not.toBe(doc.id); expect(copy.template).toEqual(doc.template);
    expect(copy.fieldValues).toEqual({}); expect(copy.paragraphEdits).toEqual({});
    expect(doc.fieldValues["{{Назва}}"]).toBe("Старе");
  });
  it("uses a different safe default export filename, preserving the original source name", () => {
    const doc = document(); expect(brFileName(doc)).toBe("Приклад документа_заповнений.docx");
    doc.title = "../Проба: текст?\n";
    expect(brFileName(doc)).toBe("Проба текст_заповнений.docx");
    expect(doc.template.fileName).toBe("Приклад документа.docx");
  });
  it("bounds long Unicode titles without splitting a surrogate or exceeding a filesystem filename limit", () => {
    const doc = document(); doc.title = "😀長".repeat(70);
    const name = brFileName(doc);
    expect(new TextEncoder().encode(name).byteLength).toBeLessThanOrEqual(250);
    expect(name).not.toMatch(/[\ud800-\udfff](?![\udc00-\udfff])/u);
    const long = document(); long.title = "а".repeat(256);
    const copy = duplicateBrDocument(long, new Date("2026-12-12T00:00:00.000Z"));
    expect(new TextEncoder().encode(copy.title).byteLength).toBeLessThanOrEqual(512);
    expect(() => restoreBrWorkspace(state(copy))).not.toThrow();
    expect(long.title).toHaveLength(256);
  });
  it("rejects a 101st document before commit without changing the previous 100 drafts", () => {
    const doc = document();
    const documents = Array.from({ length: 100 }, (_, index) => ({ ...doc, id: `document-${index}` }));
    const previous = { ...createBrWorkspace(), documents, selectedId: documents[0].id };
    const before = JSON.stringify(previous);
    expect(() => serializeBrWorkspace({ ...previous, documents: [...documents, { ...doc, id: "extra" }] })).toThrow("100");
    expect(JSON.stringify(previous)).toBe(before);
    expect(() => validateBrDraftPayload(before)).not.toThrow();
    const invalidTitle = document(); invalidTitle.title = "長".repeat(200);
    expect(() => serializeBrWorkspace(state(invalidTitle))).toThrow("Назва файла");
  });
  it("round-trips all manual choices and original bytes through saved JSON", () => {
    const doc = document(); doc.fieldValues["{{Назва}}"] = "Введено вручну"; doc.paragraphEdits["p:2"] = "Інший текст";
    const original = state(doc); const payload = serializeBrWorkspace(original);
    expect(validateBrDraftPayload(payload)).toBe(payload);
    expect(restoreBrWorkspace(JSON.parse(payload))).toEqual(original);
    expect(JSON.stringify(original)).toBe(payload);
  });
  it("reads older optional manual-field metadata without inventing values", () => {
    const raw = JSON.parse(JSON.stringify(state())); delete raw.selectedId; delete raw.documents[0].fieldValues; delete raw.documents[0].paragraphEdits;
    const restored = restoreBrWorkspace(raw);
    expect(restored.selectedId).toBe(raw.documents[0].id);
    expect(restored.documents[0].fieldValues).toEqual({}); expect(restored.documents[0].paragraphEdits).toEqual({});
  });
  it("rejects unknown schema, broken selection, duplicates and damaged source instead of resetting", () => {
    const original = state();
    for (const raw of [{ ...original, version: 99 }, { ...original, selectedId: "missing" }, { ...original, documents: [...original.documents, original.documents[0]] }]) expect(() => restoreBrWorkspace(raw)).toThrow();
    const bad = JSON.parse(JSON.stringify(original)); bad.documents[0].template.contentBase64 = "not-base64";
    expect(() => restoreBrWorkspace(bad)).toThrow(); expect(original.documents).toHaveLength(1);
    for (const bytes of [[], [80, 75, 3, -1], [80, 75, 3, 256], [1, 2, 3, 4]]) expect(() => encodeManualDocumentBytes(bytes)).toThrow();
  });
  it("rejects edits addressed to a nonexistent paragraph and invalid XML characters before saving", () => {
    const doc = document(); doc.paragraphEdits["p:999"] = "Невідомий";
    expect(() => serializeBrWorkspace(state(doc))).toThrow();
    for (const text of ["\u0000", "\u000b", "\ufffe", "\uffff", "\ud800"]) {
      const value = document(); value.paragraphEdits["p:2"] = text;
      expect(() => serializeBrWorkspace(state(value)), JSON.stringify(text)).toThrow();
      expect(() => restoreBrWorkspace(state(value))).toThrow();
    }
  });
  it("rejects duplicate paragraph IDs, unsafe object keys and overlong UTF-8 edits", () => {
    const doc = document(); doc.template.paragraphs.push({ ...doc.template.paragraphs[0] });
    expect(() => restoreBrWorkspace(state(doc))).toThrow();
    const hostile = JSON.parse(JSON.stringify(state())); hostile.documents[0].fieldValues = JSON.parse('{"__proto__":"bad"}');
    expect(() => restoreBrWorkspace(hostile)).toThrow();
    const long = document(); long.paragraphEdits["p:2"] = "а".repeat(16_385);
    expect(() => serializeBrWorkspace(state(long))).toThrow("32 КБ");
  });
  it("checks the total native edit budget and the serialized draft cap before committing", () => {
    const doc = document(); doc.template.paragraphs = Array.from({ length: 34 }, (_, index) => ({ id: `p:${index}`, text: "Початок" }));
    doc.paragraphEdits = Object.fromEntries(doc.template.paragraphs.map((paragraph) => [paragraph.id, "x".repeat(32_768)]));
    expect(() => serializeBrWorkspace(state(doc))).toThrow("1 МБ");
    expect(() => validateBrDraftPayload("x".repeat(BR_MAX_DRAFT_BYTES + 1))).toThrow("20 МБ");
  });
});

describe("literal user-selected text fragments", () => {
  it("appends exactly selected text after template substitution without turning it into fields", () => {
    const doc = document();
    doc.fieldValues = { "{{Назва}}": "Заповнено", "НАЗВА_ОРГАНІЗАЦІЇ": "Значення" };
    const literal = "  {{Назва}} & <рядок> $& НАЗВА_ОРГАНІЗАЦІЇ\r\n\tКінець  ";
    doc.literalInsertions = [createBrLiteralInsertion("p:0", literal)];
    expect(buildBrParagraphEdits(doc)).toEqual([
      { id: "p:0", text: `Назва: Заповнено\n${literal}` },
      { id: "p:1", text: "Поле: Значення; Заповнено" },
    ]);
    expect(brDocumentMarkers(doc)).not.toContain("{{рядок}}");
    expect(doc.literalInsertions[0].text).toBe(literal);
  });
  it("does not add new marker controls from literal text absent from the original template", () => {
    const doc = document(); const before = brDocumentMarkers(doc);
    doc.literalInsertions = [createBrLiteralInsertion("p:2", "{{Новий маркер}} НАЗВА_ДОДАТКОВОГО_ПОЛЯ")];
    expect(brDocumentMarkers(doc)).toEqual(before);
    expect(buildBrParagraphEdits(doc)).toEqual([{ id: "p:2", text: "Звичайний незмінний текст.\n{{Новий маркер}} НАЗВА_ДОДАТКОВОГО_ПОЛЯ" }]);
  });
  it("keeps independent repeated additions in user order without merging or modifying the source", () => {
    const doc = document(); const original = structuredClone(doc.template);
    const first = createBrLiteralInsertion("p:2", "Перший");
    const otherParagraph = createBrLiteralInsertion("p:3", "Інший абзац");
    const repeated = createBrLiteralInsertion("p:2", "Перший");
    expect(repeated.id).not.toBe(first.id);
    doc.literalInsertions = [first, otherParagraph, repeated];
    expect(buildBrParagraphEdits(doc)).toEqual([
      { id: "p:2", text: "Звичайний незмінний текст.\nПерший\nПерший" },
      { id: "p:3", text: "Інший абзац" },
    ]);
    expect(doc.template).toEqual(original);
    const changed = { ...doc, literalInsertions: doc.literalInsertions.map((insertion) => insertion.id === first.id ? { ...insertion, text: "Відредаговано" } : insertion) };
    expect(buildBrParagraphEdits(changed)[0].text).toContain("\nВідредаговано\nПерший");
    expect(doc.literalInsertions[0].text).toBe("Перший");
    const removed = { ...changed, literalInsertions: changed.literalInsertions.filter((insertion) => insertion.id !== repeated.id) };
    expect(buildBrParagraphEdits(removed)[0].text).toBe("Звичайний незмінний текст.\nВідредаговано");
  });
  it("combines manual paragraph changes with literal appends and ignores only truly empty fragments", () => {
    const doc = document(); doc.paragraphEdits["p:2"] = "Ручний текст {{Назва}}"; doc.fieldValues["{{Назва}}"] = "А";
    doc.literalInsertions = [createBrLiteralInsertion("p:2", ""), createBrLiteralInsertion("p:2", "\n  "), createBrLiteralInsertion("p:3", ""), createBrLiteralInsertion("p:3", "Текст")];
    expect(buildBrParagraphEdits(doc)).toEqual([
      { id: "p:0", text: "Назва: А" },
      { id: "p:1", text: "Поле: НАЗВА_ОРГАНІЗАЦІЇ; А" },
      { id: "p:2", text: "Ручний текст А\n\n  " }, { id: "p:3", text: "Текст" },
    ]);
  });
  it("round-trips optional insertions without adding the field to old documents", () => {
    const old = document();
    const oldRestored = restoreBrWorkspace(JSON.parse(serializeBrWorkspace(state(old))));
    expect(oldRestored.documents[0]).not.toHaveProperty("literalInsertions");
    const doc = document(); doc.literalInsertions = [createBrLiteralInsertion("p:0", "{{Назва}} лишається текстом"), createBrLiteralInsertion("p:3", "Другий")];
    const payload = serializeBrWorkspace(state(doc));
    expect(validateBrDraftPayload(payload)).toBe(payload);
    const restored = restoreBrWorkspace(JSON.parse(payload));
    expect(restored.documents[0].literalInsertions).toEqual(doc.literalInsertions);
    expect(buildBrParagraphEdits(restored.documents[0])).toEqual(buildBrParagraphEdits(doc));
  });
  it("clears literal additions only in a new copy of a document", () => {
    const doc = document(); doc.literalInsertions = [createBrLiteralInsertion("p:2", "Оригінальний фрагмент")];
    const before = structuredClone(doc);
    const copy = duplicateBrDocument(doc, new Date("2026-12-12T00:00:00.000Z"));
    expect(copy.literalInsertions).toEqual([]); expect(buildBrParagraphEdits(copy)).toEqual([]);
    expect(doc).toEqual(before);
    expect(duplicateBrDocument(document()).literalInsertions).toBeUndefined();
  });
  it("accepts up to 500 small fragments and rejects the next before changing saved data", () => {
    const doc = document();
    doc.literalInsertions = Array.from({ length: 500 }, (_, index) => ({ id: `fragment-${index}`, paragraphId: "p:3", text: "x" }));
    expect(() => validateBrDraftPayload(serializeBrWorkspace(state(doc)))).not.toThrow();
    const before = JSON.stringify(doc);
    const tooMany = { ...doc, literalInsertions: [...doc.literalInsertions, createBrLiteralInsertion("p:3", "extra")] };
    expect(() => serializeBrWorkspace(state(tooMany))).toThrow("500");
    expect(() => restoreBrWorkspace(state(tooMany))).toThrow("500");
    expect(JSON.stringify(doc)).toBe(before);
  });
  it("rejects missing targets, duplicate IDs and malformed entries rather than dropping them", () => {
    const doc = document(); const insertion = createBrLiteralInsertion("p:2", "Текст");
    const invalidValues = [null, {}, [{ ...insertion, paragraphId: "p:99999" }], [insertion, { ...insertion, paragraphId: "p:3" }], [{ ...insertion, id: "" }], [{ ...insertion, id: "constructor" }], [{ ...insertion, text: 4 }]];
    for (const literalInsertions of invalidValues) {
      const raw = { ...doc, literalInsertions };
      expect(() => restoreBrWorkspace(state(raw as BrDocument))).toThrow();
      expect(() => serializeBrWorkspace(state(raw as BrDocument))).toThrow();
    }
    expect(() => createBrLiteralInsertion("not a paragraph", "Текст")).toThrow();
  });
  it("uses the same UTF-8, XML and final paragraph budgets as other native edits", () => {
    for (const text of ["а".repeat(16_385), "\u0000", "\ufffe", "\uffff", "\ud800"]) {
      expect(() => createBrLiteralInsertion("p:3", text)).toThrow();
      const doc = document(); doc.literalInsertions = [{ id: "invalid-text", paragraphId: "p:3", text }];
      expect(() => restoreBrWorkspace(state(doc))).toThrow();
    }
    const merged = document(); merged.literalInsertions = [createBrLiteralInsertion("p:2", "x".repeat(32_768))];
    expect(() => serializeBrWorkspace(state(merged))).toThrow("32 КБ");
    const total = document(); total.template.paragraphs = Array.from({ length: 33 }, (_, index) => ({ id: `p:${index}`, text: "" }));
    total.literalInsertions = total.template.paragraphs.map((paragraph, index) => ({ id: `item-${index}`, paragraphId: paragraph.id, text: "x".repeat(32_768) }));
    expect(() => serializeBrWorkspace(state(total))).toThrow("1 МБ");
  });
});
