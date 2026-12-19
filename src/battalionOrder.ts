import type { BcsEditorData } from "./bcsEditorData";
import { comparePositionIndices, isBattalionUnit, orderedPersonSlots, personHasAnyData, personKey, type StructureBlock } from "./structure";

type Direction = -1 | 1;

/** The full report may hide empty blocks. Swap the two visible neighbours
 * in the original draft so hidden blocks keep their exact positions. */
function blockPair(data: BcsEditorData, id: string, delta: Direction, visible: readonly StructureBlock[]) {
  if (delta !== -1 && delta !== 1) return null;
  const index = visible.findIndex((block) => block.id === id);
  const adjacent = visible[index + delta];
  if (index < 0 || !adjacent) return null;
  const from = visible === data.blocks ? index : data.blocks.findIndex((block) => block.id === id);
  const to = visible === data.blocks ? index + delta : data.blocks.findIndex((block) => block.id === adjacent.id);
  const block = data.blocks[from];
  const other = data.blocks[to];
  if (!block || !other || (to - from) * delta <= 0
    || !isBattalionUnit(block.battalionUnit) || block.battalionUnit !== other.battalionUnit
    || block.kind === "unassigned" || other.kind === "unassigned") return null;
  return { from, to };
}

export function canMoveBattalionBlock(data: BcsEditorData, id: string, delta: Direction, visible: readonly StructureBlock[] = data.blocks) {
  return blockPair(data, id, delta, visible) !== null;
}

export function moveBattalionBlock(data: BcsEditorData, id: string, delta: Direction, visible: readonly StructureBlock[] = data.blocks): BcsEditorData {
  const pair = blockPair(data, id, delta, visible);
  if (!pair) return data;
  const { from, to } = pair;
  const blocks = data.blocks.slice();
  [blocks[from], blocks[to]] = [blocks[to], blocks[from]];
  return { ...data, blocks };
}

function personPair(data: BcsEditorData, blockId: string, index: number, delta: Direction, order?: readonly number[]) {
  const block = data.blocks.find((item) => item.id === blockId);
  if (!block || !isBattalionUnit(block.battalionUnit) || block.kind === "unassigned"
    || (delta !== -1 && delta !== 1) || !Number.isInteger(index)
    || index < 0 || index >= block.slots) return null;
  const slots = order ?? orderedPersonSlots(block, data.peopleBySlot);
  const row = slots.indexOf(index);
  const adjacent = slots[row + delta];
  if (row < 0 || adjacent === undefined) return null;
  const from = personKey(blockId, index);
  const to = personKey(blockId, adjacent);
  const person = data.peopleBySlot[from];
  const other = data.peopleBySlot[to];
  if (!person || person.blockId !== blockId || !personHasAnyData(person) || (other && other.blockId !== blockId)) return null;
  // Only ties can be reordered manually. A move must never change a card's index.
  if (comparePositionIndices(person.positionIndex, other?.positionIndex) !== 0) return null;
  return { from, to };
}

export function canMoveBattalionPerson(data: BcsEditorData, blockId: string, index: number, delta: Direction, order?: readonly number[]): boolean {
  return personPair(data, blockId, index, delta, order) !== null;
}

/** Commit both slots at once, including contacts and attendance history.
 * A vacant destination stays a vacancy at the old index. */
export function moveBattalionPerson(data: BcsEditorData, blockId: string, index: number, delta: Direction): BcsEditorData {
  const pair = personPair(data, blockId, index, delta);
  if (!pair) return data;
  const { from, to } = pair;
  const peopleBySlot = { ...data.peopleBySlot, [to]: data.peopleBySlot[from] };
  if (data.peopleBySlot[to]) peopleBySlot[from] = data.peopleBySlot[to];
  else delete peopleBySlot[from];
  return { ...data, peopleBySlot };
}
