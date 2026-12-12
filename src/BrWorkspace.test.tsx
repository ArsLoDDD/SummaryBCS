import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import BrWorkspace, { brLayoutForDisplay, brLayoutUpdates, readBrWorkspace } from "./BrWorkspace";
import { buildBrParagraphEdits, createBrDocument, createBrWorkspace, serializeBrWorkspace } from "./brModel";
import ManualDocumentPreview from "./ManualDocumentPreview";

describe("manual BR workspace", () => {
  it("creates an empty workspace only when no saved document exists", async () => {
    expect(await readBrWorkspace(async () => null)).toEqual(createBrWorkspace());
  });
  it("restores supplied document text and manual values without deriving anything from other workspaces", async () => {
    const document = createBrDocument({ fileName: "Зразок.docx", bytes: [80, 75, 3, 4], paragraphs: [{ id: "p:0", text: "{{Назва}}" }] });
    document.fieldValues["{{Назва}}"] = "Введено користувачем";
    const state = { ...createBrWorkspace(), selectedId: document.id, documents: [document] };
    expect(await readBrWorkspace(async () => JSON.stringify(state))).toEqual(state);
  });
  it("restores the full layout for verified old forms only and keeps each draft intact", async () => {
    const paragraphs = Array.from({ length: 29 }, (_, i) => ({ id: "p:" + i, text: "" }));
    paragraphs[5].text = "БР №{{Номер БР}}"; paragraphs[7].text = "1.";
    const input = { fileName: "Форма.docx", bytes: [80, 75, 3, 4, 1], paragraphs };
    const older = createBrDocument(input);
    older.fieldValues["{{Номер БР}}"] = "17";
    const manual = createBrDocument(input);
    manual.paragraphEdits = { "p:5": "Назва автора", "p:7": "", "p:16": "Примітка автора" };
    const custom = createBrDocument({ ...input, bytes: [80, 75, 3, 4, 2] });
    const saved = { ...createBrWorkspace(), documents: [older, manual, custom], selectedId: older.id };
    const before = serializeBrWorkspace(saved);
    const replacement = structuredClone(input);
    replacement.bytes[4] = 3;
    replacement.paragraphs[5].text = "БОЙОВЕ РОЗПОРЯДЖЕННЯ №{{Номер БР}}";
    replacement.paragraphs[7].text = "1. Назва";
    replacement.paragraphs[16].text = "Постійний текст";
    const resolve = vi.fn(async (bytes: number[]) => bytes[4] === 1 ? replacement : null);
    const updates = await brLayoutUpdates(saved, resolve);
    expect(resolve).toHaveBeenCalledTimes(2);
    const view = brLayoutForDisplay(older, updates);
    expect(buildBrParagraphEdits(view)).toContainEqual({ id: "p:5", text: "БОЙОВЕ РОЗПОРЯДЖЕННЯ №17" });
    expect(view.template.paragraphs[16].text).toBe("Постійний текст");
    expect(buildBrParagraphEdits(brLayoutForDisplay(manual, updates))).toEqual([
      { id: "p:5", text: "Назва автора" }, { id: "p:7", text: "" }, { id: "p:16", text: "Примітка автора" },
    ]);
    expect(brLayoutForDisplay(custom, updates)).toBe(custom);
    expect(serializeBrWorkspace(saved)).toBe(before);
  });
  it("does not replace corrupt or inaccessible drafts with empty documents", async () => {
    for (const payload of ["", "not JSON", "{}", '{"version":99,"documents":[]}']) await expect(readBrWorkspace(async () => payload)).rejects.toThrow();
    await expect(readBrWorkspace(async () => { throw new Error("Немає доступу"); })).rejects.toThrow("Немає доступу");
  });
  it("offers a clean new BR rather than requiring an uploaded template", () => {
    const markup = renderToStaticMarkup(createElement(BrWorkspace, { source: null, active: true }));
    expect(markup).toContain("Новий БР");
    expect(markup).toContain('aria-label="Завантажити власний шаблон Word"');
    expect(markup).toContain("Немає чернеток БР"); expect(markup).toContain("Експортувати Word");
    expect(markup).not.toContain('aria-label="Новий із поточного шаблону"');
    expect(markup).not.toContain("Додати задачу");
    expect(markup).not.toContain("Додай готовий шаблон Word");
    expect(markup).not.toContain("Згенерувати завдання"); expect(markup).not.toContain("Врахувати ПБД");
    expect(markup).not.toContain("Редагувати у Даних"); expect(markup).not.toContain("В розробці");
  });
  it("renders literal fallback text without treating user document text as HTML", () => {
    const markup = renderToStaticMarkup(createElement(ManualDocumentPreview, { template: [], edits: [], documentId: "test", active: false, native: false, plainText: '<script>alert("текст")</script> & звичайний текст' }));
    expect(markup).toContain("Текстовий перегляд"); expect(markup).toContain("&lt;script&gt;");
    expect(markup).not.toContain("<script>");
    expect(markup).toContain('aria-label="Масштаб Word"');
  });
});
