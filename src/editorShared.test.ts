import { describe, expect, it } from "vitest";
import { projectSharedCrewDocument, reconcileCrewCommanders, type SharedEditorBridge } from "./editorShared";
import {
  moveEditorPerson, normalizeEditorData, removeEditorBlock, removeEditorPerson, updateEditorPerson,
  type BcsEditorData,
} from "./bcsEditorData";
import { createBlock, emptyPerson, personKey, type PersonInput } from "./structure";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";

function person(blockId: string, fullName: string, rank = "солдат"): PersonInput {
  return { ...emptyPerson(blockId), fullName, rank, location: "ПУ" };
}

function source(): SharedEditorBridge {
  const first = { ...createBlock("crew"), id: "crew-a", name: "ЕКІПАЖ А", slots: 3, crewActual: 99,
    uavName: "Обліковий БпАК А", uavType: "ФПВ", status: "IGNORE-STATUS", positionName: "IGNORE-POSITION", bro: "IGNORE-BRO", workSector: "IGNORE-SECTOR" };
  const second = { ...createBlock("crew"), id: "crew-b", name: "ЕКІПАЖ Б", slots: 1, uavName: "Обліковий БпАК Б" };
  const department = { ...createBlock("department"), id: "department", name: "Не екіпаж", slots: 1 };
  const firstPerson = { ...person("crew-a", "ПЕРШИЙ Іван"), position: "Командир екіпажу", duties: "IGNORE-DUTIES", note: "IGNORE-NOTE", location: "IGNORE-LOCATION" };
  return {
    unitName: "Тестова рота", reportDate: "2026-12-09", ready: true, blocked: false, busy: false,
    setUnitName: () => undefined, setReportDate: () => undefined,
    commanderByBlock: {},
    data: normalizeEditorData([first, second, department], {
      "crew-a:0": firstPerson,
      "crew-a:1": person("crew-a", "ОБРАНИЙ Марко", "сержант"),
      "crew-a:2": emptyPerson("crew-a"),
      "crew-b:0": person("crew-b", "ІНШИЙ Петро"),
      "department:0": person("department", "ПОЗАЕКІПАЖЕМ Тарас"),
    }),
  };
}

function withData(sourceValue: SharedEditorBridge, data: BcsEditorData): SharedEditorBridge {
  return { ...sourceValue, data };
}

describe("shared administrative crew report projection", () => {
  it("projects only crew blocks and the six administrative columns without mutating the source", () => {
    const value = source();
    const before = JSON.stringify(value.data);
    const document = projectSharedCrewDocument(value);
    expect(document).toMatchObject({ version: 1, reportDate: "2026-12-09", unitName: "Тестова рота" });
    expect(document.rows).toHaveLength(2);
    expect(document.rows.map((row) => row.crew)).toEqual(["ЕКІПАЖ А", "ЕКІПАЖ Б"]);
    for (const row of document.rows) {
      expect(Object.keys(row).sort()).toEqual(["id", "unit", "aircraft", "crew", "commander", "members"].sort());
      expect(row.unit).toBe("Тестова рота");
    }
    expect(document.rows[0].aircraft).toContain("Обліковий БпАК А");
    expect(document.rows[0].members).toContain("ПЕРШИЙ Іван");
    expect(document.rows[0].members).toContain("ОБРАНИЙ Марко");
    expect(document.rows[0].members).not.toContain("ІНШИЙ Петро");
    expect(document.rows[0].commander).toBe("");
    expect(JSON.stringify(document)).not.toContain("IGNORE-");
    expect(JSON.stringify(document)).not.toContain("ПОЗАЕКІПАЖЕМ");
    expect(JSON.stringify(document)).not.toContain("99");
    expect(JSON.stringify(value.data)).toBe(before);
  });

  it("selects a commander only through an explicit link and reflects current name and rank", () => {
    const value = source();
    value.commanderByBlock = { "crew-a": personKey("crew-a", 1) };
    const initial = projectSharedCrewDocument(value);
    expect(initial.rows[0].commander).toContain("ОБРАНИЙ Марко");
    expect(initial.rows[0].commander).not.toContain("ПЕРШИЙ Іван");
    const changed = updateEditorPerson(value.data, "crew-a", 1, { fullName: "ОБРАНИЙ Михайло", rank: "старший сержант" });
    const next = projectSharedCrewDocument(withData(value, changed));
    expect(next.rows[0].commander).toContain("ОБРАНИЙ Михайло");
    expect(next.rows[0].commander).toContain("старший сержант");
    expect(next.rows[0].members).toContain("ОБРАНИЙ Михайло");
    expect(next.rows[0].members).toContain("старший сержант");
    expect(next.rows[0].members).not.toContain("ОБРАНИЙ Марко");
    expect(next.rows[0].id).toBe(initial.rows[0].id);
    expect(next.reportDate).toBe(initial.reportDate);
  });

  it("preserves separate blocks with repeated crew names and updates metadata from the live source", () => {
    const value = source();
    value.data = { ...value.data, blocks: value.data.blocks.map((block) => block.id === "crew-b" ? { ...block, name: "ЕКІПАЖ А" } : block) };
    const document = projectSharedCrewDocument(value);
    expect(document.rows).toHaveLength(2);
    expect(document.rows[0].id).not.toBe(document.rows[1].id);
    const changed = projectSharedCrewDocument({ ...value, unitName: "Змінена рота", reportDate: "2026-12-10" });
    expect(changed.unitName).toBe("Змінена рота");
    expect(changed.reportDate).toBe("2026-12-10");
    expect(changed.rows.every((row) => row.unit === "Змінена рота")).toBe(true);
    expect(changed.rows.map((row) => row.id)).toEqual(document.rows.map((row) => row.id));
  });
});

