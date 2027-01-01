import { describe, expect, it } from "vitest";
import { battalionOverview } from "./battalion";
import { assignEditorPerson, moveEditorPerson, normalizeEditorData } from "./bcsEditorData";
import { buildBcsSheetSummary } from "./bcsSummary";
import { rankTotal } from "./bcsRanks";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { createBlock, emptyPerson, peopleForExport, type PersonInput } from "./structure";

function card(id: string, name: string, extra: Partial<PersonInput> = {}): PersonInput {
  return { ...emptyPerson(id), fullName: name, rank: "солдат", location: "ПУ", ...extra };
}

describe("visible personnel outside БЧС headcounts", () => {
  it("leaves staffing, crew counts and all occupied slots intact while omitting flagged people from every personnel breakdown", () => {
    const blocks = [
      { ...createBlock("companyManagement"), id: "m", slots: 2 },
      { ...createBlock("crew"), id: "c", slots: 2 },
      { ...createBlock("temporaryActing"), id: "t", slots: 1 },
    ];
    const people = {
      "m:0": card("m", "ТЕСТ Іван", { excludeFromCounts: true, rank: "капітан", location: "ВІДП" }),
      "m:1": card("m", "ТЕСТ Марія", { excludeFromCounts: true, location: "ЛІК" }),
      "c:0": card("c", "МАКЕТ Олег", { excludeFromCounts: true, attachedFrom: "Інша рота", location: "На позиції" }),
      "c:1": card("c", "МАКЕТ Олена"),
      "t:0": card("t", "ПРИКЛАД Ірина", { excludeFromCounts: true, location: "ВІДР" }),
    };
    const edited = buildBcsSheetSummary(19, blocks, people);
    expect(edited).toEqual(buildBcsSheetSummary(19, blocks, { "c:1": people["c:1"] }));
    expect(edited.main).toContainEqual(["По штату", 19]);
    expect(edited.functional).toContainEqual(["Екіпажів (ос-загально)", 1]);
    expect(edited.functional).toContainEqual(["Екіпажів (загально)", 1]);
    expect(edited.locations).toContainEqual(["Загалом", 1]);
    for (const rank of Object.values(edited.ranks)) expect(rankTotal(rank)).toBe(1);
    const exported = peopleForExport(blocks, people);
    expect(exported.map((p) => p.fullName)).toEqual(Object.values(people).map((p) => p.fullName));
    expect(exported.map((p) => p.excludeFromCounts)).toEqual([true, true, true, undefined, true]);
  });

  it("retains even a completely excluded battalion section and keeps the flag on its person after a move", () => {
    const company = { ...createBlock("companyManagement"), id: "a", slots: 1, battalionUnit: "company1" };
    const second = { ...company, id: "b", battalionUnit: "company2" };
    const data = normalizeEditorData([company, second], { "a:0": card("a", "ТЕСТ Іван", { excludeFromCounts: true }) });
    expect(battalionOverview(data)).toMatchObject({ personnel: 0, includedCount: 1, blocks: [{ id: "a" }] });
    const moved = moveEditorPerson(data, "a", 0, "b");
    expect(moved.peopleBySlot["b:0"]).toMatchObject({ fullName: "ТЕСТ Іван", excludeFromCounts: true });
    expect(battalionOverview(moved)).toMatchObject({ personnel: 0, includedCount: 1, blocks: [{ id: "b" }] });
    const restored = assignEditorPerson(moved, { blockId: "b", index: 0 }, "b", { ...moved.peopleBySlot["b:0"], excludeFromCounts: undefined });
    expect(battalionOverview(restored).personnel).toBe(1);
    expect(restored.peopleBySlot["b:0"].excludeFromCounts).toBeUndefined();
  });

  it("round-trips only a boolean setting and never guesses from a note, absence or old draft", () => {
    const block = { ...createBlock("companyManagement"), id: "a", slots: 1 };
    const raw = { version: 1, reportDate: "2027-01-01", unitName: "Тест", structureType: "company",
      blocks: [block], authorizedStrength: 10, peopleBySlot: {
        "a:0": card("a", "ТЕСТ Олег", { location: "ВІДП", note: "Не враховувати в чисельності БЧС" }),
      } };
    expect(restoreWorkspaceDraft(raw)!.data.peopleBySlot["a:0"].excludeFromCounts).toBeUndefined();
    Object.assign(raw.peopleBySlot["a:0"], { excludeFromCounts: true });
    const saved = restoreWorkspaceDraft(raw)!.draft;
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(saved)))!.data.peopleBySlot["a:0"].excludeFromCounts).toBe(true);
    Object.assign(raw.peopleBySlot["a:0"], { excludeFromCounts: "false" });
    expect(restoreWorkspaceDraft(raw)).toBeNull();
  });
});
