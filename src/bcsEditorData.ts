import { locationKey, normalizeLocationName, normalizeLocations } from "./bcsLocations";
import { withPreviousName } from "./paymentAliases";
import { nameConflict } from "./rosterIdentity";
import { attendanceHistoryBoundary, restoreAttendancePeriods } from "./attendancePeriods";
import { serviceFields } from "./serviceHistory";
import {
  ATTACHED_FROM_MAX_LENGTH,
  CREW_STATUSES,
  UAV_TYPES,
  createBlock,
  emptyPerson,
  formatBlockName,
  formatFullName,
  isValidAttachedFrom,
  isCrewReadiness,
  isCrewStrip,
  isSingletonBlockKind,
  normalizeLegacyBlockName,
  normalizedSlots,
  orderedPersonSlots,
  personHasAnyData,
  personKey,
  sortBlocksByBcsOrder,
  type PersonInput,
  type StructureBlock,
} from "./structure";

export interface BcsPosition {
  id: string;
  name: string;
  bro: string;
  workSector: string;
  mgrs?: string;
  locality?: string;
  outskirts?: string;
  inBro?: boolean;
  isKsp?: boolean;
  broScope?: "bro" | "broStrip";
  broUnit?: string;
  responsibilityUnit?: string;
  interactionUnit?: string;
}

export interface BcsEditorData {
  blocks: StructureBlock[];
  peopleBySlot: Record<string, PersonInput>;
  positions: BcsPosition[];
  housingLocations?: string[];
  positionByBlock: Record<string, string>;
}

export interface EditorPersonnelRow {
  key: string;
  block: StructureBlock;
  index: number;
  person: PersonInput;
}

let nextPositionNumber = 1;

export function createEditorPosition(): BcsPosition {
  return { id: `position-${Date.now()}-${nextPositionNumber++}`, name: "", bro: "", workSector: "", mgrs: "", locality: "", outskirts: "" };
}