describe("commander metadata draft compatibility", () => {
  function draft() {
    const value = source();
    return { version: 1, unitName: value.unitName, reportDate: value.reportDate, structureType: "company",
      authorizedStrength: 10, ...value.data, commanderByBlock: { "crew-a": "crew-a:1" } };
  }

  it("retains an explicit selection over save/reopen while old drafts migrate without an automatic commander", () => {
    const original = draft();
    const restored = restoreWorkspaceDraft(original);
    expect(restored?.draft.commanderByBlock).toEqual(original.commanderByBlock);
    const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored!.draft)));
    expect(reopened).toEqual(restored);
    const legacy = { ...original, commanderByBlock: undefined };
    expect(restoreWorkspaceDraft(legacy)?.draft.commanderByBlock).toEqual({});
  });

  it("rejects malformed or dangling optional selections without mutating the original payload", () => {
    for (const commanderByBlock of [null, [], "crew-a:1", { "crew-a": 1 }, { "crew-a": "crew-a:99" },
      { "crew-a": "crew-a:2" }, { "crew-a": "crew-b:0" }, { department: "department:0" }, { missing: "crew-a:1" }]) {
      const original = { ...draft(), commanderByBlock };
      const snapshot = JSON.stringify(original);
      expect(restoreWorkspaceDraft(original)).toBeNull();
      expect(JSON.stringify(original)).toBe(snapshot);
    }
  });
});

describe("commander links through roster edits", () => {
  function populatedData(): BcsEditorData {
    const value = source();
    return updateEditorPerson(value.data, "crew-a", 2, person("crew-a", "ТРЕТІЙ Тарас"));
  }

  const selected = { "crew-a": personKey("crew-a", 1) };

  it("remaps the selected commander after removing an earlier occupied or empty slot", () => {
    const before = populatedData();
    const after = removeEditorPerson(before, "crew-a", 0);
    const links = reconcileCrewCommanders(before, after, selected);
    expect(links).toEqual({ "crew-a": personKey("crew-a", 0) });
    const document = projectSharedCrewDocument({ ...source(), data: after, commanderByBlock: links });
    expect(document.rows[0].commander).toContain("ОБРАНИЙ Марко");
    expect(document.rows[0].commander).not.toContain("ТРЕТІЙ Тарас");
    const withEmptyFirst = { ...before, peopleBySlot: { ...before.peopleBySlot, "crew-a:0": emptyPerson("crew-a") } };
    expect(reconcileCrewCommanders(withEmptyFirst, removeEditorPerson(withEmptyFirst, "crew-a", 0), selected))
      .toEqual({ "crew-a": personKey("crew-a", 0) });
  });

  it("remaps after moving an earlier member and clears a commander moved outside the crew", () => {
    const before = populatedData();
    const movedEarlier = moveEditorPerson(before, "crew-a", 0, "crew-b");
    expect(reconcileCrewCommanders(before, movedEarlier, selected)).toEqual({ "crew-a": personKey("crew-a", 0) });
    const movedCommander = moveEditorPerson(before, "crew-a", 1, "crew-b");
    expect(reconcileCrewCommanders(before, movedCommander, selected)).toEqual({});
    expect(movedCommander.peopleBySlot["crew-b:1"].fullName).toBe("ОБРАНИЙ Марко");
  });

  it("clears a removed commander or deleted/converted crew instead of assigning a replacement", () => {
    const before = populatedData();
    const removedCommander = removeEditorPerson(before, "crew-a", 1);
    expect(removedCommander.peopleBySlot["crew-a:1"].fullName).toBe("ТРЕТІЙ Тарас");
    expect(reconcileCrewCommanders(before, removedCommander, selected)).toEqual({});
    expect(reconcileCrewCommanders(before, removeEditorBlock(before, "crew-a"), selected)).toEqual({});
    const converted = { ...before, blocks: before.blocks.map((block) => block.id === "crew-a" ? { ...block, kind: "department" as const } : block) };
    expect(reconcileCrewCommanders(before, converted, selected)).toEqual({});
  });

  it("clears ambiguous duplicate identities during a slot shift without guessing by rank", () => {
    let before = populatedData();
    before = updateEditorPerson(before, "crew-a", 2, { fullName: "ОБРАНИЙ Марко", rank: "солдат" });
    const after = removeEditorPerson(before, "crew-a", 0);
    expect(reconcileCrewCommanders(before, after, selected)).toEqual({});
    // Equal names in a different crew must also not turn an uncertain shift
    // into a false unique-person match.
    before = populatedData();
    before = updateEditorPerson(before, "crew-b", 0, { fullName: "ОБРАНИЙ Марко" });
    expect(reconcileCrewCommanders(before, removeEditorPerson(before, "crew-a", 0), selected)).toEqual({});
  });

  it("retains an explicit same-slot name/rank edit, while dropping empty or invalid references", () => {
    const before = populatedData();
    const after = updateEditorPerson(before, "crew-a", 1, { fullName: "ОБРАНИЙ Михайло", rank: "старший сержант" });
    expect(reconcileCrewCommanders(before, after, selected)).toEqual(selected);
    expect(reconcileCrewCommanders(before, before, { "crew-a": "crew-b:0" })).toEqual({});
    expect(reconcileCrewCommanders(before, before, { "crew-a": "crew-a:99" })).toEqual({});
    const emptied = updateEditorPerson(before, "crew-a", 1, { fullName: " \u0085\ufeff " });
    expect(reconcileCrewCommanders(before, emptied, selected)).toEqual({});
    expect(reconcileCrewCommanders(before, before, selected)).toEqual(selected);
  });
});
