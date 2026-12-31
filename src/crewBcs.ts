import { isCrewStrip, type StructureType } from "./structure";
import { battalionNames } from "./battalion";
import type { BcsEditorData } from "./bcsEditorData";
import { safeFilePart } from "./bcsFileName";
import { displayCrewDate, validCrewDate } from "./crewRegister";
import type { CrewBcsDay } from "./crewBcsDays";
import { personnelByBlock } from "./editorShared";
import { crewFlightData, flightAreaText, flightPlanMembers, flightPlanRankAndName, type FlightPlanByBlock } from "./flightPlan";

export const CREW_BCS_HEADERS = [
  "Підрозділ", "Тип БпЛА", "Координати", "Позиція", "Боєготовність позиції", "Екіпаж",
  "Бойове чергування екіпажу", "Засіб", "Готовність до виконання завдань", "БРО піхотного батальйону",
  "Район", "Напрямок роботи", "Примітки",
];
export const COMPACT_CREW_HEADERS = [
  "Підрозділ", "Тип БпЛА", "Екіпаж", "Готовність до виконання завдань", "Засіб", "Примітки",
];

export interface CrewBcsSource {
  unitName: string;
  seniorUnitShortName?: string;
  battalionShortName?: string;
  regimentShortName?: string;
  structureType?: StructureType;
  reportDate: string;
  data: BcsEditorData;
  flightPlanByBlock?: FlightPlanByBlock;
  day?: CrewBcsDay;
  withPersonnel?: boolean;
}
interface Merge { first: number; last: number; col: number }
interface Total { label: string; count: number; crewLabel: string; crewCount: number }
export interface CrewSection {
  title: string;
  compact: boolean;
  rows: string[][];
  /** Parallel to rows so that merged ranges and totals always count crews. */
  personnel?: string[][];
  merges: Merge[];
  totals: Total[];
}

function key(value: string) {
  return value.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk-UA");
}

// The crew card supplies the type for each model, including legacy names.
// Some cards already have the type in parentheses. Normalize before deduplicating.
function aircraftText(names: string[], type: string) {
  const labels = new Map<string, string>();
  for (const raw of names) {
    for (const line of raw.split(/[\r\n]+/u)) {
      const name = line.trim();
      if (!name) continue;
      const suffix = /\(([^()]*)\)$/u.exec(name);
      const base = type && suffix && key(suffix[1]) === key(type) ? name.slice(0, suffix.index).trimEnd() : name;
      if (!base || labels.has(key(base))) continue;
      labels.set(key(base), type ? base + " (" + type + ")" : base);
    }
  }
  return [...labels.values()].join("\n");
}

// A legacy label can contain parentheses in either name. Only unwrap a
// recognized parent/child pair, keeping descriptors like "Група (нічна)".
const mainUnits = new Set([...battalionNames.values()].map(key));
export function crewUnitParts(text: string, knownParent = "") {
  const value = text.trim().replace(/\s+/gu, " ");
  if (value.endsWith(")")) {
    let depth = 1;
    for (let i = value.length - 2; i > 0; i--) {
      if (value[i] === ")") depth++;
      if (value[i] !== "(" || --depth !== 0) continue;
      const parent = value.slice(0, i).trim();
      const unit = value.slice(i + 1, -1).trim();
      if (parent && unit && value[i - 1] === " ") {
        const recognized = key(parent) === key(knownParent) || mainUnits.has(key(unit))
          || /(?:^|\s)(?:ббпс|ббпак|батальйон|б-н|оббпс|оббпак)$/iu.test(parent)
          || /^\d+\s+(?:рота|група|взвод|рубак)$/iu.test(unit);
        return { parent, unit, recognized };
      }
      break;
    }
  }
  return { parent: "", unit: value, recognized: false };
}

export function crewBcsFooter(battalion: string, regiment: string, sections: CrewSection[]) {
  const count = sections.reduce((total, section) => total + section.rows.length, 0);
  return ["ЗАГАЛЬНА КІЛЬКІСТЬ ЕКІПАЖІВ", battalion.trim(), regiment.trim(), "-", String(count)]
    .filter(Boolean).join(" ").replace(/\s+/gu, " ");
}

function editorUnit(source: CrewBcsSource) {
  const parts = crewUnitParts(source.unitName, source.seniorUnitShortName);
  return parts.recognized ? parts.unit : source.unitName.trim();
}

export function crewBcsName(unit: string, date: string) {
  return "БЧС Екіпажі " + safeFilePart(unit) + " " + displayCrewDate(date) + ".xlsx";
}

