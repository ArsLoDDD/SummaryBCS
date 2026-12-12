import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import BrWorkspace, { readBrWorkspace } from "./BrWorkspace";
import { createBrDocument, createBrWorkspace } from "./brModel";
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
