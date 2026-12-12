import { describe, expect, it } from "vitest";
import { DEFAULT_BATTALION_HEADING } from "./bcsSettings";
import { restoreDocumentRequisites } from "./documentRequisites";
import { readArchiveSettings, writeArchiveSettings, type EditorArchiveSettings } from "./editorArchiveSettings";

const local: EditorArchiveSettings = {
  unitName: "Канцелярія", battalionHeading: "Відділ", battalionHeadingConfigured: true,
  documentRequisites: { signerFullName: "Підписант А", signerPosition: "Перший рядок\nДругий рядок", militaryUnit: "A" },
};
const signer = { id: "1", fullName: "Підписант Б", position: "Посада", rank: "Ранг" };

describe("portable editor settings", () => {
  it("projects only settings from a rich workspace and produces stable JSON", () => {
    const workspace = { ...local, peopleBySlot: { a: "Private" }, positions: ["Private"], flightPlanByBlock: { a: "Private" },
      reportDate: "2026-12-12", documents: ["Private"], journalSheets: { note: "Private" }, unrelated: "Private" };
    const json = writeArchiveSettings(workspace, null);
    expect(json).not.toContain("Private");
    expect(JSON.parse(json)).toEqual({ version: 1, ...local });
    expect(readArchiveSettings(json, { unitName: "" }, false)).toEqual(local);
    expect(writeArchiveSettings(workspace, json)).toBe(json);
  });

  it("fills missing local leaves without overriding intentionally cleared settings or arrays", () => {
    const json = JSON.stringify({ unitName: "Архів", battalionHeading: "Верхній рядок",
      documentRequisites: { signerRank: "Ранг", signerFullName: "Інший", acknowledgementSigners: [signer] } });
    const current = { unitName: "", documentRequisites: { signerFullName: "", acknowledgementSigners: [] } };
    const result = readArchiveSettings(json, current, true);
    expect(result).toEqual({ unitName: "", battalionHeading: "Верхній рядок", battalionHeadingConfigured: true,
      documentRequisites: { signerFullName: "", signerRank: "Ранг", acknowledgementSigners: [] } });
    expect(JSON.parse(writeArchiveSettings(current, json))).toEqual({ version: 1, ...result });
  });

  it("retains unknown fields from a newer JSON file, including per-signer fields when reordering", () => {
    const old = { ...signer, id: "old" };
    const future = JSON.stringify({ version: 5, future: { value: true }, documentRequisites: {
      militaryUnit: "B", sub: 1, acknowledgementSigners: [{ ...signer, extra: 8 }, { ...old, extra: 9 }],
    } });
    const restored = readArchiveSettings(future, local, false);
    expect(restored.documentRequisites).toEqual({ ...local.documentRequisites, militaryUnit: "B", acknowledgementSigners: [signer, old] });
    expect(restoreDocumentRequisites(restored.documentRequisites)).toEqual(restored.documentRequisites);
    restored.documentRequisites!.acknowledgementSigners!.reverse();
    const rewritten = writeArchiveSettings(restored, future);
    expect(JSON.parse(rewritten)).toMatchObject({ version: 5, future: { value: true }, documentRequisites: {
      sub: 1, acknowledgementSigners: [{ ...old, extra: 9 }, { ...signer, extra: 8 }],
    } });
    expect(writeArchiveSettings(restored, rewritten)).toBe(rewritten);
  });

  it("accepts an older flat file, missing keys, legacy field names and a UTF-8 BOM", () => {
    const legacy = "\uFEFF" + JSON.stringify({ unit_short_name: "Назва", signer_full_name: "Архів", signerRank: "Тест",
      document_requisites: { acknowledgement_signers: [{ id: "b", full_name: "Б" }] } });
    const result = readArchiveSettings(legacy, local, false);
    expect(result).toEqual({ ...local, unitName: "Назва", documentRequisites: {
      ...local.documentRequisites, signerFullName: "Архів", signerRank: "Тест",
      acknowledgementSigners: [{ id: "b", fullName: "Б", position: "", rank: "" }],
    } });
    expect(JSON.parse(writeArchiveSettings(result, legacy))).toEqual({ version: 1, ...result });
  });

  it("rejects individual wrong field types and controls while keeping valid siblings", () => {
    const input = JSON.stringify({ unitName: ["X"], battalionHeading: "x\n", battalionHeadingConfigured: false,
      documentRequisites: { signerFullName: 4, signerPosition: "Посада\nДодаток", militaryUnit: "x".repeat(101),
        unitFullName: "x\u0001", acknowledgementSigners: [null, { id: 3 }, signer, signer] } });
    expect(readArchiveSettings(input, local, false)).toEqual({ ...local, documentRequisites: {
      ...local.documentRequisites, signerPosition: "Посада\nДодаток", acknowledgementSigners: [signer],
    } });
    expect(readArchiveSettings('{"documentRequisites":"old"}', local, false)).toEqual(local);
    expect(readArchiveSettings(null, local, false)).toEqual(local);
  });

  it("does not treat the old sample heading as explicitly configured", () => {
    const result = readArchiveSettings(JSON.stringify({ battalionHeading: DEFAULT_BATTALION_HEADING }), local, false);
    expect(result.battalionHeadingConfigured).toBe(false);
    expect(readArchiveSettings('{"battalionHeading":"Інший","battalionHeadingConfigured":false}', local, false).battalionHeadingConfigured).toBe(false);
  });

  it("allows no rewrite of broken JSON and never copies prototype or roster keys", () => {
    for (const corrupted of ["", "{bad", "null", "[]", "0", '"str"']) {
      expect(() => readArchiveSettings(corrupted, local, true)).toThrow("Налаштування.json");
      expect(() => writeArchiveSettings(local, corrupted)).toThrow("Налаштування.json");
    }
    const json = writeArchiveSettings(local, '{"__proto__":{"x":1},"peopleBySlot":{"Private":"x"},"documentRequisites":{"constructor":"x"}}');
    expect(json).not.toMatch(/Private|__proto__|constructor/u);
  });
});
