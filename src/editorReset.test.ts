import { describe, expect, it, vi } from "vitest";
import { createEditorResetBundle, parseEditorDataImport, runEditorDataBarrier } from "./editorDataTransfer";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { DOCUMENT_REQUISITE_FIELDS } from "./documentRequisites";
import { readArchiveSettings, writeArchiveSettings } from "./editorArchiveSettings";
import { BATTALION_UNITS, battalionOverview } from "./battalion";

describe("fresh editor after reset", () => {
  it("keeps an explicit, empty battalion draft and discards all other active workspaces", () => {
    const result = createEditorResetBundle("battalion", new Date("2026-12-13T22:01:00.000Z"));
    const { editor, ...others } = parseEditorDataImport(JSON.stringify(result)).workspaces;
    expect(others).toEqual({ "br-editor": null, "pbd-editor": null, "payments-editor": null, "crew-register-editor": null });
    expect(editor).toMatchObject({
      version: 1, structureType: "battalion", reportDate: "2026-12-14", followToday: true, authorizedStrength: 0,
      peopleBySlot: {}, positions: [], positionByBlock: {}, flightPlanByBlock: {}, commanderByBlock: {},
      paymentDataDate: null, unitName: "", battalionHeading: "", battalionHeadingConfigured: false,
    });
    expect(editor.paymentAccounting).toBeUndefined();
    const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify(editor)))!;
    expect(reopened.data.blocks.map((item) => item.battalionUnit)).toEqual(BATTALION_UNITS.map((item) => item.id));
    expect(reopened.data.blocks.every((block) => !block.battalionDisabled && !block.battalionStrength)).toBe(true);
    expect(battalionOverview(reopened.data)).toMatchObject({ includedCount: 0, personnel: 0 });
  });

  it("does not bring back settings from the pre-reset JSON, including on an immediate restart", () => {
    const previous = JSON.stringify({
      version: 3, unitName: "Попередній підрозділ", battalionHeading: "Попередній заголовок",
      battalionHeadingConfigured: true, futureSetting: 8,
      documentRequisites: {
        ...Object.fromEntries(DOCUMENT_REQUISITE_FIELDS.map(({ key }) => [key, "Попереднє значення"])),
        acknowledgementSigners: [{ id: "old", position: "Посада", rank: "Звання", fullName: "Прізвище Ім’я" }],
      },
    });
    const draft = createEditorResetBundle("battalion").workspaces.editor;
    const settings = readArchiveSettings(previous, draft, true);
    const written = writeArchiveSettings(settings, previous);
    expect(readArchiveSettings(written, draft, true)).toEqual(settings);
    expect(JSON.parse(written).futureSetting).toBe(8);
    expect(settings.unitName).toBe("");
    expect(settings.battalionHeading).toBe("");
    expect(settings.battalionHeadingConfigured).toBe(false);
    expect(settings.documentRequisites?.acknowledgementSigners).toEqual([]);
    for (const { key } of DOCUMENT_REQUISITE_FIELDS) expect(settings.documentRequisites?.[key]).toBe("");
    expect(written).not.toContain("Попередн");
  });

  it.each([["company", "companyManagement"], ["platoon", "platoonManagement"]] as const)(
    "initializes %s with only its mandatory empty block", (type, kind) => {
      const { editor } = createEditorResetBundle(type).workspaces;
      expect(editor.blocks).toHaveLength(1);
      expect(editor.blocks[0]).toMatchObject({ kind, slots: 1 });
      expect(editor.authorizedStrength).toBe(1);
      expect(editor.peopleBySlot).toEqual({});
    },
  );

  it("refuses unlisted structures before saving", () => {
    expect(() => createEditorResetBundle("custom")).toThrow(/структури/);
  });

  it("does not replace data if a save fails, and switches to the clean roster only on success", async () => {
    const publish = vi.fn(async () => "done");
    const after = vi.fn();
    await expect(runEditorDataBarrier("reset", async () => { throw new Error("flush"); }, after, publish))
      .rejects.toThrow("flush");
    expect(publish).not.toHaveBeenCalled();
    expect(after).not.toHaveBeenCalled();
    await expect(runEditorDataBarrier("reset", async () => undefined, after, async () => { throw new Error("backup"); }))
      .rejects.toThrow("backup");
    expect(after).toHaveBeenLastCalledWith("reset", false);
    await expect(runEditorDataBarrier("reset", async () => undefined, after, publish)).resolves.toBe("done");
    expect(after).toHaveBeenLastCalledWith("reset", true);
    expect(publish).toHaveBeenCalledOnce();
  });
});