// Names and abbreviated ranks are opt-in. Never send callsigns or serials.
export function crewBcsEntries(source: CrewBcsSource) {
  const { data, flightPlanByBlock } = source;
  const people = source.withPersonnel ? personnelByBlock(data) : null;
  const unitName = editorUnit(source);
  const positions = new Map(data.positions.map((position) => [position.id, position]));
  const blocks = data.blocks.filter((b) => b.kind === "crew" && !b.battalionDisabled);
  const working = new Set(blocks.filter((b) => b.status === "Працюючий").map((b) => b.id));
  const pairs = new Map<string, { partner: string; time: string }>();
  for (const { first, second, time } of source.day?.rotations ?? []) {
    // Do not leave a one-sided rotation when a crew is removed or becomes inactive.
    if (!working.has(first) || !working.has(second)) continue;
    pairs.set(first, { partner: second, time });
    pairs.set(second, { partner: first, time });
  }
  return blocks.map((block) => {
    const position = positions.get(data.positionByBlock[block.id]);
    const flight = crewFlightData(flightPlanByBlock?.[block.id], block.status === "Працюючий");
    const aircraft = flight.aircraft === undefined ? [block.uavName] : flight.aircraft.map((item) => item.name);
    const type = block.uavType.trim();
    const sector = isCrewStrip(block.crewStrip) ? block.crewStrip : "";
    const unit = (block.battalionUnit ? battalionNames.get(block.battalionUnit) : unitName)?.trim() ?? "";
    const positionName = (position?.name ?? block.positionName).trim();
    const coordinates = position?.mgrs?.trim() ?? "";
    const rotation = pairs.get(block.id);
    const note = source.day?.notes[block.id];
    return {
      id: block.id, name: block.name.trim(), unit, unitLabel: unit, type,
      ...(people ? { personnel: flightPlanMembers(people.get(block.id) ?? []).map(flightPlanRankAndName) } : {}),
      sector, positionName, coordinates, positionId: positionName || coordinates ? position?.id ?? "" : "",
      aircraft: aircraftText(aircraft, type),
      bro: position?.broUnit?.trim() || (position?.bro ?? block.bro).trim(),
      area: position?.locality?.trim() ?? "", direction: flightAreaText(flight),
      included: flight.included, compact: !working.has(block.id), status: block.status,
      readiness: block.readiness === "БГ" ? "Боєготовий" : block.readiness === "Не БГ" ? "Небоєготовий" : "",
      duty: rotation ? "Ротація " + rotation.time : flight.included ? "БЧ" : "Відпочинок після БЧ",
      rotation, note: typeof note === "string" ? note : "",
    };
  });
}

export type CrewEntry = ReturnType<typeof crewBcsEntries>[number];

// These are the displayed cells and grouping keys shared with imported XLSX rows.
export type CrewSectionEntry = Pick<CrewEntry,
  "id" | "unit" | "unitLabel" | "name" | "type" | "sector" | "positionId" | "coordinates" | "positionName" |
  "aircraft" | "bro" | "area" | "direction" | "compact" | "readiness" | "duty" | "note" | "personnel">;

function mergeRuns(items: CrewSectionEntry[], cols: number[], identity: (entry: CrewSectionEntry) => string) {
  const merges: Merge[] = [];
  for (let first = 0; first < items.length;) {
    const value = identity(items[first]);
    let last = first;
    while (value && last + 1 < items.length && identity(items[last + 1]) === value) last++;
    if (last > first) for (const col of cols) merges.push({ first, last, col });
    first = last + 1;
  }
  return merges;
}

export function crewBcsIssue(source: CrewBcsSource, entries: CrewEntry[]): string {
  if (!source.unitName.trim()) return "Заповніть назву підрозділу в БЧС ОС.";
  if ([...source.unitName.trim()].length > 250) return "Скоротіть назву підрозділу до 250 символів.";
  if (!validCrewDate(source.reportDate)) return "Виберіть дату БЧС.";
  if (!entries.length) return "Немає екіпажів для експорту.";
  if (entries.some((entry) => !entry.name || !entry.unit)) return "Заповніть назви екіпажів та підрозділів у «Даних».";
  return "";
}

// A position is ready if any assigned working crew is ready. Missing
// selections in old drafts are unknown, never a silent "Не БГ".
export function readinessByPosition(items: CrewSectionEntry[]) {
  const statuses = new Map<string, string>();
  for (const { positionId: id, readiness } of items) {
    if (!id || statuses.get(id) === "Боєздатна") continue;
    if (readiness === "Боєготовий") statuses.set(id, "Боєздатна");
    else if (readiness !== "Небоєготовий" || statuses.get(id) === "") statuses.set(id, "");
    else statuses.set(id, "Небоєздатна");
  }
  return statuses;
}