/** Old position records have no type flag; explicit flags always win. */
export function isEditorKsp(position: BcsPosition): boolean {
  return position.isKsp ?? /^КСП(?:\s|[«"(]|$)/u.test(position.name.trim().toLocaleUpperCase("uk-UA"));
}

/** An unset checkbox is not evidence for a regular position. KSP defaults to BRO. */
export function editorPositionInBro(position: BcsPosition): boolean {
  return position.inBro ?? isEditorKsp(position);
}

export function setEditorPositionKind(position: BcsPosition, isKsp: boolean): BcsPosition {
  return { ...position, isKsp, inBro: position.inBro ?? isKsp };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function uppercase(value: unknown): string {
  return text(value).toLocaleUpperCase("uk-UA");
}

function normalizedPosition(position: BcsPosition): BcsPosition {
  return {
    id: position.id,
    name: uppercase(position.name),
    bro: uppercase(position.bro),
    workSector: uppercase(position.workSector),
    ...(typeof position.mgrs === "string" ? { mgrs: uppercase(position.mgrs).trim() } : {}),
    ...(typeof position.locality === "string" ? { locality: position.locality.trim() } : {}),
    ...(typeof position.outskirts === "string" ? { outskirts: position.outskirts.trim() } : {}),
    ...(typeof position.inBro === "boolean" ? { inBro: position.inBro } : {}),
    ...(typeof position.isKsp === "boolean" ? { isKsp: position.isKsp } : {}),
    ...(position.broScope === "bro" || position.broScope === "broStrip" ? { broScope: position.broScope } : {}),
    ...(typeof position.broUnit === "string" ? { broUnit: position.broUnit.trim() } : {}),
    ...(typeof position.responsibilityUnit === "string" ? { responsibilityUnit: position.responsibilityUnit.trim() } : {}),
    ...(typeof position.interactionUnit === "string" ? { interactionUnit: position.interactionUnit.trim() } : {}),
  };
}

function normalizedPerson(person: Partial<PersonInput> | undefined, blockId: string): PersonInput {
  const origin = person?.attachedFrom;
  if (typeof origin === "string" && origin.length > ATTACHED_FROM_MAX_LENGTH) {
    throw new Error(`Поле «Звідки прикомандировано» задовге (введено ${origin.length}, максимум ${ATTACHED_FROM_MAX_LENGTH} символів).`);
  }
  if (origin !== undefined && !isValidAttachedFrom(origin)) {
    throw new Error("Заповніть поле «Звідки прикомандировано» одним рядком без службових символів.");
  }
  const attachedFrom = origin?.trim();
  const positionIndex = text(person?.positionIndex).trim();
  const attendancePeriods = person?.attendancePeriods !== undefined ? restoreAttendancePeriods(person.attendancePeriods) : undefined;
  const attendanceHistoryFrom = attendanceHistoryBoundary(person?.attendanceHistoryFrom, attendancePeriods ?? []);
  return {
    ...serviceFields(person),
    ...(person?.excludeFromCounts === true ? { excludeFromCounts: true } : {}),
    ...(person?.housingLocation ? { housingLocation: normalizeLocationName(person.housingLocation) } : {}),
    ...(person?.paymentAliases ? { paymentAliases: person.paymentAliases } : {}),
    ...(typeof person?.callsign === "string" ? { callsign: person.callsign } : {}),
    ...(typeof person?.phone === "string" ? { phone: person.phone } : {}),
    ...(attachedFrom ? { attachedFrom } : {}),
    ...(positionIndex ? { positionIndex } : {}),
    ...(person?.trainingLocation === "unit" || person?.trainingLocation === "external" ? { trainingLocation: person.trainingLocation } : {}),
    ...(attendancePeriods !== undefined ? { attendancePeriods } : {}),
    ...(attendanceHistoryFrom ? { attendanceHistoryFrom } : {}),
    blockId,
    position: text(person?.position),
    rank: text(person?.rank),
    fullName: formatFullName(text(person?.fullName)),
    duties: text(person?.duties),
    location: text(person?.location),
    note: text(person?.note),
  };
}

function positionTuple(position: Omit<BcsPosition, "id">): string {
  return JSON.stringify([position.name.trim(), position.bro.trim(), position.workSector.trim()]);
}

function positionForBlock(block: StructureBlock): Omit<BcsPosition, "id"> {
  return { name: uppercase(block.positionName), bro: uppercase(block.bro), workSector: uppercase(block.workSector) };
}

function hasPositionData(position: Omit<BcsPosition, "id">): boolean {
  return [position.name, position.bro, position.workSector].some((value) => value.trim());
}

function withoutPosition(block: StructureBlock): StructureBlock {
  return { ...block, positionName: "", bro: "", workSector: "" };
}

function projectPositions(data: BcsEditorData): BcsEditorData {
  const positionsById = new Map(data.positions.map((position) => [position.id, position]));
  const positionByBlock: Record<string, string> = {};
  const blocks = data.blocks.map((block) => {
    if (block.kind !== "crew") return withoutPosition(block);
    const position = positionsById.get(data.positionByBlock[block.id]);
    if (!position) return block;
    positionByBlock[block.id] = position.id;
    return { ...block, positionName: position.name, bro: position.bro, workSector: position.workSector };
  });
  return { ...data, blocks, positionByBlock };
}

/** Retain legacy positions in the directory before removing non-crew links. */
export function normalizeEditorData(
  blocks: StructureBlock[],
  peopleBySlot: Record<string, PersonInput>,
  rawPositions?: unknown,
  rawLinks?: unknown,
  rawLocations?: readonly string[],
): BcsEditorData {
  const positions: BcsPosition[] = [];
  const usedIds = new Set<string>();
  if (Array.isArray(rawPositions)) {
    for (const candidate of rawPositions) {
      if (!candidate || typeof candidate !== "object") continue;
      const raw = candidate as Partial<BcsPosition>;
      const id = text(raw.id).trim();
      if (!id || usedIds.has(id)) continue;
      usedIds.add(id);
      positions.push(normalizedPosition({ ...raw, id, name: text(raw.name), bro: text(raw.bro), workSector: text(raw.workSector) }));
    }
  }
  const links = rawLinks && typeof rawLinks === "object" && !Array.isArray(rawLinks)
    ? rawLinks as Record<string, unknown>
    : {};
  const positionByBlock: Record<string, string> = {};
  // Keep the first match, as in the previous legacy lookup, even for duplicate names.
  const byTuple = new Map<string, BcsPosition>();
  for (const position of positions) {
    const key = positionTuple(position);
    if (!byTuple.has(key)) byTuple.set(key, position);
  }
  // Read the roster once. A block ID itself can contain colons. A corrupt
  // index must not expand a sparse draft into millions of rendered rows.
  const slotsById = new Map(blocks.map((block) => [block.id, Math.max(1, normalizedSlots(block.slots))]));
  const normalizedPeople: Record<string, PersonInput> = {};
  const orphanPeople: PersonInput[] = [];
  for (const [key, person] of Object.entries(peopleBySlot)) {
    const separator = key.lastIndexOf(":");
    const blockId = key.slice(0, separator);
    const slots = slotsById.get(blockId);
    const suffix = key.slice(separator + 1);
    const index = Number(suffix);
    if (slots === undefined || separator < 0 || !/^(?:0|[1-9]\d{0,3})$/u.test(suffix) || index >= 2_000) {
      const orphan = normalizedPerson(person, "");
      if (personHasAnyData(orphan)) orphanPeople.push(orphan);
      continue;
    }
    const normalized = normalizedPerson(person, blockId);
    normalizedPeople[key] = normalized;
    // Older versions could leave populated tail rows hidden after reducing a block.
    if (index >= slots && personHasAnyData(normalized)) slotsById.set(blockId, index + 1);
  }
  const normalizedBlocks = blocks.map((block) => {
    const next = {
      ...block,
      name: normalizeLegacyBlockName(block.kind, block.name, block.battalionUnit),
      slots: slotsById.get(block.id)!,
      positionName: uppercase(block.positionName),
      bro: uppercase(block.bro),
      workSector: uppercase(block.workSector),
    };
    if (next.kind !== "crew" || !isCrewReadiness(next.readiness)) delete next.readiness;
    if (next.kind !== "crew" || !isCrewStrip(next.crewStrip)) delete next.crewStrip;
    const linkedId = text(links[block.id]);
    if (usedIds.has(linkedId)) {
      positionByBlock[block.id] = linkedId;
      return next;
    }
    const legacyPosition = positionForBlock(next);
    if (!hasPositionData(legacyPosition)) return next;
    const tuple = positionTuple(legacyPosition);
    let position = byTuple.get(tuple);
    if (!position) {
      const created = createEditorPosition();
      let id = `position-legacy-${block.id}`;
      while (usedIds.has(id)) id = created.id + `-${nextPositionNumber++}`;
      position = { id, ...legacyPosition };
      positions.push(position);
      byTuple.set(tuple, position);
      usedIds.add(id);
    }
    positionByBlock[block.id] = position.id;
    return next;
  });
  let unassigned = normalizedBlocks.find((block) => block.kind === "unassigned");
  let index = 0;
  for (const person of orphanPeople) {
    while (unassigned && index < unassigned.slots
      && personHasAnyData(normalizedPeople[personKey(unassigned.id, index)] ?? emptyPerson(unassigned.id))) index++;
    if (!unassigned || index >= 2_000) {
      unassigned = createBlock("unassigned");
      normalizedBlocks.push(unassigned);
      index = 0;
    }
    normalizedPeople[personKey(unassigned.id, index)] = { ...person, blockId: unassigned.id };
    index++;
    unassigned.slots = Math.max(unassigned.slots, index);
  }
  // Empty locations survive roster edits. A restored card may also refer to
  // a location that was not present in the saved directory.
  const members = Object.values(normalizedPeople).filter((p) => p.housingLocation);
  const housingLocations = normalizeLocations([...(rawLocations ?? []), ...members.map((p) => p.housingLocation!)]);
  const canonical = new Map(housingLocations.map((name) => [locationKey(name), name]));
  for (const person of members) person.housingLocation = canonical.get(locationKey(person.housingLocation!));
  return projectPositions({
    blocks: sortBlocksByBcsOrder(normalizedBlocks), peopleBySlot: normalizedPeople, positions, positionByBlock,
    ...(rawLocations || housingLocations.length ? { housingLocations } : {}),
  });
}

function requireBlock(data: BcsEditorData, blockId: string): StructureBlock {
  const block = data.blocks.find((item) => item.id === blockId);
  if (!block) throw new Error("Підрозділ не знайдено. Оновіть дані та спробуйте ще раз.");
  return block;
}

function requirePersonIndex(block: StructureBlock, index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= normalizedSlots(block.slots)) {
    throw new Error("Місце військовослужбовця не знайдено.");
  }
}

function requireSlotCapacity(data: BcsEditorData, blockId: string, slots: number): void {
  if (!Number.isInteger(slots) || slots < 1 || slots > 2_000) {
    throw new Error("У кожному підрозділі має бути від 1 до 2 000 місць цілим числом.");
  }
  const total = data.blocks.reduce((sum, block) => sum + (block.id === blockId ? slots : normalizedSlots(block.slots)), 0);
  if (total > 20_000) throw new Error("Загальна кількість місць не може перевищувати 20 000.");
}

function peopleWithoutBlock(data: BcsEditorData, blockId: string): Record<string, PersonInput> {
  return Object.fromEntries(Object.entries(data.peopleBySlot).filter(([key]) => key.slice(0, key.lastIndexOf(":")) !== blockId));
}

export function editorPersonnelRows(data: BcsEditorData): EditorPersonnelRow[] {
  return data.blocks.flatMap((block) => orderedPersonSlots(block, data.peopleBySlot).map((index) => {
    const key = personKey(block.id, index);
    return { key, block, index, person: data.peopleBySlot[key] ?? emptyPerson(block.id) };
  }));
}

export function updateEditorBlock(data: BcsEditorData, id: string, patch: Partial<StructureBlock>): BcsEditorData {
  const block = requireBlock(data, id);
  if (patch.kind === "unassigned" && block.kind !== "unassigned") throw new Error("Виберіть чинний тип підрозділу.");
  if (patch.kind && patch.kind !== block.kind && (block.kind === "crew" || block.kind === "attached")) {
    const assigned = Object.values(data.peopleBySlot).filter((person) => person.blockId === id && personHasAnyData(person));
    if (patch.kind !== "crew" && patch.kind !== "attached" && assigned.some((person) => person.attachedFrom || block.kind === "attached")) {
      throw new Error("Спочатку переведіть прикомандированих через їхні картки в розділі «Прикомандировані».");
    }
    if (block.kind === "attached" && patch.kind === "crew" && assigned.some((person) => !person.attachedFrom)) {
      throw new Error("Укажіть у картках, звідки прикомандировано кожного члена екіпажу.");
    }
  }
  const slots = patch.slots ?? block.slots;
  if (patch.slots !== undefined) requireSlotCapacity(data, id, slots);
  if (slots < block.slots) {
    const populatedTail = Object.entries(data.peopleBySlot).some(([key, person]) => {
      if (key.slice(0, key.lastIndexOf(":")) !== id) return false;
      const index = Number(key.slice(id.length + 1));
      return Number.isInteger(index) && index >= slots && personHasAnyData(person);
    });
    if (populatedTail) {
      throw new Error("Не можна зменшити кількість місць: у рядках, що будуть прибрані, є дані. Спочатку перемістіть або видаліть цих військовослужбовців.");
    }
  }
  const nextBlock = { ...block, ...patch, id, slots };
  if (nextBlock.kind !== "crew" || !isCrewReadiness(nextBlock.readiness)) delete nextBlock.readiness;
  if (nextBlock.kind === "crew" && patch.crewStrip && !isCrewStrip(patch.crewStrip)) {
    throw new Error("Оберіть смугу зі списку.");
  }
  if (nextBlock.kind !== "crew" || !isCrewStrip(nextBlock.crewStrip)) delete nextBlock.crewStrip;
  const moved = nextBlock.battalionUnit !== block.battalionUnit;
  if (moved) {
    const sibling = data.blocks.find((item) => item.battalionUnit === nextBlock.battalionUnit);
    if (!nextBlock.battalionUnit || !sibling || !block.battalionUnit) throw new Error("Оберіть основний підрозділ.");
    if (!data.blocks.some((item) => item.id !== id && item.battalionUnit === block.battalionUnit)) {
      throw new Error("В основному підрозділі має залишитися хоча б один блок.");
    }
    nextBlock.battalionDisabled = sibling.battalionDisabled;
    nextBlock.battalionStrength = sibling.battalionStrength;
  }
  if (nextBlock.battalionUnit && isSingletonBlockKind(nextBlock.kind)
    && data.blocks.some((item) => item.id !== id && item.battalionUnit === nextBlock.battalionUnit && item.kind === nextBlock.kind)) {
    throw new Error("Такий блок уже є в цьому основному підрозділі.");
  }
  nextBlock.name = formatBlockName(nextBlock.kind, nextBlock.name, nextBlock.battalionUnit);
  nextBlock.positionName = uppercase(nextBlock.positionName);
  nextBlock.bro = uppercase(nextBlock.bro);
  nextBlock.workSector = uppercase(nextBlock.workSector);
  if (nextBlock.kind !== block.kind) {
    if (nextBlock.kind === "crew") {
      nextBlock.status = patch.status ?? CREW_STATUSES[0];
      nextBlock.uavType = patch.uavType ?? UAV_TYPES[0];
      nextBlock.uavName = patch.uavName ?? "";
      nextBlock.crewActual = patch.crewActual ?? normalizedSlots(block.slots);
    } else {
      nextBlock.status = "";
      nextBlock.uavType = "";
      nextBlock.uavName = "";
      nextBlock.crewActual = 0;
    }
  }
  // A transferred block joins the end of its new group without disturbing
  // the existing manual order, regardless of the source parent’s position.
  const blocks = moved
    ? [...data.blocks.filter((item) => item.id !== id), nextBlock]
    : data.blocks.map((item) => item.id === id ? nextBlock : item);
  let next: BcsEditorData = { ...data, blocks: nextBlock.kind === block.kind && !moved ? blocks : sortBlocksByBcsOrder(blocks) };
  if (slots < block.slots) {
    next = { ...next, peopleBySlot: Object.fromEntries(Object.entries(data.peopleBySlot).filter(([key]) => {
      if (key.slice(0, key.lastIndexOf(":")) !== id) return true;
      return Number(key.slice(id.length + 1)) < slots;
    })) };
  }
  // A kind change must never write the old crew's fields back to a position
  // shared by other crews, even if the dialog submitted the whole block.
  if (nextBlock.kind !== "crew") {
    return data.positionByBlock[id] || nextBlock.positionName || nextBlock.bro || nextBlock.workSector
      ? setEditorBlockPosition(next, id, null) : next;
  }
  if (patch.positionName === undefined && patch.bro === undefined && patch.workSector === undefined) return next;
  const positionId = data.positionByBlock[id];
  if (positionId && data.positions.some((position) => position.id === positionId)) {
    return projectPositions({ ...next, positions: data.positions.map((position) => position.id === positionId
      ? { ...position, ...positionForBlock(nextBlock) }
      : position) });
  }
  if (!hasPositionData(positionForBlock(nextBlock))) return next;
  // Typing matching text does not imply a shared position; only the explicit picker links live records.
  const position = { ...createEditorPosition(), ...positionForBlock(nextBlock) };
  next = {
    ...next,
    positions: [...data.positions, position],
    positionByBlock: { ...data.positionByBlock, [id]: position.id },
  };
  return projectPositions(next);
}

export function setEditorBlockPosition(data: BcsEditorData, blockId: string, positionId: string | null): BcsEditorData {
  const block = requireBlock(data, blockId);
  if (positionId !== null && block.kind !== "crew") throw new Error("Позицію можна призначити лише екіпажу.");
  const positionByBlock = { ...data.positionByBlock };
  if (positionId === null) {
    delete positionByBlock[blockId];
    return {
      ...data,
      positionByBlock,
      blocks: data.blocks.map((block) => block.id === blockId ? withoutPosition(block) : block),
    };
  }
  if (!data.positions.some((position) => position.id === positionId)) throw new Error("Позицію не знайдено.");
  positionByBlock[blockId] = positionId;
  return projectPositions({ ...data, positionByBlock });
}

export function saveEditorPosition(data: BcsEditorData, position: BcsPosition): BcsEditorData {
  const previous = data.positions.find((item) => item.id === position.id);
  const next = normalizedPosition({ ...previous, ...position });
  if (!next.id.trim()) throw new Error("Не вдалося зберегти позицію: відсутній ідентифікатор.");
  const exists = data.positions.some((item) => item.id === next.id);
  return projectPositions({
    ...data,
    positions: exists ? data.positions.map((item) => item.id === next.id ? next : item) : [...data.positions, next],
  });
}

export function removeEditorPosition(data: BcsEditorData, id: string): BcsEditorData {
  const detachedBlockIds = new Set(Object.keys(data.positionByBlock).filter((blockId) => data.positionByBlock[blockId] === id));
  return {
    ...data,
    positions: data.positions.filter((position) => position.id !== id),
    positionByBlock: Object.fromEntries(Object.entries(data.positionByBlock).filter(([, positionId]) => positionId !== id)),
    blocks: data.blocks.map((block) => detachedBlockIds.has(block.id) ? withoutPosition(block) : block),
  };
}

export function updateEditorPerson(
  data: BcsEditorData,
  blockId: string,
  index: number,
  patch: Partial<PersonInput>,
): BcsEditorData {
  const block = requireBlock(data, blockId);
  requirePersonIndex(block, index);
  const key = personKey(blockId, index);
  const person = withPreviousName(normalizedPerson({ ...data.peopleBySlot[key], ...patch }, blockId), data.peopleBySlot[key], key);
  if (block.kind === "unassigned" && !data.peopleBySlot[key]) throw new Error("Виберіть підрозділ для зарахування.");
  if (patch.fullName !== undefined) {
    const error = nameConflict(data, key, person.fullName);
    if (error) throw new Error(error);
  }
  return { ...data, peopleBySlot: { ...data.peopleBySlot, [key]: person } };
}

function firstVacancy(data: BcsEditorData, block: StructureBlock): number {
  for (let index = 0; index < normalizedSlots(block.slots); index++) {
    const person = data.peopleBySlot[personKey(block.id, index)];
    if (!person || !personHasAnyData(person)) return index;
  }
  return normalizedSlots(block.slots);
}

export function addEditorPerson(data: BcsEditorData, blockId: string): BcsEditorData {
  const block = requireBlock(data, blockId);
  if (block.kind === "unassigned") throw new Error("Виберіть підрозділ для зарахування.");
  if (firstVacancy(data, block) < block.slots) return data;
  requireSlotCapacity(data, blockId, block.slots + 1);
  return { ...data, blocks: data.blocks.map((item) => item.id === blockId ? { ...item, slots: item.slots + 1 } : item) };
}

export function removeEditorPerson(data: BcsEditorData, blockId: string, index: number): BcsEditorData {
  const block = requireBlock(data, blockId);
  requirePersonIndex(block, index);
  const peopleBySlot = peopleWithoutBlock(data, blockId);
  let targetIndex = 0;
  for (let sourceIndex = 0; sourceIndex < normalizedSlots(block.slots); sourceIndex++) {
    if (sourceIndex === index) continue;
    const person = data.peopleBySlot[personKey(blockId, sourceIndex)];
    if (person) peopleBySlot[personKey(blockId, targetIndex)] = { ...person, blockId };
    targetIndex++;
  }
  return {
    ...data,
    peopleBySlot,
    blocks: data.blocks.map((item) => item.id === blockId ? { ...item, slots: Math.max(1, item.slots - 1) } : item),
  };
}

export function moveEditorPerson(data: BcsEditorData, sourceBlockId: string, sourceIndex: number, targetBlockId: string): BcsEditorData {
  const sourceBlock = requireBlock(data, sourceBlockId);
  const targetBlock = requireBlock(data, targetBlockId);
  requirePersonIndex(sourceBlock, sourceIndex);
  if (sourceBlockId === targetBlockId) return data;
  const person = data.peopleBySlot[personKey(sourceBlockId, sourceIndex)] ?? emptyPerson(sourceBlockId);
  if (!personHasAnyData(person)) throw new Error("Спочатку заповніть дані військовослужбовця.");
  if (targetBlock.kind === "unassigned") throw new Error("Виберіть підрозділ для переведення.");
  const targetIndex = firstVacancy(data, targetBlock);
  if (targetIndex >= 2_000) throw new Error("У цільовому підрозділі вже є 2 000 місць. Спочатку звільніть місце.");
  const next = removeEditorPerson(data, sourceBlockId, sourceIndex);
  requireSlotCapacity(next, targetBlockId, Math.max(targetBlock.slots, targetIndex + 1));
  return {
    ...next,
    blocks: next.blocks.map((block) => block.id === targetBlockId
      ? { ...block, slots: Math.max(block.slots, targetIndex + 1) }
      : block),
    peopleBySlot: { ...next.peopleBySlot, [personKey(targetBlockId, targetIndex)]: { ...person, blockId: targetBlockId } },
  };
}

/** Personnel changes always require a real destination. Recovery-only groups are read-only. */
export function assignEditorPerson(
  data: BcsEditorData,
  source: { blockId: string; index: number } | null,
  blockId: string,
  person: PersonInput,
): BcsEditorData {
  if (!personHasAnyData(person)) throw new Error("Вкажіть дані людини. Щоб видалити картку, скористайтеся дією «Виключити».");
  const block = requireBlock(data, blockId);
  if (block.kind === "unassigned") throw new Error("Виберіть підрозділ для зарахування.");
  if (source) {
    // This is a complete card, so explicitly propagate fields cleared in the dialog.
    const updated = updateEditorPerson(data, source.blockId, source.index, {
      ...person, staffSince: person.staffSince, territory: person.territory, excludeFromCounts: person.excludeFromCounts,
    });
    return moveEditorPerson(updated, source.blockId, source.index, blockId);
  }
  const index = firstVacancy(data, block);
  return updateEditorPerson(addEditorPerson(data, blockId), blockId, index, person);
}

/** Erase exactly this record, leaving the structure and all other slots intact. */
export function clearEditorSlot(data: BcsEditorData, blockId: string, index: number): BcsEditorData {
  requirePersonIndex(requireBlock(data, blockId), index);
  const peopleBySlot = { ...data.peopleBySlot };
  delete peopleBySlot[personKey(blockId, index)];
  return { ...data, peopleBySlot };
}

/** The caller confirms deletion and guards required management blocks. */
export function removeEditorBlock(data: BcsEditorData, id: string): BcsEditorData {
  const parent = data.blocks.find((block) => block.id === id)?.battalionUnit;
  if (parent && !data.blocks.some((block) => block.id !== id && block.battalionUnit === parent)) {
    throw new Error("Останній блок основного підрозділу можна вимкнути разом із підрозділом.");
  }
  if (Object.values(data.peopleBySlot).some((person) => person.blockId === id && personHasAnyData(person))) {
    throw new Error("Спочатку переведіть або виключіть усіх людей із цього підрозділу.");
  }
  const positionByBlock = { ...data.positionByBlock };
  delete positionByBlock[id];
  return {
    ...data,
    blocks: data.blocks.filter((block) => block.id !== id),
    peopleBySlot: peopleWithoutBlock(data, id),
    positionByBlock,
  };
}
