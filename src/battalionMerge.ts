import { battalionNames } from "./battalion";
import type { BcsEditorData } from "./bcsEditorData";
import { rosterConflict, rosterIndex, rosterNameKey } from "./rosterIdentity";
import {
  BLOCK_TYPES, CREW_STATUSES, UAV_TYPES, emptyPerson, isBattalionUnit, isCrewReadiness, isCrewStrip, isSingletonBlockKind,
  personHasAnyData, personKey, sortBlocksByBcsOrder, totalSlots, type PersonInput, type StructureBlock,
} from "./structure";

export interface BattalionMergeRow {
  key: string;
  name: string;
  from: string;
  to: string;
  kind: "added" | "updated" | "moved" | "unchanged" | "missing" | "conflict";
}

export interface BattalionMergePlan {
  data: BcsEditorData;
  rows: BattalionMergeRow[];
  touchedKeys: string[];
  warnings: string[];
}

interface Entry {
  row: BattalionMergeRow;
  source: StructureBlock;
  person: PersonInput;
  previous?: StructureBlock;
  oldKey?: string;
}

function label(block: StructureBlock, unit = block.battalionUnit!) {
  const parent = battalionNames.get(unit)!;
  return parent === block.name ? parent : parent + " · " + block.name;
}

function signature(block: StructureBlock, unit = block.battalionUnit!) {
  // Workbook IDs are row numbers, not identifiers shared with this editor.
  const name = isSingletonBlockKind(block.kind) ? "" : rosterNameKey(block.name);
  return JSON.stringify([unit, block.kind, name]);
}

function checkedRoster(data: BcsEditorData, flat: boolean) {
  const byId = new Map<string, StructureBlock>();
  const singletons = new Set<string>();
  if (data.blocks.length > 2_000 || totalSlots(data.blocks) > 20_000) {
    throw new Error("Перевищено ліміт у 2 000 блоків або 20 000 місць.");
  }
  for (const block of data.blocks) {
    if (!block.id || byId.has(block.id) || !block.name.trim()
      || !BLOCK_TYPES.some(({ value }) => value === block.kind) || block.kind === "unassigned"
      || !Number.isInteger(block.slots) || block.slots < 1 || block.slots > 2_000) {
      throw new Error("Перевірте назви, типи й кількість місць у підрозділах БЧС.");
    }
    if (flat ? !!block.battalionUnit : !isBattalionUnit(block.battalionUnit)) {
      throw new Error("Для БЧС роти чи взводу оберіть основний підрозділ. Зведений БЧС зберігає власні підрозділи.");
    }
    if (isSingletonBlockKind(block.kind)) {
      const key = signature(block);
      if (singletons.has(key)) throw new Error("Повторюється унікальний блок «" + block.name + "».");
      singletons.add(key);
    }
    byId.set(block.id, block);
  }
  for (const [key, person] of Object.entries(data.peopleBySlot)) {
    if (!personHasAnyData(person) && !person.positionIndex) continue;
    const block = byId.get(person.blockId);
    const index = Number(key.slice(key.lastIndexOf(":") + 1));
    if (!block || !Number.isInteger(index) || index < 0 || index >= block.slots || key !== personKey(block.id, index)) {
      throw new Error("Не вдалося визначити місце картки «" + person.fullName + "» у БЧС.");
    }
  }
  const index = rosterIndex(data);
  const conflict = rosterConflict(data, index);
  if (conflict) throw new Error(conflict);
  return { byId, byName: index.byName };
}

// Match repeated child headings only with corroborating names. Two distinct
// children with the same caption must never collapse into a single block.
function matchChildren(current: BcsEditorData, entries: Entry[], targetUnit?: string) {
  const groups = new Map<string, { local: StructureBlock[]; incoming: Map<StructureBlock, Set<StructureBlock>> }>();
  for (const { source, previous } of entries) {
    const key = signature(source, targetUnit);
    if (!groups.has(key)) groups.set(key, { local: [], incoming: new Map() });
    const { incoming } = groups.get(key)!;
    if (!incoming.has(source)) incoming.set(source, new Set());
    if (previous && signature(previous) === key) incoming.get(source)!.add(previous);
  }
  for (const block of current.blocks) groups.get(signature(block))?.local.push(block);
  const matches = new Map<StructureBlock, StructureBlock>();
  for (const { local, incoming } of groups.values()) {
    if (!local.length) continue;
    if (local.length === 1 && incoming.size === 1) {
      matches.set(incoming.keys().next().value!, local[0]);
      continue;
    }
    const available = new Set(local);
    let unmatched = false;
    for (const [source, candidates] of incoming) {
      if (!candidates.size) { unmatched = true; continue; }
      const found = candidates.values().next().value!;
      if (candidates.size !== 1 || !available.delete(found)) {
        throw new Error("Неоднозначний склад однойменних блоків «" + label(found) + "». Уточніть назви.");
      }
      matches.set(source, found);
    }
    if (unmatched && available.size) {
      throw new Error("Не вдалося розрізнити блоки «" + label(local[0]) + "». Уточніть назви.");
    }
  }
  return matches;
}

