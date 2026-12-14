import { describe, expect, it } from "vitest";
import {
  battalionOverview, changeBattalionSettings, enterBattalion, hasExistingStructure, leaveBattalion, restoredStrength,
} from "./battalion";
import {
  moveEditorPerson, normalizeEditorData, removeEditorBlock, updateEditorBlock, type BcsEditorData,
} from "./bcsEditorData";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { nameConflict, rosterConflict } from "./rosterIdentity";
import {
  createBattalionChild, createDefaultCompanyBlocks, emptyPerson, LOCATIONS, missingRequiredPersonFields,
  peopleForExport, personKey, reconcileBlocksForStructure, validateWorkspace, type StructureBlock,
} from "./structure";

const allNames = [
  "Управління батальйону", "Штаб", "Пункт управління", "1 РУБАК", "2 РУБАК", "3 РУБАК",
  "Взвод охорони", "ІСВ", "ВЗ", "ВТЗ", "ВМЗ", "Медпункт",
];
const fresh = () => enterBattalion(normalizeEditorData(createDefaultCompanyBlocks(), {}), "", 1);
const person = (block: StructureBlock, fullName: string) => ({
  [personKey(block.id, 0)]: { ...emptyPerson(block.id), fullName, rank: "солдат", location: LOCATIONS[0] },
});
function draft(data: BcsEditorData) {
  return JSON.parse(JSON.stringify({
    ...data, version: 1, unitName: "Назва", structureType: "battalion",
    battalionTotal: true, authorizedStrength: 738, reportDate: "2026-12-14",
  }));
}

