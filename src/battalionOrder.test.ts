import { describe, expect, it } from "vitest";
import { battalionOverview } from "./battalion";
import {
  canMoveBattalionBlock, canMoveBattalionPerson, moveBattalionBlock, moveBattalionPerson,
} from "./battalionOrder";
import { normalizeEditorData, updateEditorBlock, updateEditorPerson, type BcsEditorData } from "./bcsEditorData";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { reconcileCrewCommanders } from "./editorShared";
import { rosterConflict } from "./rosterIdentity";
import {
  createBattalionChild, createBlock, emptyPerson, LOCATIONS, peopleForExport, personKey,
  reconcileBlocksForStructure, sortBlocksByBcsOrder,
} from "./structure";

function fixture() {
  const management = { ...createBattalionChild("management"), id: "general" };
  const first = { ...createBattalionChild("staff"), id: "staff:a", slots: 2 };
  const second = { ...createBattalionChild("staff", "department"), id: "empty" };
  const last = { ...createBattalionChild("staff", "crew"), id: "staff:c", slots: 4 };
  const medical = { ...createBattalionChild("medical"), id: "med" };
  const card = (id: string, fullName: string) => ({
    ...emptyPerson(id), fullName, rank: "солдат", location: LOCATIONS[0], position: "Посада",
  });
  return normalizeEditorData([medical, first, management, second, last], {
    "staff:a:0": card(first.id, "ПЕРША Особа"),
    "staff:c:0": {
      ...card(last.id, "ДРУГА Особа"), callsign: "А", phone: "000", note: "Примітка", attachedFrom: "Відділ",
      attendancePeriods: [{ id: "period-a", startDate: "2026-12-10", location: LOCATIONS[0] }],
    },
    "staff:c:1": card(last.id, "ТРЕТЯ Особа"),
    "med:0": card(medical.id, "ЧЕТВЕРТА Особа"),
  }, [{ id: "place", name: "ПРИКЛАД", bro: "", workSector: "" }], { "staff:c": "place" });
}

function reopen(data: BcsEditorData, commanderByBlock: Record<string, string> = {}) {
  const restored = restoreWorkspaceDraft(JSON.parse(JSON.stringify({
    ...data, commanderByBlock, version: 1, unitName: "Тест", structureType: "battalion",
    authorizedStrength: 0, reportDate: "2026-12-14",
  })));
  expect(restored).not.toBeNull();
  return restored!;
}
const ids = (data: BcsEditorData, parent = "staff") => data.blocks.filter((block) => block.battalionUnit === parent).map(({ id }) => id);