function newChild(id: string, source: StructureBlock, unit: string, sibling?: StructureBlock): StructureBlock {
  const crew = source.kind === "crew";
  if (crew && (!CREW_STATUSES.some((status) => status === source.status)
    || !UAV_TYPES.some((type) => type === source.uavType)
    || !Number.isInteger(source.crewActual) || source.crewActual < 0 || source.crewActual > 2_000)) {
    throw new Error("Перевірте статус, тип БпАК та фактичну кількість у блоці «" + source.name + "».");
  }
  return {
    id, kind: source.kind, name: source.name, slots: 1, battalionUnit: unit,
    battalionDisabled: sibling?.battalionDisabled ?? false, battalionStrength: sibling?.battalionStrength ?? 0,
    status: crew ? source.status : "", uavType: crew ? source.uavType : "", crewActual: crew ? source.crewActual : 0,
    positionName: "", workSector: "", bro: "", uavName: "",
  };
}

const workbookFields = ["rank", "position", "duties", "location", "note", "attachedFrom"] as const;

function updateCard(blockId: string, person: PersonInput, local?: PersonInput) {
  const card = local ? { ...local, blockId } : { ...emptyPerson(blockId), fullName: person.fullName };
  // An older file without the marker cannot silently cancel a local approval.
  if (person.excludeFromCounts) card.excludeFromCounts = true;
  for (const field of workbookFields) {
    const value = person[field]?.trim();
    if (value) card[field] = value;
  }
  return card;
}

