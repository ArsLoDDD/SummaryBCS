import { assignEditorPerson, removeEditorBlock, type BcsEditorData, type EditorPersonnelRow } from "./bcsEditorData";
import {
  createBattalionChild, createBlock, isAttachedPerson, personHasAnyData, personKey,
  sortBlocksByBcsOrder, totalSlots, type PersonInput, type StructureBlock,
} from "./structure";

type Source = { blockId: string; index: number } | null;

export function registeredAttachment({ block, person }: EditorPersonnelRow) {
  return personHasAnyData(person) && isAttachedPerson(block, person);
}

export function attachmentLabel(person: PersonInput) {
  return person.attachedFrom?.trim() ? "Прикомандирований з " + person.attachedFrom.trim() : "";
}

function firstVacancy(people: BcsEditorData["peopleBySlot"], block: StructureBlock, start = 0) {
  for (let i = start; i < block.slots; i++) {
    const person = people[personKey(block.id, i)];
    if (!person || !personHasAnyData(person)) return i;
  }
  return block.slots;
}

function newAttachmentBlock(parent?: string, sibling?: StructureBlock) {
  const block = parent ? createBattalionChild(parent, "attached", sibling) : createBlock("attached");
  return { ...block, id: "attachment-" + block.id };
}

// A registry entry and its БЧС row are the same card. Crew membership only
// changes the destination of that card, never the source unit on the card.
export function saveAttachment(
  data: BcsEditorData, source: Source, person: PersonInput, parent: string | undefined,
  destination = "",
): BcsEditorData {
  if (!person.fullName.trim()) throw new Error("Вкажіть ПІБ прикомандированого.");
  if (!person.attachedFrom?.trim()) throw new Error("Вкажіть, з якого підрозділу прикомандировано людину.");
  const sibling = data.blocks.find((block) => block.battalionUnit === parent);
  if (data.blocks.length && !sibling) throw new Error("Виберіть підрозділ, до якого прикомандировано людину.");
  let block = destination ? data.blocks.find((item) => item.id === destination) : undefined;
  if (destination && (!block || block.battalionUnit !== parent || !["attached", "crew"].includes(block.kind))) {
    throw new Error("Виберіть екіпаж у підрозділі, до якого прикомандировано людину.");
  }
  if (!block) {
    const groups = data.blocks.filter((item) => item.kind === "attached" && item.battalionUnit === parent);
    block = groups.find((item) => item.id === source?.blockId)
      ?? groups.find((item) => firstVacancy(data.peopleBySlot, item) < item.slots) ?? groups.find((item) => item.slots < 2000);
  }
  if (!block) {
    if (data.blocks.length >= 2000) throw new Error("Досягнуто граничної кількості блоків у БЧС.");
    block = newAttachmentBlock(parent, sibling);
    data = { ...data, blocks: sortBlocksByBcsOrder([...data.blocks, block]) };
  }
  const result = assignEditorPerson(data, source, block.id, person);
  if (totalSlots(result.blocks) > 20_000) throw new Error("Загальна кількість місць не може перевищувати 20 000.");
  return result;
}

// A manually created empty block may be a planned vacancy. Only discard an
// empty auto-created holding block after the last person has left it.
export function tidyAttachmentBlocks(data: BcsEditorData): BcsEditorData {
  const occupied = new Set(Object.values(data.peopleBySlot).filter(personHasAnyData).map((p) => p.blockId));
  let result = data;
  for (const block of data.blocks) {
    if (block.kind !== "attached" || !block.id.startsWith("attachment-block-") || occupied.has(block.id)
        || block.slots !== 1 || (block.battalionUnit && !result.blocks.some((b) => b.id !== block.id && b.battalionUnit === block.battalionUnit))) continue;
    result = removeEditorBlock(result, block.id);
  }
  return result;
}

export function transferRosterCard(data: BcsEditorData, row: EditorPersonnelRow, destination: string | null) {
  const target = data.blocks.find((block) => block.id === destination);
  const source = { blockId: row.block.id, index: row.index };
  if (destination === null) {
    if (row.block.kind !== "crew" || !registeredAttachment(row)) throw new Error("Оберіть прикомандированого зі складу екіпажу.");
    return saveAttachment(data, source, row.person, row.block.battalionUnit);
  }
  if (registeredAttachment(row) || target?.kind === "attached") {
    if (!target || !["crew", "attached"].includes(target.kind)) {
      throw new Error("Щоб перевести людину до штатного складу, зніміть позначку «Прикомандирований» у картці й оберіть підрозділ.");
    }
    if (!row.person.attachedFrom?.trim()) {
      throw new Error("Спочатку вкажіть у картці, з якого підрозділу прикомандировано людину.");
    }
    return saveAttachment(data, source, row.person, target.battalionUnit, target.id);
  }
  return assignEditorPerson(data, source, destination, row.person);
}

// Older cards could record the home unit while still occupying a regular
// position. Keep those vacancies and all unrelated slot/commander keys intact.
export function arrangeLegacyAttachments(data: BcsEditorData): BcsEditorData {
  const byId = new Map(data.blocks.map((block) => [block.id, block]));
  const misplaced = Object.entries(data.peopleBySlot).filter(([, person]) => {
    const block = byId.get(person.blockId);
    return block && !["crew", "attached", "unassigned"].includes(block.kind) && person.attachedFrom?.trim() && person.fullName.trim();
  });
  if (!misplaced.length) return data;
  const blocks = data.blocks.map((block) => ({ ...block }));
  const peopleBySlot = { ...data.peopleBySlot };
  const destinations = new Map<string | undefined, { block: StructureBlock; index: number }>();
  let slots = totalSlots(blocks);
  for (const [key, person] of misplaced) {
    const original = byId.get(person.blockId)!;
    const unit = original.battalionUnit;
    let destination = destinations.get(unit);
    if (!destination || destination.index >= 2000) {
      const groups = blocks.filter((item) => item.kind === "attached" && item.battalionUnit === unit);
      let block = groups.find((item) => firstVacancy(peopleBySlot, item) < item.slots) ?? groups.find((item) => item.slots < 2000);
      if (!block) {
        block = newAttachmentBlock(unit, original);
        blocks.push(block);
        slots++;
      }
      destination = { block, index: firstVacancy(peopleBySlot, block) };
      destinations.set(unit, destination);
    }
    const { block } = destination;
    if (destination.index >= block.slots) { block.slots++; slots++; }
    if (blocks.length > 2000 || slots > 20_000 || block.slots > 2000) {
      throw new Error("Недостатньо вільних місць для прикомандированих. Звільніть місця в БЧС та перевірте картки в розділі «Прикомандировані».");
    }
    delete peopleBySlot[key];
    peopleBySlot[personKey(block.id, destination.index)] = { ...person, blockId: block.id };
    destination.index = firstVacancy(peopleBySlot, block, destination.index + 1);
  }
  return { ...data, blocks: sortBlocksByBcsOrder(blocks), peopleBySlot };
}