function section(title: string, items: CrewSectionEntry[], compact: boolean): CrewSection {
  const positions = readinessByPosition(items);
  const rows = items.map((e) => compact
    ? [e.unitLabel, e.type, e.name, e.readiness, e.aircraft, e.note]
    : [e.unitLabel, e.type, e.coordinates, e.positionName, positions.get(e.positionId) ?? "", e.name,
       e.duty, e.aircraft, e.readiness, e.bro, e.area, e.direction, e.note]);
  const merges = [
    ...mergeRuns(items, [0], (e) => e.unit),
    ...mergeRuns(items, [1], (e) => JSON.stringify([e.unit, e.type])),
    ...(compact ? [] : mergeRuns(items, [2, 3, 4], (e) => e.positionId)),
  ];
  // Excel only stores the value in the top-left cell of a merged region.
  for (const { first, last, col } of merges) {
    for (let row = first + 1; row <= last; row++) rows[row][col] = "";
  }
  const count = (status: string) => [...positions.values()].filter((s) => s === status).length;
  const crewCount = (status: string) => items.filter((e) => e.readiness === status).length;
  const totals = compact ? [
    { label: "", count: 0, crewLabel: "Всього екіпажів", crewCount: items.length },
    { label: "", count: 0, crewLabel: "Небоєготові", crewCount: crewCount("Небоєготовий") },
  ] : [
    { label: "Всього позицій", count: positions.size, crewLabel: "Всього екіпажів", crewCount: items.length },
    { label: "Боєздатні", count: count("Боєздатна"), crewLabel: "Боєготові", crewCount: crewCount("Боєготовий") },
    { label: "Небоєздатні", count: count("Небоєздатна"), crewLabel: "Небоєготові", crewCount: crewCount("Небоєготовий") },
  ];
  return { title, compact, rows, merges, totals,
    ...(items.some((e) => e.personnel) ? { personnel: items.map((e) => e.personnel ?? []) } : {}) };
}

// The status selects the layout. The flight-plan flag only selects the duty.
// Keep the first appearance order of sectors, grouping rows by linked ID.
export function groupCrewBcs<T extends CrewSectionEntry>(entries: T[]) {
  const sectors = new Map<string, Map<string, T[]>>();
  const other: T[] = [];
  for (const entry of entries) {
    if (entry.compact) {
      other.push(entry);
      continue;
    }
    const sector = key(entry.sector);
    if (!sectors.has(sector)) sectors.set(sector, new Map());
    const positions = sectors.get(sector)!;
    const id = entry.positionId ? "p:" + entry.positionId : "c:" + entry.id;
    if (!positions.has(id)) positions.set(id, []);
    positions.get(id)!.push(entry);
  }
  const groups = Array.from(sectors.values(), (positions) => [...positions.values()].flat());
  if (other.length) groups.push(other);
  const sections = groups.map((items) => {
    const { compact, sector } = items[0];
    const title = compact ? "Екіпажі, що формуються, та неактивні екіпажі" : sector ? "Смуга " + sector : "Смугу не вказано";
    return section(title, items, compact);
  });
  return { groups, sections };
}

export function crewBcsModel(source: CrewBcsSource, filter = "") {
  const entries = crewBcsEntries(source);
  const units = [...new Set(entries.map((e) => e.unit))];
  // If the selected unit was disabled, never expand its export to the whole battalion.
  const visible = filter ? entries.filter((e) => e.unit === filter) : entries;
  const { groups, sections } = groupCrewBcs(visible);
  const unitName = filter || (units.length > 1 ? "Усі підрозділи" : units[0] ?? editorUnit(source));
  const issue = crewBcsIssue({ ...source, unitName }, visible);
  const main = visible.filter((entry) => !entry.compact);
  const isBattalion = source.structureType === "battalion" || source.data.blocks.some((b) => b.battalionUnit);
  const senior = source.seniorUnitShortName?.trim() ?? "";
  const parts = crewUnitParts(source.unitName, senior);
  const battalion = source.battalionShortName?.trim() || (isBattalion ? source.unitName.trim()
    : parts.recognized ? parts.parent : source.structureType === "platoon" ? "" : senior);
  const regiment = source.regimentShortName?.trim() || (isBattalion ? senior : "");
  return {
    entries: visible, groups, sections, issue, unitName, units, filter,
    withPersonnel: !!source.withPersonnel,
    footerLabel: crewBcsFooter(battalion, regiment, sections),
    missingFooterNames: !battalion || !regiment,
    working: entries.filter((entry) => !entry.compact),
    positions: new Set(main.map((e) => e.positionId).filter(Boolean)).size,
    planned: main.filter((e) => e.included).length,
    active: main.length,
    missingReadiness: visible.filter((e) => !e.readiness).length,
    missing: main.filter((e) => !e.sector || !e.positionName || !e.coordinates || !e.area || !e.direction || !e.aircraft || !e.bro || !e.type).length,
  };
}

export type CrewBcsModel = ReturnType<typeof crewBcsModel>;