describe("Редактор батальйонного БЧС", () => {
  it("renames only matching default company blocks when reopening a battalion", () => {
    const raw = draft(fresh());
    const companies = raw.blocks.slice(3, 6);
    companies[0].name = "1 рота";
    companies[1].name = "2 рота";
    companies[2].name = "3 рота";
    companies[1].battalionDisabled = true;
    raw.peopleBySlot = person(companies[0], "АБВ Іван");
    const restored = restoreWorkspaceDraft(raw)!.data;
    expect(restored.blocks.slice(3, 6).map((b) => b.name)).toEqual(["1 РУБАК", "2 РУБАК", "3 РУБАК"]);
    expect(restored.blocks[4].battalionDisabled).toBe(true);
    expect(restored.peopleBySlot[personKey(companies[0].id, 0)].fullName).toBe("АБВ Іван");
    companies[0].name = "1 рота · Канцелярія";
    companies[1].name = "1 рота";
    expect(restoreWorkspaceDraft(raw)!.data.blocks.slice(3, 5).map((b) => b.name))
      .toEqual(["1 рота · Канцелярія", "1 рота"]);
  });

  it("creates a usable child for every parent, with no seeded people", () => {
    const data = fresh();
    expect(data.blocks.map((b) => b.name)).toEqual(allNames);
    expect(new Set(data.blocks.map((b) => b.id)).size).toBe(12);
    expect(battalionOverview(data)).toMatchObject({ includedCount: 0, blocks: [], personnel: 0 });
    expect(battalionOverview(data).groups.every((g) => g.enabled && g.children.length === 1)).toBe(true);
    expect(validateWorkspace("Назва", "2026-12-14", "battalion", 0, [])).toMatch(/людину/);
    expect(restoreWorkspaceDraft(draft(data))!.data.blocks.map((b) => b.name)).toEqual(allNames);
  });

  it("retains one battalion strength independent of membership and disabled groups", () => {
    let data = fresh();
    const [management, staff] = data.blocks;
    const more = createBattalionChild("staff", "department", staff);
    const vacant = createBattalionChild("staff", "department", staff);
    data = normalizeEditorData(reconcileBlocksForStructure("battalion", [...data.blocks, more, vacant]), {
      ...person(management, "АА А"), ...person(staff, "ББ Б"), ...person(more, "ВВ В"),
    });
    data = changeBattalionSettings(data, "management", { enabled: false });
    const overview = battalionOverview(data);
    expect(overview).toMatchObject({ includedCount: 1, personnel: 2 });
    expect(overview.blocks.map((b) => b.id)).toEqual([staff.id, more.id]);
    expect(peopleForExport(overview.blocks, data.peopleBySlot).map((p) => p.fullName)).toEqual(["ББ Б", "ВВ В"]);
    const restored = restoreWorkspaceDraft(draft(data))!.data;
    expect(restored.peopleBySlot).toEqual(data.peopleBySlot);
    const reopened = restoreWorkspaceDraft(draft(data))!.draft;
    expect(restoredStrength(reopened)).toBe(738);
    expect(restoredStrength({ ...reopened, battalionTotal: undefined })).toBe(0);
    expect(restoredStrength({ ...reopened, structureType: "company", battalionTotal: undefined })).toBe(738);
    expect(restoreWorkspaceDraft({ ...draft(data), authorizedStrength: 20001 })).toBeNull();
    expect(restoredStrength(restoreWorkspaceDraft(draft(changeBattalionSettings(restored, "management", { enabled: true })))!.draft)).toBe(738);
    expect(battalionOverview(changeBattalionSettings(restored, "management", { enabled: true })))
      .toMatchObject({ includedCount: 2, personnel: 3 });
    expect(nameConflict(restored, personKey(data.blocks[2].id, 0), "АА А")).toContain("Управління батальйону");
  });

  it("never discards incomplete cards, allows transfer out of a disabled parent", () => {
    const data = changeBattalionSettings(fresh(), "staff", { enabled: false });
    const [target, source] = data.blocks;
    data.peopleBySlot = person(source, "");
    expect(battalionOverview(data).blocks).toHaveLength(0);
    const moved = moveEditorPerson(data, source.id, 0, target.id);
    const overview = battalionOverview(moved);
    expect(overview.blocks).toEqual([target]);
    expect(missingRequiredPersonFields(peopleForExport(overview.blocks, moved.peopleBySlot)[0])).toContain("П.І.Б.");
    expect(rosterConflict(moved)).toBe("");
    expect(Object.keys(moved.peopleBySlot)).toEqual([personKey(target.id, 0)]);
  });

  it("keeps distinct management blocks per parent and restores missing workbook groups disabled", () => {
    const a = createBattalionChild("company1", "companyManagement");
    const b = createBattalionChild("company2", "companyManagement");
    const data = normalizeEditorData([b, a], { ...person(a, "АА А"), ...person(b, "ББ Б") });
    const restored = restoreWorkspaceDraft(draft(data))!.data;
    const view = battalionOverview(restored);
    expect(view.groups.filter((g) => g.enabled).map((g) => g.id)).toEqual(["company1", "company2"]);
    expect(view.groups).toHaveLength(12);
    expect(view.blocks.map((block) => block.id)).toEqual([a.id, b.id]);
    expect(validateWorkspace("Назва", "2026-12-14", "battalion", 0, view.blocks)).not.toBe("");
    expect(validateWorkspace("Назва", "2026-12-14", "battalion", 738, view.blocks)).toBe("");
    expect(() => removeEditorBlock(restored, a.id)).toThrow();
    expect(() => updateEditorBlock(restored, a.id, { battalionUnit: "company2" })).toThrow();
    const flat = leaveBattalion(restored, "company");
    expect(flat.blocks.map((block) => block.kind)).toEqual(["companyManagement", "independent"]);
    expect(flat.peopleBySlot).toEqual(restored.peopleBySlot);
    expect(flat.blocks.every((b) => b.battalionUnit === undefined)).toBe(true);
  });

  it("requires an explicit destination for an existing roster and preserves disabled cards on flattening", () => {
    const [management] = createDefaultCompanyBlocks();
    const existing = normalizeEditorData([management], person(management, "АА А"));
    expect(hasExistingStructure(existing, 1)).toBe(true);
    expect(hasExistingStructure(normalizeEditorData([{ ...management, name: "Інша назва" }], {}), 1)).toBe(true);
    expect(() => enterBattalion(existing, "", 10)).toThrow(/куди перенести/);
    const data = enterBattalion(existing, "company3", 10);
    expect(battalionOverview(data).blocks[0]).toMatchObject({ id: management.id, battalionUnit: "company3", battalionStrength: 0 });
    const flat = leaveBattalion(changeBattalionSettings(data, "company3", { enabled: false }), "platoon");
    expect(flat.peopleBySlot).toEqual(existing.peopleBySlot);
    expect(flat.blocks.map((b) => b.kind)).toEqual(["platoonManagement", "independent"]);
    expect(flat.blocks[1].id).toBe(management.id);
  });

  it("rejects malformed parents and inconsistent settings in the same group", () => {
    const data = fresh();
    expect(() => changeBattalionSettings(data, "unknown", { enabled: true })).toThrow();
    const raw = draft(data);
    raw.blocks[0].battalionUnit = "invalid";
    expect(restoreWorkspaceDraft(raw)).toBeNull();
    for (const patch of [{ battalionDisabled: true }, { battalionStrength: 3 }]) {
      const conflict = draft(data);
      conflict.blocks.push({ ...createBattalionChild("staff"), ...patch });
      expect(restoreWorkspaceDraft(conflict)).toBeNull();
    }
  });
});
