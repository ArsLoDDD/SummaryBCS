import { describe, expect, it } from "vitest";
import { moveEditorPerson, normalizeEditorData, updateEditorPerson } from "./bcsEditorData";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { createBlock, emptyPerson, type PersonInput } from "./structure";

function draft(person: PersonInput) {
  const blocks = [{ ...createBlock("companyManagement"), id: "management", slots: 1 }];
  return { version: 1, unitName: "Умовний підрозділ", reportDate: "2026-12-09", structureType: "company", authorizedStrength: 1, blocks, peopleBySlot: { "management:0": person } };
}
const person: PersonInput = { ...emptyPerson("management"), fullName: "УМОВНИЙ Приклад", rank: "солдат", location: "НАВЧ", note: "Незмінна примітка" };

describe("read-only legacy training metadata compatibility", () => {
  it.each(["unit", "external"] as const)("keeps %s through normalization, status edits, moves and encrypted-draft roundtrips", (trainingLocation) => {
    const raw = draft({ ...person, trainingLocation });
    const restored = restoreWorkspaceDraft(raw)!;
    expect(restored.data.peopleBySlot["management:0"]).toMatchObject({ trainingLocation, note: person.note });
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))).toEqual(restored);
    const target = { ...createBlock("crew"), id: "target", slots: 1 };
    const data = normalizeEditorData([...restored.data.blocks, target], restored.data.peopleBySlot);
    const changed = updateEditorPerson(data, "management", 0, { location: "ЛІК" });
    const moved = moveEditorPerson(changed, "management", 0, "target");
    expect(moved.peopleBySlot["target:0"]).toMatchObject({ location: "ЛІК", trainingLocation, note: person.note });
  });

  it("does not invent a training subtype for old data", () => {
    const restored = restoreWorkspaceDraft(draft(person))!;
    expect(restored.data.peopleBySlot["management:0"]).not.toHaveProperty("trainingLocation");
  });

  it.each([true, false, null, "ТОВ", "", 10])("rejects invalid persisted training metadata %s", (trainingLocation) => {
    expect(restoreWorkspaceDraft(draft({ ...person, trainingLocation } as unknown as PersonInput))).toBeNull();
  });

});
