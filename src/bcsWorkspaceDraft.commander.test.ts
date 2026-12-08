import { describe, expect, it } from "vitest";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { projectSharedCrewDocument } from "./editorShared";
import { createBlock, emptyPerson } from "./structure";

function draft() {
  return {
    version: 1, unitName: "Тестова рота", reportDate: "2026-12-09", structureType: "company",
    authorizedStrength: 10,
    blocks: [
      { ...createBlock("companyManagement"), id: "management", slots: 1 },
      { ...createBlock("crew"), id: "crew-a", name: "ЕКІПАЖ А", slots: 3 },
      { ...createBlock("crew"), id: "crew-b", name: "ЕКІПАЖ Б", slots: 1 },
    ],
    peopleBySlot: {
      "management:0": { ...emptyPerson("management"), fullName: "УПРАВЛІННЯ Петро", rank: "капітан", location: "ПУ" },
      "crew-a:0": { ...emptyPerson("crew-a"), fullName: "ПЕРШИЙ Іван", rank: "старший сержант", location: "ПУ", position: "Командир екіпажу" },
      "crew-a:1": { ...emptyPerson("crew-a"), fullName: "ОБРАНИЙ Марко", rank: "солдат", location: "ШТАБ", note: "Зберегти примітку" },
      "crew-a:2": emptyPerson("crew-a"),
      "crew-b:0": { ...emptyPerson("crew-b"), fullName: "ІНШИЙ Степан", rank: "сержант", location: "ПУ" },
    },
    positions: [{ id: "position-a", name: "ТЕСТОВА ПОЗИЦІЯ", bro: "БРО", workSector: "СЕКТОР" }],
    positionByBlock: { "crew-a": "position-a" },
  };
}

describe("commander metadata in the canonical editor draft", () => {
  it("opens legacy drafts without assigning a commander from rank, position or first slot", () => {
    const raw = draft();
    expect(Object.hasOwn(raw, "commanderByBlock")).toBe(false);
    const restored = restoreWorkspaceDraft(raw)!;
    expect(restored).not.toBeNull();
    expect(restored.draft.commanderByBlock).toEqual({});
    const document = projectSharedCrewDocument({
      unitName: restored.draft.unitName, reportDate: restored.draft.reportDate,
      data: restored.data, commanderByBlock: restored.draft.commanderByBlock!,
    });
    expect(document.rows.every((row) => row.commander === "")).toBe(true);
    expect(document.rows[0].members).toContain("ПЕРШИЙ Іван");
    expect(document.rows[0].members).toContain("ОБРАНИЙ Марко");
  });

  it("retains explicit per-crew selection, every source record and links after save/reopen", () => {
    const raw = { ...draft(), commanderByBlock: { "crew-a": "crew-a:1", "crew-b": "crew-b:0" } };
    const before = JSON.stringify(raw);
    const restored = restoreWorkspaceDraft(raw)!;
    expect(restored).not.toBeNull();
    const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))!;
    expect(reopened).toEqual(restored);
    expect(reopened.draft.commanderByBlock).toEqual(raw.commanderByBlock);
    expect(reopened.data.peopleBySlot["crew-a:1"].note).toBe("Зберегти примітку");
    expect(reopened.data.positionByBlock["crew-a"]).toBe("position-a");
    const report = projectSharedCrewDocument({
      unitName: reopened.draft.unitName, reportDate: reopened.draft.reportDate,
      data: reopened.data, commanderByBlock: reopened.draft.commanderByBlock!,
    });
    expect(report.rows[0].commander).toBe("солдат ОБРАНИЙ Марко");
    expect(report.rows[1].commander).toBe("сержант ІНШИЙ Степан");
    expect(JSON.stringify(raw)).toBe(before);
  });

  it("accepts an explicit empty map as a deliberate unassigned state", () => {
    expect(restoreWorkspaceDraft({ ...draft(), commanderByBlock: {} })?.draft.commanderByBlock).toEqual({});
  });

  it.each([
    ["null", null], ["array", []], ["text", "crew-a:1"], ["number", 1],
    ["boolean", false], ["numeric selection", { "crew-a": 1 }],
    ["null selection", { "crew-a": null }], ["object selection", { "crew-a": {} }],
  ])("rejects malformed %s metadata instead of autosaving an unassigned replacement", (_label, commanderByBlock) => {
    expect(restoreWorkspaceDraft({ ...draft(), commanderByBlock })).toBeNull();
  });

  it.each([
    ["foreign crew member", { "crew-a": "crew-b:0" }],
    ["missing slot", { "crew-a": "crew-a:99" }],
    ["missing block", { removed: "removed:0" }],
    ["non-crew block", { management: "management:0" }],
    ["empty slot", { "crew-a": "crew-a:2" }],
    ["empty selection", { "crew-a": "" }],
    ["whitespace selection", { "crew-a": " " }],
  ])("rejects a %s selection", (_label, commanderByBlock) => {
    expect(restoreWorkspaceDraft({ ...draft(), commanderByBlock })).toBeNull();
  });

  it.each(["", " \t\n", "\u0085", "\uFEFF", "\u0085\uFEFF "])("rejects a selected person whose name is blank (%j)", (fullName) => {
    const raw = draft();
    raw.peopleBySlot["crew-a:1"].fullName = fullName;
    expect(restoreWorkspaceDraft({ ...raw, commanderByBlock: { "crew-a": "crew-a:1" } })).toBeNull();
  });

  it("keeps a deliberately selected slot when two people share the same name", () => {
    const raw = draft();
    raw.peopleBySlot["crew-a:0"].fullName = raw.peopleBySlot["crew-a:1"].fullName;
    const restored = restoreWorkspaceDraft({ ...raw, commanderByBlock: { "crew-a": "crew-a:1" } })!;
    const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))!;
    expect(reopened.draft.commanderByBlock).toEqual({ "crew-a": "crew-a:1" });
    const report = projectSharedCrewDocument({
      unitName: reopened.draft.unitName, reportDate: reopened.draft.reportDate,
      data: reopened.data, commanderByBlock: reopened.draft.commanderByBlock!,
    });
    expect(report.rows[0].commander).toBe("солдат ОБРАНИЙ Марко");
  });
});
