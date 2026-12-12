import { describe, expect, it } from "vitest";
import { brFileName, createBrDocument, duplicateBrDocument, refreshBrTitle, restoreBrWorkspace, serializeBrWorkspace } from "./brModel";
import { suggestedBrTitle } from "./brNaming";

const example = () => {
  const document = createBrDocument({ fileName: "Зразок.docx", bytes: [80, 75, 3, 4], paragraphs: [{ id: "p:0", text: "Форма" }] });
  document.fieldValues = { "{{Номер БР}}": "000-дск", "{{Дата документа}}": "04.12.2026", "{{Час документа}}": "14:00" };
  document.shortDescription = "короткий опис";
  return document;
};

describe("standard BR file titles", () => {
  it("matches the sample name without changing the document or adding a file extension", () => {
    const document = example(); const before = structuredClone(document);
    expect(suggestedBrTitle(document)).toBe("БР КР №000-дск від 04.12.2026 14.00 короткий опис");
    expect(document).toEqual(before);
  });
  it("uses one number sign and never adds a missing number or suffix", () => {
    const document = example();
    document.fieldValues = { "{{Номер БР}}": " № 001 ", "{{Час документа}}": "09.30", "{{Розділ 3}}": "Сторонній текст" };
    document.shortDescription = "";
    expect(suggestedBrTitle(document)).toBe("БР КР №001 09.30");
    document.fieldValues["{{Номер БР}}"] = "№";
    expect(suggestedBrTitle(document)).toBe("БР КР 09.30");
    document.fieldValues = {};
    expect(suggestedBrTitle(document)).toBe("БР КР");
  });
  it("removes Windows path delimiters and control characters while keeping user text", () => {
    const document = example();
    document.fieldValues = { "{{Номер БР}}": "  №№ 23/4 " };
    document.shortDescription = ' "Текст": \n<тест> | \\приклад?*\u0000 .docx';
    expect(suggestedBrTitle(document)).toBe("БР КР №23 4 Текст тест приклад");
  });
  it("truncates on a Unicode boundary with room for the extension", () => {
    const document = example();
    document.shortDescription = "長".repeat(99) + "Я";
    const name = suggestedBrTitle(document);
    expect(new TextEncoder().encode(name).byteLength).toBeLessThanOrEqual(240);
    expect(name).not.toMatch(/[\ud800-\udfff\uFFFD. ]$/u);
    document.fieldValues["{{Номер БР}}"] = "😀".repeat(70);
    expect(suggestedBrTitle(document)).not.toMatch(/[\ud800-\udfff\uFFFD. ]$/u);
  });
});


describe("BR title persistence and export", () => {
  it("keeps the auto title synchronized with explicit metadata through export and reopen", () => {
    const document = refreshBrTitle({ ...example(), autoTitle: true });
    expect(brFileName(document)).toBe("БР КР №000-дск від 04.12.2026 14.00 короткий опис.docx");
    const changed = refreshBrTitle({ ...document, fieldValues: { ...document.fieldValues, "{{Номер БР}}": "№17" } });
    const payload = serializeBrWorkspace({ version: 1, selectedId: changed.id, documents: [changed] });
    const reopened = restoreBrWorkspace(JSON.parse(payload)).documents[0];
    expect(reopened).toEqual(changed);
    expect(reopened.title).toBe("БР КР №17 від 04.12.2026 14.00 короткий опис");
    expect(duplicateBrDocument(reopened).shortDescription).toBeUndefined();
    expect(document.title).toContain("№000-дск");
  });
  it("preserves an explicit manual override during field edits", () => {
    const document = refreshBrTitle({ ...example(), autoTitle: false, title: "Моя назва" });
    expect(document.title).toBe("Моя назва");
    expect(brFileName(document)).toBe("Моя назва.docx");
  });
  it("rejects malformed naming metadata without altering old drafts", () => {
    const document = example();
    for (const fields of [{ autoTitle: "yes" }, { shortDescription: false }, { shortDescription: "ю".repeat(101) }]) {
      const raw = { version: 1, selectedId: document.id, documents: [{ ...document, ...fields }] };
      expect(() => restoreBrWorkspace(raw)).toThrow();
    }
  });
});
