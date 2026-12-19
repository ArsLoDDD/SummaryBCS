import { describe, expect, it } from "vitest";
import { canMoveBattalionPerson, moveBattalionPerson } from "./battalionOrder";
import { editorPersonnelRows, moveEditorPerson, normalizeEditorData, updateEditorPerson } from "./bcsEditorData";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { createBattalionChild, emptyPerson, LOCATIONS, orderedPersonSlots, peopleForExport, personKey } from "./structure";

const team = { ...createBattalionChild("staff", "crew"), id: "staff:a", slots: 5 };
const extra = { ...createBattalionChild("staff"), id: "staff:b", slots: 2 };
const card = (id: number, positionIndex?: string, blockId = team.id) => ({
  ...emptyPerson(blockId), fullName: "ОСОБА " + id, phone: String(id), rank: "солдат",
  location: LOCATIONS[0], position: "Посада", ...(positionIndex === undefined ? {} : { positionIndex }),
});
const fixture = () => normalizeEditorData([team, extra], {
  "staff:a:0": card(0, " 02 "), "staff:a:1": card(1, "10"), "staff:a:2": card(2, "2"),
  "staff:a:3": card(3), "staff:b:0": card(4, "8", extra.id),
});

describe("position index in personnel cards", () => {
  it("sorts within each block, keeping slot keys and omitting the index from Excel input", () => {
    const data = fixture();
    expect(orderedPersonSlots(team, data.peopleBySlot)).toEqual([0, 2, 1, 3, 4]);
    expect(editorPersonnelRows(data).map(row => row.key)).toEqual([
      "staff:a:0", "staff:a:2", "staff:a:1", "staff:a:3", "staff:a:4", "staff:b:0", "staff:b:1",
    ]);
    const exported = peopleForExport(data.blocks, data.peopleBySlot);
    expect(exported.map(person => person.fullName)).toEqual(["ОСОБА 0", "ОСОБА 2", "ОСОБА 1", "ОСОБА 3", "", "ОСОБА 4", ""]);
    expect(exported.some(person => "positionIndex" in person)).toBe(false);
    expect(data.peopleBySlot["staff:a:0"].positionIndex).toBe("02");
  });

  it("preserves legacy cards, indexed cards and commander keys after saving and reopening", () => {
    const data = fixture();
    const commanderByBlock = { "staff:a": "staff:a:2" };
    const saved = JSON.stringify({
      ...data, commanderByBlock, version: 1, unitName: "Тест", structureType: "battalion",
      authorizedStrength: 0, reportDate: "2026-12-14",
    });
    const first = restoreWorkspaceDraft(JSON.parse(saved))!;
    const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify(first.draft)))!;
    expect(reopened.draft.commanderByBlock).toEqual(commanderByBlock);
    expect(reopened.data.peopleBySlot).toEqual(data.peopleBySlot);
    const cleared = updateEditorPerson(reopened.data, team.id, 0, { positionIndex: "  " });
    expect(cleared.peopleBySlot["staff:a:0"]).not.toHaveProperty("positionIndex");
    expect(orderedPersonSlots(team, cleared.peopleBySlot)).toEqual([2, 1, 0, 3, 4]);
  });

  it("keeps the index on transfer and inserts the person once in the destination order", () => {
    const moved = moveEditorPerson(fixture(), team.id, 2, extra.id);
    expect(moved.peopleBySlot["staff:b:1"]).toMatchObject({ positionIndex: "2", blockId: extra.id, phone: "2" });
    expect(editorPersonnelRows(moved).filter(row => row.person.fullName).map(row => row.person.phone))
      .toEqual(["0", "1", "3", "2", "4"]);
  });

  it("moves equal visible neighbours across nonadjacent slots but blocks arrows across distinct indices", () => {
    const data = fixture();
    const order = orderedPersonSlots(team, data.peopleBySlot);
    expect(canMoveBattalionPerson(data, team.id, 0, 1, order)).toBe(true);
    expect(canMoveBattalionPerson(data, team.id, 2, 1, order)).toBe(false);
    expect(moveBattalionPerson(data, team.id, 2, 1)).toBe(data);
    const moved = moveBattalionPerson(data, team.id, 0, 1);
    expect(moved.peopleBySlot["staff:a:0"]).toEqual(data.peopleBySlot["staff:a:2"]);
    expect(moved.peopleBySlot["staff:a:2"]).toEqual(data.peopleBySlot["staff:a:0"]);
    expect(moveBattalionPerson(moved, team.id, 2, -1)).toEqual(data);
  });

  it("preserves all 2,000 keys and stable numeric order with repeated alphanumeric indices", () => {
    const block = { ...team, slots: 2_000 };
    const slots = Array.from({ length: block.slots }, (_, index) => index);
    const people = Object.fromEntries(slots.map(i => [personKey(block.id, i), card(i, "В-" + (i % 19))]));
    const data = normalizeEditorData([block], people);
    const expected = slots.sort((a, b) => a % 19 - b % 19);
    const rows = editorPersonnelRows(data);
    expect(rows.map(row => row.key)).toEqual(expected.map(i => personKey(block.id, i)));
    expect(rows.map(row => row.person.phone)).toEqual(expected.map(String));
    expect(peopleForExport(data.blocks, data.peopleBySlot).map(person => person.phone)).toEqual(expected.map(String));
  });
});
