import { BATTALION_UNITS, battalionNames } from "./battalion";
import { planBattalionMerge, type BattalionMergeRow } from "./battalionMerge";
import type { BcsEditorData } from "./bcsEditorData";
import { locationKey, MAX_LOCATIONS, normalizeLocations } from "./bcsLocations";
import { restoreWorkspaceDraft, type RestoredWorkspace, type WorkspaceDraft } from "./bcsWorkspaceDraft";
import { validCrewDate } from "./crewRegister";
import { reconcileCrewCommanders } from "./editorShared";
import { paymentBcsFingerprint } from "./paymentBcsLive";
import { rosterConflict, rosterIndex, rosterNameKey } from "./rosterIdentity";
import { recordServiceDay, serviceDayStatus } from "./serviceHistory";
import { LOCATIONS, isBattalionUnit, isSingletonBlockKind, personHasAnyData, singletonKey, type PersonInput, type StructureBlock } from "./structure";

export interface SummaryUnit { name: string; blockIds: string[]; battalionUnit?: string }
export interface ImportOptions {
  parents: string[];
  target?: string;
  approved?: ReadonlySet<string>;
  historyOnly?: boolean;
  enableUnits?: boolean;
}
export type WorkbookChange = BattalionMergeRow & { status?: string };
export interface WorkbookPreview {
  restored: RestoredWorkspace;
  rows: WorkbookChange[];
  warnings: string[];
  confirmed: number;
  skipped: string[];
  kept: string[];
  people: number;
  updated: boolean;
  disabled: string[];
  removed: number;
}

// Imported cards with a new exclusion need an explicit approval in the
// import dialog too. A previously approved flag follows its person, not a slot.
export function newCountExclusions(previous: BcsEditorData, next: BcsEditorData): string[] {
  const approved = new Set(Object.values(previous.peopleBySlot).filter((p) => p.excludeFromCounts)
    .map((p) => rosterNameKey(p.fullName)));
  return Object.values(next.peopleBySlot).filter((p) =>
    p.excludeFromCounts && p.fullName.trim() && !approved.has(rosterNameKey(p.fullName))).map((p) => p.fullName);
}

export function summaryGroups(raw: Record<string, unknown>): SummaryUnit[] {
  if (raw.summaryUnits === undefined) return [];
  const groups = raw.summaryUnits;
  if (raw.structureType !== "battalion" || !Array.isArray(groups) || !groups.length || groups.some((g) =>
    !g || typeof g.name !== "string" || !Array.isArray(g.blockIds) || !g.blockIds.length
      || g.blockIds.some((id: unknown) => typeof id !== "string"))) {
    throw new Error("Пошкоджено перелік підрозділів у зведеному БЧС.");
  }
  return groups;
}

export function suggestParent(name: string) {
  const normalized = (s: string) => s.replace(/\s+/gu, "").toUpperCase();
  return BATTALION_UNITS.find((u) => [u.name, u.legacyName].some((n) => n && normalized(name) === normalized(n)))?.id;
}