describe("manual order in battalion rosters", () => {
  it("keeps standard parent order, preserves child order across kinds and appends newly added children", () => {
    const initial = fixture();
    expect(initial.blocks.map(({ id }) => id)).toEqual(["general", "staff:a", "empty", "staff:c", "med"]);
    expect(canMoveBattalionBlock(initial, "staff:c", -1)).toBe(true);
    const moved = moveBattalionBlock(moveBattalionBlock(initial, "staff:c", -1), "staff:c", -1);
    expect(ids(moved)).toEqual(["staff:c", "staff:a", "empty"]);
    expect(ids(initial)).toEqual(["staff:a", "empty", "staff:c"]);
    expect(moved.positionByBlock).toBe(initial.positionByBlock);
    expect(moved.peopleBySlot).toBe(initial.peopleBySlot);
    const next = updateEditorBlock(moved, "staff:a", { name: "Нова назва", kind: "temporary" });
    const added = { ...createBattalionChild("staff", "companyManagement"), id: "added" };
    const blocks = reconcileBlocksForStructure("battalion", [...next.blocks, added]);
    const appended = normalizeEditorData(blocks, next.peopleBySlot, next.positions, next.positionByBlock);
    expect(ids(appended)).toEqual(["staff:c", "staff:a", "empty", "added"]);
    const again = reopen(appended).data;
    expect(ids(again)).toEqual(ids(appended));
    expect(again.blocks.find(({ id }) => id === "staff:a")?.name).toBe("Нова назва");
    expect(again.positionByBlock).toEqual(initial.positionByBlock);
    expect(again.peopleBySlot).toEqual(initial.peopleBySlot);
    expect(ids(moveBattalionBlock(again, "staff:c", 1))).toEqual(["staff:a", "staff:c", "empty", "added"]);
  });

  it("moves visible neighbours only, leaving excluded and empty blocks in place", () => {
    const data = fixture();
    const { blocks } = battalionOverview(data);
    expect(blocks.map((block) => block.id)).toEqual(["staff:a", "staff:c", "med"]);
    const moved = moveBattalionBlock(data, "staff:a", 1, blocks);
    expect(ids(moved)).toEqual(["staff:c", "empty", "staff:a"]);
    const exported = battalionOverview(moved).blocks;
    const names = peopleForExport(exported, moved.peopleBySlot).map((p) => p.fullName).filter(Boolean);
    expect(names).toEqual(["ДРУГА Особа", "ТРЕТЯ Особа", "ПЕРША Особа", "ЧЕТВЕРТА Особа"]);
    expect(canMoveBattalionBlock(moved, "empty", 1, exported)).toBe(false);
    expect(canMoveBattalionBlock(moved, "staff:a", 1, exported)).toBe(false);
    expect(moveBattalionBlock(moved, "staff:a", 1, blocks)).toBe(moved);
  });

  it("disallows crossing parents and keeps ordinary company sorting unaffected", () => {
    const data = fixture();
    expect(moveBattalionBlock(data, "staff:a", -1)).toBe(data);
    expect(moveBattalionBlock(data, "staff:c", 1)).toBe(data);
    expect(moveBattalionBlock(data, "missing", 1)).toBe(data);
    const flat = normalizeEditorData([createBlock("temporary"), createBlock("department")], {});
    expect(sortBlocksByBcsOrder(flat.blocks).map(({ kind }) => kind)).toEqual(["department", "temporary"]);
    expect(moveBattalionBlock(flat, flat.blocks[0].id, 1)).toBe(flat);
    expect(moveBattalionPerson(flat, flat.blocks[0].id, 0, 1)).toBe(flat);
  });

  it("appends a transferred child to the destination without sorting either group by kind", () => {
    const data = moveBattalionBlock(fixture(), "empty", -1);
    const moved = updateEditorBlock(data, "staff:c", { battalionUnit: "medical" });
    expect(ids(moved)).toEqual(["empty", "staff:a"]);
    expect(ids(moved, "medical")).toEqual(["med", "staff:c"]);
    expect(moved.peopleBySlot).toEqual(data.peopleBySlot);
    expect(ids(reopen(moved).data, "medical")).toEqual(["med", "staff:c"]);
  });

  it("swaps the entire card in one step and tracks the same selected person after a reload", () => {
    const data = fixture();
    const blockId = "staff:c";
    const first = personKey(blockId, 0);
    const second = personKey(blockId, 1);
    const selected = { [blockId]: first };
    const swapped = moveBattalionPerson(data, blockId, 0, 1);
    expect(swapped.peopleBySlot[first]).toBe(data.peopleBySlot[second]);
    expect(swapped.peopleBySlot[second]).toBe(data.peopleBySlot[first]);
    expect(swapped.blocks).toBe(data.blocks);
    expect(rosterConflict(swapped)).toBe("");
    expect(() => updateEditorPerson(swapped, blockId, 2, { fullName: "друга особа" })).toThrow(/уже є/);
    const links = reconcileCrewCommanders(data, swapped, selected);
    expect(links).toEqual({ [blockId]: second });
    const restored = reopen(swapped, links);
    expect(restored.data.peopleBySlot[second]).toEqual(data.peopleBySlot[first]);
    expect(restored.draft.commanderByBlock).toEqual(links);
    expect(moveBattalionPerson(swapped, blockId, 1, -1)).toEqual(data);
  });

  it("moves into a vacancy without adding slots or copying the card, and protects row boundaries", () => {
    const data = fixture();
    const id = "staff:c";
    expect(canMoveBattalionPerson(data, id, 1, 1)).toBe(true);
    expect(canMoveBattalionPerson(data, id, 2, -1)).toBe(false);
    const moved = moveBattalionPerson(data, id, 1, 1);
    expect(moved.peopleBySlot["staff:c:2"]).toBe(data.peopleBySlot["staff:c:1"]);
    expect(Object.hasOwn(moved.peopleBySlot, "staff:c:1")).toBe(false);
    expect(moved.blocks).toBe(data.blocks);
    expect(Object.keys(moved.peopleBySlot)).toHaveLength(Object.keys(data.peopleBySlot).length);
    expect(rosterConflict(moved)).toBe("");
    expect(reconcileCrewCommanders(data, moved, { [id]: "staff:c:1" })).toEqual({ [id]: "staff:c:2" });
    expect(moveBattalionPerson(moved, id, 0, -1)).toBe(moved);
    expect(moveBattalionPerson(moved, id, 1, 1)).toBe(moved);
    expect(moveBattalionPerson(moved, id, 0.5, 1)).toBe(moved);
    const bottom = moveBattalionPerson(moved, id, 2, 1);
    expect(moveBattalionPerson(bottom, id, 3, 1)).toBe(bottom);
  });
});