/** Pure preview. Re-run with approved row keys to allow specific transfers between parents. */
export function planBattalionMerge(
  current: BcsEditorData, incoming: BcsEditorData, targetUnit?: string, approvedTransfers?: ReadonlySet<string>,
  enableUnits = false,
): BattalionMergePlan {
  if (targetUnit !== undefined && !isBattalionUnit(targetUnit)) throw new Error("Оберіть основний підрозділ.");
  const local = checkedRoster(current, false);
  const imported = checkedRoster(incoming, targetUnit !== undefined);
  const rows: BattalionMergeRow[] = [];
  const entries: Entry[] = [];
  const represented = new Set<string>();
  for (const source of incoming.blocks) {
    const unit = targetUnit ?? source.battalionUnit!;
    for (let i = 0; i < source.slots; i++) {
      const person = incoming.peopleBySlot[personKey(source.id, i)];
      if (!person || !personHasAnyData(person)) continue;
      const name = rosterNameKey(person.fullName);
      if (!name) throw new Error("Блок «" + source.name + "», місце " + (i + 1) + ". Вкажіть ПІБ у файлі перед оновленням.");
      represented.add(unit);
      const oldKey = local.byName.get(name);
      const previous = oldKey ? local.byId.get(current.peopleBySlot[oldKey].blockId) : undefined;
      const key = JSON.stringify([name, previous?.battalionUnit, unit, source.id]);
      const row: BattalionMergeRow = {
        key, name: person.fullName, from: previous ? label(previous) : "", to: label(source, unit), kind: "added",
      };
      rows.push(row);
      if (previous && previous.battalionUnit !== unit && !approvedTransfers?.has(key)) {
        row.kind = "conflict";
        continue;
      }
      entries.push({ row, source, person, previous, oldKey });
    }
  }
  if (!rows.length) throw new Error("У файлі немає жодної заповненої картки з ПІБ.");
  for (const [name, key] of local.byName) {
    const person = current.peopleBySlot[key];
    const block = local.byId.get(person.blockId)!;
    if (represented.has(block.battalionUnit!) && !imported.byName.has(name)) {
      rows.push({ key, name: person.fullName, from: label(block), to: "", kind: "missing" });
    }
  }

  const matches = matchChildren(current, entries, targetUnit);
  const siblings = new Map(current.blocks.map((block) => [block.battalionUnit, block]));
  const peopleBySlot = { ...current.peopleBySlot };
  const additions: StructureBlock[] = [];
  const warnings = new Set<string>();
  const crewChanges = new Map<string, Pick<StructureBlock, "readiness" | "crewStrip">>();
  const departed = new Set<string>();
  let serial = 0;
  // Release departures first so two full blocks can exchange people safely.
  for (const { row, source, previous, oldKey } of entries) {
    const unit = targetUnit ?? source.battalionUnit!;
    if (!matches.has(source)) {
      let id: string;
      do { id = "merge-" + unit + "-" + ++serial; } while (local.byId.has(id) || id in current.positionByBlock);
      const child = newChild(id, source, unit, siblings.get(unit));
      additions.push(child);
      matches.set(source, child);
    }
    const target = matches.get(source)!;
    row.to = label(target);
    if (target.kind === "crew" && isCrewStrip(source.crewStrip) && target.crewStrip !== source.crewStrip) {
      crewChanges.set(target.id, { ...crewChanges.get(target.id), crewStrip: source.crewStrip });
      if (target.crewStrip) warnings.add(`«${row.to}». Зміна смуги з «${target.crewStrip}» на «${source.crewStrip}».`);
    }
    if (target.kind === "crew" && isCrewReadiness(source.readiness) && target.readiness !== source.readiness) {
      crewChanges.set(target.id, { ...crewChanges.get(target.id), readiness: source.readiness });
      if (target.readiness) warnings.add(`«${row.to}». Зміна готовності з «${target.readiness}» на «${source.readiness}».`);
    }
    if (target.battalionDisabled && !enableUnits) {
      warnings.add("«" + battalionNames.get(unit) + "» вимкнено. Картки збережуться, але до БЧС не потраплять.");
    }
    if (oldKey && previous !== target) {
      delete peopleBySlot[oldKey];
      departed.add(oldKey);
    }
  }
  const nextVacancy = new Map<string, number>();
  const touchedKeys: string[] = [];
  for (const { row, source, person, previous, oldKey } of entries) {
    const target = matches.get(source)!;
    const old = oldKey ? current.peopleBySlot[oldKey] : undefined;
    const card = updateCard(target.id, person, old);
    let key: string;
    if (oldKey && old && previous === target) {
      key = oldKey;
      row.kind = old.excludeFromCounts !== card.excludeFromCounts || workbookFields.some((field) => old[field] !== card[field])
        ? "updated" : "unchanged";
    } else {
      row.kind = old ? "moved" : "added";
      let i = nextVacancy.get(target.id) ?? 0;
      while (i < target.slots) {
        const occupant = peopleBySlot[personKey(target.id, i)];
        if (!occupant || (!personHasAnyData(occupant) && !occupant.positionIndex)) break;
        i++;
      }
      if (i >= 2_000) throw new Error("У блоці «" + label(target) + "» не може бути понад 2 000 місць.");
      key = personKey(target.id, i);
      nextVacancy.set(target.id, i + 1);
    }
    if (row.kind !== "unchanged") peopleBySlot[key] = card;
    touchedKeys.push(key);
  }

  let data = current;
  if (crewChanges.size || entries.some(({ row }) => row.kind !== "unchanged")) {
    const all = additions.length ? sortBlocksByBcsOrder([...current.blocks, ...additions]) : current.blocks;
    const blocks = all.map((block) => {
      let slots = Math.max(block.slots, nextVacancy.get(block.id) ?? 0);
      // Trim only vacated tail slots. Retain local vacancies, ordering and keys.
      while (slots > 1 && departed.has(personKey(block.id, slots - 1)) && !peopleBySlot[personKey(block.id, slots - 1)]) slots--;
      const changes = crewChanges.get(block.id);
      if (changes) return { ...block, slots, ...changes };
      return slots === block.slots ? block : { ...block, slots };
    });
    if (blocks.length > 2_000 || totalSlots(blocks) > 20_000) {
      throw new Error("Після оновлення буде понад 2 000 блоків або 20 000 місць. Звільніть порожні місця.");
    }
    data = { ...current, blocks, peopleBySlot };
  }
  return { data, rows, touchedKeys, warnings: [...warnings] };
}