function mapSummary(raw: Record<string, unknown>, parents: string[]) {
  const sources = summaryGroups(raw);
  if (!sources.length) return raw;
  const byId = new Map<string, number>();
  const totals = new Map<string, number>();
  sources.forEach(({ blockIds }, index) => {
    const unit = parents[index];
    if (!isBattalionUnit(unit)) throw new Error("Укажіть основний підрозділ для кожної групи з Excel.");
    totals.set(unit, (totals.get(unit) ?? 0) + 1);
    for (const id of blockIds) {
      if (byId.has(id)) throw new Error("Один блок належить двом підрозділам файлу.");
      byId.set(id, index);
    }
  });
  if (!Array.isArray(raw.blocks) || raw.blocks.length !== byId.size) throw new Error("Кількість блоків у файлі не збігається.");
  const counts = new Map<string, number>();
  for (const block of raw.blocks as StructureBlock[]) {
    const key = singletonKey({ ...block, battalionUnit: parents[byId.get(block.id)!] });
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const blocks = raw.blocks.map((source: StructureBlock) => {
    const index = byId.get(source.id);
    if (index === undefined) throw new Error("Невідомий підрозділ у файлі.");
    const battalionUnit = parents[index];
    const block = { ...source, battalionUnit };
    if (totals.get(battalionUnit)! > 1) {
      // Do not guess the combined strength of two independently supplied subunits.
      block.battalionStrength = 0;
      if (isSingletonBlockKind(block.kind) && counts.get(singletonKey(block))! > 1) {
        // Give every colliding management block a stable, source-qualified name.
        block.name = sources[index].name + " · " + block.name;
        block.kind = "independent";
      }
    }
    return block;
  });
  return { ...raw, blocks };
}

type Workbook = RestoredWorkspace & { sourceNames?: Map<string, string>; hasHousingSheet?: boolean };

export function readWorkbook(raw: Record<string, unknown>, parents: string[] = [], current?: BcsEditorData): Workbook {
  const imported = restoreWorkspaceDraft({ ...mapSummary(raw, parents), importWarnings: raw.warnings });
  if (!imported || !validCrewDate(imported.draft.reportDate)) throw new Error("Не вдалося відновити структуру або дату імпортованого БЧС.");
  const conflict = rosterConflict(imported.data);
  if (conflict) throw new Error("Файл не імпортовано. " + conflict);
  const hasHousingSheet = raw.housingLocations !== undefined;
  // A direct company import replaces the roster. Legacy workbooks have no
  // information about housing, so keep local links by full name, never by slot.
  if (current && (current.housingLocations?.length || Object.values(current.peopleBySlot).some((p) => p.excludeFromCounts))) {
    const index = rosterIndex(current);
    for (const person of Object.values(imported.data.peopleBySlot)) {
      const key = index.byName.get(rosterNameKey(person.fullName));
      if (!key || index.duplicates.has(key)) continue;
      const prior = current.peopleBySlot[key];
      if (prior.excludeFromCounts) person.excludeFromCounts = true;
      // The locations sheet only contains counted people. An omission there
      // must not erase an excluded person's existing local assignment.
      if ((!hasHousingSheet || person.excludeFromCounts) && prior.housingLocation && !person.housingLocation) {
        person.housingLocation = prior.housingLocation;
      }
    }
    const retained = Object.values(imported.data.peopleBySlot).flatMap((p) => p.housingLocation ? [p.housingLocation] : []);
    const locations = normalizeLocations([...(hasHousingSheet ? imported.data.housingLocations ?? [] : current.housingLocations ?? []), ...retained]);
    if (locations.length > MAX_LOCATIONS) throw new Error("Після відновлення карток перевищено ліміт локацій.");
    if (locations.length) {
      imported.data.housingLocations = locations;
      imported.draft.housingLocations = locations;
    }
  }
  const sourceNames = new Map<string, string>();
  for (const group of summaryGroups(raw)) for (const id of group.blockIds) sourceNames.set(id, group.name);
  return { ...imported, sourceNames, hasHousingSheet };
}

// A single company file can refer to one of several management blocks previously
// imported under the same parent. Use the original label, never their row order.
function matchingBlocks(current: BcsEditorData, incoming: Workbook, currentDate: string, target?: string) {
  const key = (unit: string | undefined, name: string) => JSON.stringify([unit, rosterNameKey(name)]);
  const names = new Set(current.blocks.filter((b) => b.kind === "independent").map((b) => key(b.battalionUnit, b.name)));
  const blocks = incoming.data.blocks.map((block) => {
    // An earlier roster can correct personnel history, never the present-day strip or readiness.
    if ((block.readiness || block.crewStrip) && incoming.draft.reportDate < currentDate) {
      return { ...block, readiness: undefined, crewStrip: undefined };
    }
    if (!isSingletonBlockKind(block.kind)) return block;
    const name = (incoming.sourceNames?.get(block.id) ?? incoming.draft.unitName) + " · " + block.name;
    return names.has(key(target ?? block.battalionUnit, name)) ? { ...block, kind: "independent" as const, name } : block;
  });
  return { ...incoming.data, blocks };
}

function namedPeople(data: BcsEditorData) {
  const index = rosterIndex(data);
  const conflict = rosterConflict(data, index);
  if (conflict) throw new Error(conflict);
  return new Map(Array.from(index.byName, ([name, key]) => [name, { key, person: data.peopleBySlot[key] }]));
}

function carryCard(person: PersonInput, previous?: PersonInput) {
  if (!previous) return person;
  const card = { ...previous, ...person };
  for (const key of ["duties", "position", "rank", "location", "note"] as const) {
    if (!person[key].trim()) card[key] = previous[key];
  }
  return card;
}

export function planWorkbookImport(current: RestoredWorkspace, incoming: Workbook, options: ImportOptions): WorkbookPreview {
  const date = incoming.draft.reportDate;
  const existing = namedPeople(current.data);
  const file = namedPeople(incoming.data);
  if (!file.size) throw new Error("У файлі немає заповнених карток з ПІБ.");
  if (Object.values(incoming.data.peopleBySlot).some((p) => !p.fullName.trim() && personHasAnyData(p))) {
    throw new Error("У файлі є заповнені рядки без ПІБ. Уточніть їх перед імпортом.");
  }
  const useStructure = incoming.draft.structureType === "battalion";
  const inBattalion = current.draft.structureType === "battalion";
  const update = inBattalion && (!useStructure || existing.size > 0 || Object.values(current.data.peopleBySlot).some(personHasAnyData)
    || !!current.data.positions.length || current.data.blocks.some((b) => b.name !== battalionNames.get(b.battalionUnit ?? "") || b.slots !== 1));
  if (!inBattalion && !useStructure) throw new Error("Спочатку виберіть структуру батальйону.");
  if (update && !useStructure && !isBattalionUnit(options.target)) throw new Error("Виберіть основний підрозділ для оновлення.");
  const historyOnly = update && !!options.historyOnly;
  const rows: WorkbookChange[] = [];
  const warnings = [...(incoming.draft.importWarnings ?? [])];
  const skipped: string[] = [];
  const kept: string[] = [];
  let data = incoming.data;
  let keys: string[] = [];
  if (historyOnly) {
    data = current.data;
    for (const [id, { person }] of file) {
      const prior = existing.get(id);
      if (prior) keys.push(prior.key);
      else skipped.push(person.fullName);
    }
    if (!keys.length) throw new Error("У файлі не знайдено ПІБ з поточного батальйону.");
  } else if (update) {
    const parent = useStructure ? undefined : options.target;
    const incomingBlocks = matchingBlocks(current.data, incoming, current.draft.reportDate, parent);
    const plan = planBattalionMerge(current.data, incomingBlocks, parent, options.approved, options.enableUnits);
    data = plan.data;
    keys = plan.touchedKeys;
    rows.push(...plan.rows);
    warnings.push(...plan.warnings);
  } else {
    keys = Array.from(file.values(), (entry) => entry.key);
  }

  let confirmed = 0;
  const peopleBySlot = { ...data.peopleBySlot };
  const applyHousing = incoming.hasHousingSheet && !historyOnly && (!update || date >= current.draft.reportDate);
  const housingLocations = normalizeLocations([
    ...(update || !applyHousing ? current.data.housingLocations ?? [] : []),
    ...(applyHousing ? incoming.data.housingLocations ?? [] : []),
  ]);
  if (housingLocations.length > MAX_LOCATIONS) throw new Error(`Після об’єднання буде понад ${MAX_LOCATIONS} локацій.`);
  const housing = new Map(housingLocations.map((value) => [locationKey(value), value]));
  const disabled = new Set<string>();
  const preview = new Map(rows.map((row) => [rosterNameKey(row.name), row]));
  const parents = new Map(data.blocks.map((block) => [block.id, block]));
  for (const key of keys) {
    const card = peopleBySlot[key];
    const name = rosterNameKey(card.fullName);
    const previous = existing.get(name)?.person;
    const { location, housingLocation } = file.get(name)!.person;
    const block = parents.get(card.blockId)!;
    if (!historyOnly && block.battalionDisabled) disabled.add(block.battalionUnit!);
    let person = update ? card : carryCard(card, previous);
    if (!historyOnly && previous?.serviceHistory?.some((event) => event.location && (event.through ?? event.date) > date)) {
      throw new Error("Є новіші статуси. Для давнішого БЧС виберіть «Лише історія».");
    }
    if (!LOCATIONS.includes(location)) {
      skipped.push(person.fullName);
      if (previous) person = { ...person, location: previous.location };
    } else {
      const old = serviceDayStatus(person, date);
      if (old && old.source !== "import" && old.location !== location) {
        kept.push(person.fullName);
        if (!historyOnly) person = { ...person, location: old.location! };
      } else {
        person = recordServiceDay(person, date, location, "import");
        confirmed++;
      }
    }
    const change = preview.get(name);
    if (applyHousing && !(person.excludeFromCounts && !housingLocation && previous?.housingLocation)) {
      // An explicit sheet can also remove a previous assignment. Only apply
      // this to approved cards, leaving missing or conflicting people alone.
      const assignment = housingLocation ? housing.get(locationKey(housingLocation)) : undefined;
      person = { ...person };
      if (assignment) person.housingLocation = assignment;
      else delete person.housingLocation;
      if (change?.kind === "unchanged" && previous?.housingLocation !== assignment) change.kind = "updated";
    }
    if (change) {
      const status = serviceDayStatus(person, date)?.location;
      const prior = previous?.location;
      change.status = !status ? "Без підтвердженого статусу" : prior && prior !== status ? prior + " → " + status : status;
    }
    peopleBySlot[key] = person;
  }
  const blocks = options.enableUnits && disabled.size
    ? data.blocks.map((b) => disabled.has(b.battalionUnit!) ? { ...b, battalionDisabled: false } : b)
    : data.blocks;
  data = { ...data, blocks, peopleBySlot, ...(housingLocations.length ? { housingLocations } : {}) };
  const source = update ? current.draft : incoming.draft;
  const strength = inBattalion && current.draft.battalionTotal && current.draft.authorizedStrength > 0
    ? current.draft.authorizedStrength : useStructure && incoming.draft.battalionTotal ? incoming.draft.authorizedStrength : 0;
  if (useStructure && incoming.draft.battalionTotal && strength !== incoming.draft.authorizedStrength) {
    warnings.push(`У файлі штат ${incoming.draft.authorizedStrength}. Залишено штат батальйону з редактора (${strength}).`);
  }
  const reportDate = update && (historyOnly || current.draft.reportDate > date) ? current.draft.reportDate : date;
  const heading = current.draft.battalionHeadingConfigured ? current.draft : source;
  const draft: WorkspaceDraft = {
    ...source, ...data, structureType: "battalion", authorizedStrength: strength, battalionTotal: true,
    reportDate, followToday: reportDate === current.draft.reportDate ? current.draft.followToday : undefined,
    battalionHeading: heading.battalionHeading, battalionHeadingConfigured: heading.battalionHeadingConfigured,
    documentRequisites: current.draft.documentRequisites, paymentDataDate: reportDate, paymentDataFingerprint: paymentBcsFingerprint(data),
    commanderByBlock: update ? reconcileCrewCommanders(current.data, data, current.draft.commanderByBlock ?? {}) : {},
    importWarnings: warnings,
  };
  const removed = update ? 0 : Array.from(existing.keys()).filter((id) => !file.has(id)).length;
  return { restored: { data, draft }, rows, warnings, confirmed, skipped, kept, people: file.size,
    updated: update, disabled: [...disabled], removed };
}
