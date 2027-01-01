import type { BcsEditorData } from "./bcsEditorData";
import {
  createBattalionChild, defaultBlockName, isSingletonBlockKind, personHasAnyData, reconcileBlocksForStructure,
  sortBlocksByBcsOrder, totalSlots, type StructureBlock, type StructureType,
} from "./structure";
import units from "./shared/battalion-units.json";

export const BATTALION_UNITS = units;
export const battalionNames = new Map(units.map(({ id, name }) => [id, name]));

export function battalionOverview(data: BcsEditorData) {
  const occupied = new Set<string>();
  const counts = new Map<string, number>();
  for (const person of Object.values(data.peopleBySlot)) {
    if (personHasAnyData(person)) occupied.add(person.blockId);
    if (!person.excludeFromCounts && person.fullName.trim()) counts.set(person.blockId, (counts.get(person.blockId) ?? 0) + 1);
  }
  const groups = units.map(({ id, name }) => {
    const children = data.blocks.filter((block) => block.battalionUnit === id);
    const enabled = !children[0]?.battalionDisabled;
    const count = children.reduce((total, block) => total + (counts.get(block.id) ?? 0), 0);
    const included = enabled && children.some((block) => occupied.has(block.id));
    return { id, name, enabled, count, included, children };
  });
  // A partly entered card must reach validation. Only truly empty blocks are omitted.
  const blocks = data.blocks.filter((block) => !block.battalionDisabled && occupied.has(block.id));
  const included = groups.filter((group) => group.included);
  return {
    groups, blocks, includedCount: included.length,
    personnel: included.reduce((sum, group) => sum + group.count, 0),
  };
}

export type BattalionOverview = ReturnType<typeof battalionOverview>;

export function changeBattalionSettings(data: BcsEditorData, unitId: string, patch: { enabled: boolean }) {
  if (!battalionNames.has(unitId)) throw new Error("Оберіть основний підрозділ.");
  const blocks = data.blocks.map((block) => block.battalionUnit === unitId
    ? { ...block, battalionDisabled: !patch.enabled } : block);
  return { ...data, blocks };
}

export function hasExistingStructure(data: BcsEditorData, strength: number) {
  const first = data.blocks[0];
  return data.blocks.length !== 1 || !["companyManagement", "platoonManagement"].includes(first.kind)
    || first.name !== defaultBlockName(first.kind) || first.slots !== 1 || !!data.positionByBlock[first.id] || !!first.positionName || !!first.bro || !!first.workSector
    || strength > 1 || Object.values(data.peopleBySlot).some(personHasAnyData);
}

/** Assign an existing roster only after the operator selects its actual parent. */
export function enterBattalion(data: BcsEditorData, parent: string, strength: number): BcsEditorData {
  const carry = hasExistingStructure(data, strength);
  if (carry && !battalionNames.has(parent)) throw new Error("Оберіть, куди перенести поточні підрозділи.");
  const blocks = units.flatMap(({ id }) => carry && parent === id
    ? data.blocks.map((block) => ({ ...block, battalionUnit: id, battalionDisabled: false, battalionStrength: 0 }))
    : [createBattalionChild(id)]);
  if (blocks.length > 2_000 || totalSlots(blocks) > 20_000) {
    throw new Error("Недостатньо вільних місць для створення структури батальйону.");
  }
  return {
    ...data, blocks: sortBlocksByBcsOrder(blocks),
    peopleBySlot: carry ? data.peopleBySlot : {},
    positionByBlock: carry ? data.positionByBlock : {},
  };
}

function isPlaceholder(block: StructureBlock, data: BcsEditorData, occupied: Set<string>) {
  return block.kind === "independent" && block.slots === 1 && !occupied.has(block.id)
    && block.name === battalionNames.get(block.battalionUnit ?? "") && !data.positionByBlock[block.id]
    && !block.positionName && !block.bro && !block.workSector;
}

/** Explicit conversion to a flat roster. Never silently drop a second management block. */
export function leaveBattalion(data: BcsEditorData, type: StructureType): BcsEditorData {
  const seen = new Set<string>();
  const occupied = new Set(Object.values(data.peopleBySlot).filter(personHasAnyData).map((p) => p.blockId));
  const kept = data.blocks.filter((block) => !isPlaceholder(block, data, occupied));
  const blocks = kept.map((block) => {
    const next = { ...block };
    const label = battalionNames.get(block.battalionUnit ?? "");
    delete next.battalionUnit;
    delete next.battalionDisabled;
    delete next.battalionStrength;
    if (isSingletonBlockKind(block.kind)) {
      if (seen.has(block.kind) || (type === "platoon" && block.kind === "companyManagement")) {
        next.kind = "independent";
        next.name = [label, block.name].filter(Boolean).join(" · ");
      }
      seen.add(block.kind);
    }
    return next;
  });
  const next = reconcileBlocksForStructure(type, blocks);
  if (next.length > 2_000 || totalSlots(next) > 20_000) throw new Error("Немає вільного місця для обов’язкового управління.");
  const keptIds = new Set(next.map((block) => block.id));
  return {
    ...data, blocks: next,
    peopleBySlot: Object.fromEntries(Object.entries(data.peopleBySlot).filter(([, person]) => keptIds.has(person.blockId))),
  };
}

// Legacy drafts held only the sum of included groups. Do not treat a partial
// roster or a company's previous staffing as the total for the entire battalion.
export function restoredStrength(draft: { structureType: StructureType; authorizedStrength: number; battalionTotal?: boolean }) {
  return draft.structureType === "battalion" && !draft.battalionTotal ? 0 : draft.authorizedStrength;
}
