import { describe, expect, it } from "vitest";
import { acknowledgementProfiles, appendAcknowledgements } from "./BrAcknowledgementPicker";
import { BR_ACKNOWLEDGEMENTS_LIMIT } from "./brFormModel";
import { createBlock, emptyPerson, personKey } from "./structure";
import type { BcsEditorData } from "./bcsEditorData";

function source(): BcsEditorData {
  const a = { ...createBlock("crew"), slots: 3 };
  const b = { ...createBlock("department"), slots: 2 };
  const person = { ...emptyPerson(a.id), rank: "  Звання ", position: " Фахівець ", fullName: " Олена\nПРИКЛАД ",
    phone: "private", callsign: "private", note: "private" };
  return { blocks: [a, b], positions: [], positionByBlock: {}, peopleBySlot: {
    [personKey(a.id, 0)]: person,
    [personKey(a.id, 1)]: { ...person, fullName: "Олена приклад" },
    [personKey(a.id, 2)]: { ...person, fullName: "Іван ЗРАЗОК" },
    [personKey(b.id, 0)]: { ...emptyPerson(b.id), fullName: "Марія ТЕСТ" },
  } };
}

describe("acknowledgements from the directory", () => {
  it("filters by crew and projects only the three visible fields", () => {
    const data = source();
    expect(acknowledgementProfiles(data)).toHaveLength(3);
    expect(acknowledgementProfiles(data, data.blocks[1].id)).toEqual([]);
    const items = acknowledgementProfiles(data, data.blocks[0].id);
    expect(items).toHaveLength(2);
    expect(items).toContainEqual({ fullName: "Олена ПРИКЛАД", rank: "Звання", position: "Фахівець" });
  });
  it("adds selected people once, keeping IDs and the original snapshot", () => {
    const profiles = acknowledgementProfiles(source());
    const first = appendAcknowledgements([], [profiles[0]]);
    const added = appendAcknowledgements(first, [profiles[0], profiles[1], profiles[1]]);
    expect(first).toHaveLength(1);
    expect(added).toHaveLength(2);
    expect(added[0]).toEqual(first[0]);
    profiles[1].fullName = "Зміна";
    expect(added[1].fullName).not.toBe("Зміна");
  });
  it("rejects over-capacity and invalid profiles atomically", () => {
    const existing = appendAcknowledgements([], acknowledgementProfiles(source()));
    const before = structuredClone(existing);
    const many = Array.from({ length: BR_ACKNOWLEDGEMENTS_LIMIT }, (_, i) => ({ rank: "", position: "", fullName: "Особа " + i }));
    expect(() => appendAcknowledgements(existing, many)).toThrow();
    expect(() => appendAcknowledgements(existing, [{ ...many[0], rank: "А".repeat(101) }])).toThrow();
    expect(existing).toEqual(before);
  });
});
