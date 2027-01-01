import battalionUnits from "./shared/battalion-units.json";
import bcsSchema from "./shared/bcs-schema.json";
import type { AttendancePeriod } from "./attendancePeriods";
import type { ServiceEvent } from "./serviceHistory";

export type StructureType = "battalion" | "company" | "platoon" | "independent" | "custom";
export type BlockKind =
  | "companyManagement"
  | "platoonManagement"
  | "crew"
  | "department"
  | "informationDepartment"
  | "independent"
  | "attached"
  | "operationalSubordination"
  | "temporary"
  | "temporaryActing"
  | "unassigned"
  | "custom";

export interface StructureBlock {
  /** Parent of this child in the battalion editor. Absent from ordinary rosters. */
  battalionUnit?: string;
  battalionDisabled?: boolean;
  battalionStrength?: number;
  id: string;
  kind: BlockKind;
  name: string;
  positionName: string;
  slots: number;
  status: string;
  crewStrip?: string;
  readiness?: "БГ" | "Не БГ";
  uavType: string;
  bro: string;
  workSector: string;
  uavName: string;
  crewActual: number;
}

export const ATTACHED_FROM_MAX_LENGTH = 250;

export function isValidAttachedFrom(value: unknown): value is string {
  return typeof value === "string" && value.length <= ATTACHED_FROM_MAX_LENGTH
    && !/[\p{Cc}\p{Cs}\u2028\u2029\ufffe\uffff]/u.test(value);
}

export interface PersonInput {
  /** Keep this card and its visible БЧС row, excluding it only from headcounts. */
  excludeFromCounts?: boolean;
  /** Local evidence of edits to the same card. Never part of the workbook. */
  paymentAliases?: import("./paymentAliases").PaymentAlias[];
  /** Local battalion record. Never included in the BCS spreadsheet. */
  staffSince?: string;
  territory?: string;
  serviceHistory?: ServiceEvent[];
  /** Parent unit, supplied only for a person attached from another unit. */
  attachedFrom?: string;
  callsign?: string;
  phone?: string;
  /** Standing assignment, independent of the daily BCS status. */
  housingLocation?: string;
  trainingLocation?: "unit" | "external";
  attendancePeriods?: AttendancePeriod[];
  attendanceHistoryFrom?: string;
  blockId: string;
  position: string;
  /** Editor-only sort key. Keep leading zeroes in the card and saved data. */
  positionIndex?: string;
  rank: string;
  fullName: string;
  duties: string;
  location: string;
  note: string;
}

export function isAttachedPerson(block: StructureBlock, person: PersonInput): boolean {
  return block.kind === "attached" || !!person.attachedFrom?.trim();
}

export function personnelCategory(block: StructureBlock, person: PersonInput) {
  if (isAttachedPerson(block, person)) return "attached";
  if (block.kind === "operationalSubordination") return "operational";
  if (block.kind === "temporary" || block.kind === "temporaryActing") return "temporary";
  return "regular";
}

export interface WorkspaceRequest {
  unitName: string;
  reportDate: string;
  structureType: StructureType;
  authorizedStrength: number;
  blocks: StructureBlock[];
  outputPath: string;
}

export interface EditorRequest extends WorkspaceRequest {
  housingLocations?: string[];
  people: PersonInput[];
}

export const STRUCTURE_TYPES: ReadonlyArray<{ value: StructureType; label: string }> = [
  { value: "company", label: "Рота" },
  { value: "platoon", label: "Взвод" },
  { value: "battalion", label: "Батальйон" },
];

export const BLOCK_TYPES: ReadonlyArray<{ value: BlockKind; label: string; shortLabel: string }> = [
  { value: "crew", label: "Екіпаж", shortLabel: "Екіпаж" },
  { value: "companyManagement", label: "Управління роти", shortLabel: "Управління роти" },
  { value: "platoonManagement", label: "Управління взводу", shortLabel: "Управління взводу" },
  { value: "department", label: "Відділення", shortLabel: "Відділення" },
  { value: "informationDepartment", label: "Відділення збору та обробки інформації", shortLabel: "Відділення інформації" },
  { value: "independent", label: "Окремий підрозділ", shortLabel: "Окремий" },
  { value: "custom", label: "Інші", shortLabel: "Інші" },
  { value: "attached", label: "Прикомандировані", shortLabel: "Прикомандировані" },
  { value: "operationalSubordination", label: "Оперативне підпорядкування", shortLabel: "Опер. підпорядкування" },
  { value: "temporary", label: "Тимчасово прибулі", shortLabel: "Тимчасові" },
  { value: "temporaryActing", label: "Тимчасові з ТВО", shortLabel: "Тимчасові з ТВО" },
  { value: "unassigned", label: "Не розподілені", shortLabel: "Не розподілені" },
];

export const QUICK_BLOCK_TYPES = BLOCK_TYPES.filter((item) =>
  item.value === "crew"
  || item.value === "companyManagement"
  || item.value === "platoonManagement"
  || item.value === "department"
  || item.value === "custom"
  || item.value === "attached"
  || item.value === "operationalSubordination"
  || item.value === "temporary"
  || item.value === "temporaryActing"
);

export function quickBlockTypesForStructure(structureType: StructureType) {
  if (structureType === "battalion") return BLOCK_TYPES.filter((item) => item.value !== "unassigned");
  return QUICK_BLOCK_TYPES.filter((item) => {
    if (structureType === "company") return item.value !== "companyManagement";
    if (structureType === "platoon") {
      return item.value !== "companyManagement" && item.value !== "platoonManagement";
    }
    return true;
  });
}

export const SINGLETON_BLOCK_KINDS: ReadonlyArray<BlockKind> = [
  "companyManagement",
  "platoonManagement",
  "custom",
];

export const CREW_STATUSES = ["Працюючий", "Формується", "Не активний"] as const;

export const CREW_STRIPS = bcsSchema.crewStrips;
export const CREW_STRIP_OPTIONS = [
  { value: "", label: "Не вказано" },
  ...CREW_STRIPS.map((value) => ({ value, label: value })),
];

export function isCrewStrip(value: unknown): value is string {
  return typeof value === "string" && CREW_STRIPS.includes(value);
}

export const CREW_READINESS_OPTIONS = [
  { value: "", label: "—" },
  { value: "БГ", label: "БГ" },
  { value: "Не БГ", label: "Не БГ" },
] as const;

export function isCrewReadiness(value: unknown): value is NonNullable<StructureBlock["readiness"]> {
  return value === "БГ" || value === "Не БГ";
}

export const UAV_TYPES = [
  "ФПВ",
  "ФПВ Перехоплювач",
  "Коптер",
  "Бомбер",
  "Літаковий Розвідувальний",
  "Літаковий Ударний",
  "НРК",
] as const;

export const LOCATIONS = bcsSchema.locations;
export const BCS_HEADERS = bcsSchema.headers;

export const RANKS = [
  "рекрут",
  "рядовий",
  "солдат",
  "старший солдат",
  "молодший сержант",
  "сержант",
  "старший сержант",
  "головний сержант",
  "штаб-сержант",
  "майстер-сержант",
  "старший майстер-сержант",
  "головний майстер-сержант",
  "молодший лейтенант",
  "лейтенант",
  "старший лейтенант",
  "капітан",
  "майор",
  "підполковник",
  "полковник",
] as const;

const DEFAULT_NAMES: Record<BlockKind, string> = {
  companyManagement: "Управління роти",
  platoonManagement: "Управління взводу",
  department: "Відділення",
  informationDepartment: "Відділення збору та обробки інформації",
  crew: "Екіпаж",
  independent: "Окремий підрозділ",
  attached: "Прикомандировані",
  operationalSubordination: "Оперативне підпорядкування",
  temporary: "Тимчасово прибулі",
  temporaryActing: "Тимчасові з ТВО",
  unassigned: "Не розподілені",
  custom: "Інші",
};

let nextBlockNumber = 1;

export function defaultBlockName(kind: BlockKind): string {
  return DEFAULT_NAMES[kind];
}

function uppercaseFirstLetter(value: string): string {
  return value.replace(/\p{L}/u, (letter) => letter.toLocaleUpperCase("uk-UA"));
}

export function formatBlockName(kind: BlockKind, value: string, parent?: string): string {
  if (parent && kind !== "crew") return value;
  return kind === "crew" ? value.toLocaleUpperCase("uk-UA") : uppercaseFirstLetter(value);
}

export function normalizeLegacyBlockName(kind: BlockKind, value: string, parent?: string): string {
  if (parent && kind === "independent") {
    const unit = battalionUnits.find(({ id }) => id === parent);
    if (unit?.legacyName === value) return unit.name;
  }
  if (parent) return formatBlockName(kind, value, parent);
  if (kind === "crew") return formatBlockName(kind, value);
  const letters = value.match(/\p{L}/gu) ?? [];
  const wasForcedUppercase = letters.length > 0
    && letters.every((letter) => letter === letter.toLocaleUpperCase("uk-UA"));
  return uppercaseFirstLetter(wasForcedUppercase ? value.toLocaleLowerCase("uk-UA") : value);
}

export function createBlock(kind: BlockKind): StructureBlock {
  const number = nextBlockNumber++;
  return {
    id: `block-${Date.now()}-${number}`,
    kind,
    name: formatBlockName(kind, defaultBlockName(kind)),
    positionName: "",
    slots: 1,
    status: kind === "crew" ? CREW_STATUSES[0] : "",
    uavType: kind === "crew" ? UAV_TYPES[0] : "",
    bro: "",
    workSector: "",
    uavName: "",
    crewActual: kind === "crew" ? 1 : 0,
  };
}

const battalionOrder = new Map(battalionUnits.map(({ id }, rank) => [id, rank]));

export function isBattalionUnit(id: unknown): id is string {
  return typeof id === "string" && battalionOrder.has(id);
}

export function createBattalionChild(parent: string, kind: BlockKind = "independent", sibling?: StructureBlock): StructureBlock {
  const unit = battalionUnits.find(({ id }) => id === parent);
  if (!unit || (sibling && sibling.battalionUnit !== parent)) throw new Error("Виберіть основний підрозділ.");
  return {
    ...createBlock(kind), battalionUnit: parent, battalionStrength: sibling?.battalionStrength ?? 0,
    battalionDisabled: sibling?.battalionDisabled ?? false,
    ...(!sibling && kind === "independent" ? { name: unit.name } : {}),
  };
}

export function createDefaultCompanyBlocks(): StructureBlock[] {
  return reconcileBlocksForStructure("company", []);
}

export function requiredManagementKind(structureType: StructureType): BlockKind | null {
  if (structureType === "company") return "companyManagement";
  if (structureType === "platoon") return "platoonManagement";
  return null;
}

export function isRequiredManagementBlock(structureType: StructureType, kind: BlockKind): boolean {
  return requiredManagementKind(structureType) === kind;
}

export function reconcileBlocksForStructure(
  structureType: StructureType,
  blocks: StructureBlock[],
): StructureBlock[] {
  let next = deduplicateSingletonBlocks(blocks);
  if (structureType === "battalion") {
    const present = new Set(next.map((block) => block.battalionUnit));
    // A workbook contains only included groups. Missing parents are available
    // for editing but must not be silently enabled when that file is reopened.
    const missing = battalionUnits.filter(({ id }) => !present.has(id)).map(({ id }) => ({
      ...createBattalionChild(id), battalionDisabled: blocks.length > 0,
    }));
    return sortBlocksByBcsOrder(withDefaultBlockNames([...next, ...missing]));
  }
  if (structureType === "platoon") {
    next = next.filter((block) => block.kind !== "companyManagement");
  }

  const requiredKind = requiredManagementKind(structureType);
  if (requiredKind && !next.some((block) => block.kind === requiredKind)) {
    next = [...next, createBlock(requiredKind)];
  }

  return sortBlocksByBcsOrder(withDefaultBlockNames(next));
}

const BLOCK_ORDER: Record<BlockKind, number> = {
  crew: 0,
  companyManagement: 1,
  platoonManagement: 2,
  department: 3,
  informationDepartment: 3,
  independent: 4,
  custom: 5,
  attached: 6,
  operationalSubordination: 7,
  temporary: 8,
  temporaryActing: 9,
  unassigned: 10,
};

export function sortBlocksByBcsOrder(blocks: StructureBlock[]): StructureBlock[] {
  return [...blocks].sort((left, right) => {
    // Stable parent grouping preserves the chosen order of battalion children
    // across edits, draft recovery and XLSX import. Flat rosters retain their layout.
    if (left.battalionUnit || right.battalionUnit) {
      return (battalionOrder.get(left.battalionUnit ?? "") ?? -1) - (battalionOrder.get(right.battalionUnit ?? "") ?? -1);
    }
    return BLOCK_ORDER[left.kind] - BLOCK_ORDER[right.kind];
  });
}

export function isSingletonBlockKind(kind: BlockKind): boolean {
  return SINGLETON_BLOCK_KINDS.includes(kind);
}

export function singletonKey(block: Pick<StructureBlock, "kind" | "battalionUnit">) {
  return `${block.battalionUnit ?? ""}:${block.kind}`;
}

export function deduplicateSingletonBlocks(blocks: StructureBlock[]): StructureBlock[] {
  const singletonIndexes = new Map<string, number>();
  const unique: StructureBlock[] = [];

  blocks.forEach((block) => {
    if (!isSingletonBlockKind(block.kind)) {
      unique.push(block);
      return;
    }

    const existingIndex = singletonIndexes.get(singletonKey(block));
    if (existingIndex === undefined) {
      singletonIndexes.set(singletonKey(block), unique.length);
      unique.push(block);
      return;
    }

    if (!unique[existingIndex].name.trim() && block.name.trim()) {
      unique[existingIndex] = block;
    }
  });

  return unique;
}

export function withDefaultBlockNames(blocks: StructureBlock[]): StructureBlock[] {
  return blocks.map((block) => ({
    ...block,
    name: block.name.trim() || defaultBlockName(block.kind),
  }));
}

export function totalSlots(blocks: StructureBlock[]): number {
  return blocks.reduce((total, block) => total + normalizedSlots(block.slots), 0);
}

export function normalizedSlots(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.trunc(value));
}

export function formatReportDateForExport(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value;
}

function capitalizeNamePart(value: string): string {
  return value
    .toLocaleLowerCase("uk-UA")
    .replace(/(^|[.‐‑‒–—―−-])(\p{L})/gu, (_, separator: string, letter: string) =>
      `${separator}${letter.toLocaleUpperCase("uk-UA")}`,
    );
}

export function formatFullName(value: string): string {
  let surnameSeen = false;
  return (value.match(/[^\s\u0085]+|[\s\u0085]+/gu) ?? []).map((part) => {
    if (/^[\s\u0085]+$/u.test(part)) return part;
    if (!surnameSeen) {
      surnameSeen = true;
      return part.toLocaleUpperCase("uk-UA");
    }
    return capitalizeNamePart(part);
  }).join("");
}

export function personKey(blockId: string, index: number): string {
  return `${blockId}:${index}`;
}

export function emptyPerson(blockId: string): PersonInput {
  return {
    blockId,
    position: "",
    rank: "",
    fullName: "",
    duties: "",
    location: "",
    note: "",
  };
}

function hasMeaningfulText(value: string): boolean {
  return /[^\s\u0085]/u.test(value);
}

export function personHasAnyData(person: PersonInput): boolean {
  return Boolean(person.excludeFromCounts || person.staffSince || person.territory || person.serviceHistory?.length
    || person.trainingLocation || person.attendanceHistoryFrom || person.attendancePeriods?.length) || [
    person.housingLocation ?? "",
    person.callsign ?? "",
    person.phone ?? "",
    person.attachedFrom ?? "",
    person.position,
    person.rank,
    person.fullName,
    person.duties,
    person.location,
    person.note,
  ].some(hasMeaningfulText);
}

export function missingRequiredPersonFields(person: PersonInput): string[] {
  const missing: string[] = [];
  if (!hasMeaningfulText(person.rank)) missing.push("Звання");
  if (!hasMeaningfulText(person.fullName)) missing.push("П.І.Б.");
  if (!hasMeaningfulText(person.location)) missing.push("Де знаходиться");
  else if (!LOCATIONS.includes(person.location)) missing.push("Де знаходиться (оберіть зі списку)");
  return missing;
}

const positionOrder = new Intl.Collator("uk-UA", { numeric: true, sensitivity: "base" });

export function comparePositionIndices(a = "", b = ""): number {
  if (!a || !b) return Number(!a) - Number(!b);
  return positionOrder.compare(a, b);
}

/** Sort a view of the slots, never their keys. Equal indices retain manual order. */
export function orderedPersonSlots(block: StructureBlock, peopleBySlot: Record<string, PersonInput>): number[] {
  const indices: string[] = [];
  const slots = Array.from({ length: normalizedSlots(block.slots) }, (_, index) => {
    const person = peopleBySlot[personKey(block.id, index)];
    if (person?.positionIndex && personHasAnyData(person)) indices[index] = person.positionIndex.trim();
    return index;
  });
  return indices.length ? slots.sort((a, b) => comparePositionIndices(indices[a], indices[b])) : slots;
}

export function peopleForExport(
  blocks: StructureBlock[],
  peopleBySlot: Record<string, PersonInput>,
): PersonInput[] {
  return blocks.flatMap((block) =>
    orderedPersonSlots(block, peopleBySlot).map((index) => {
      const person = peopleBySlot[personKey(block.id, index)] ?? emptyPerson(block.id);
      if (person.paymentAliases === undefined && person.positionIndex === undefined && person.staffSince === undefined
        && person.territory === undefined && person.serviceHistory === undefined) return person;
      const exported = { ...person };
      delete exported.paymentAliases;
      delete exported.positionIndex;
      delete exported.staffSince;
      delete exported.territory;
      delete exported.serviceHistory;
      return exported;
    }),
  );
}

export function validateWorkspace(
  unitName: string,
  reportDate: string,
  structureType: StructureType,
  authorizedStrength: number,
  blocks: StructureBlock[],
): string {
  if (!unitName.trim()) return "Вкажіть назву підрозділу.";
  if (!reportDate) return "Вкажіть дату БЧС.";
  if (structureType === "battalion" && !blocks.length) return "Додайте хоча б одну людину до ввімкненого підрозділу.";
  if (!Number.isInteger(authorizedStrength) || authorizedStrength < 1 || authorizedStrength > 20_000) {
    return "Кількість за штатом має бути цілим числом від 1 до 20 000.";
  }
  if (blocks.length === 0) return "Додайте хоча б один блок структури.";
  const requiredKind = requiredManagementKind(structureType);
  if (requiredKind && blocks.filter((block) => block.kind === requiredKind).length !== 1) {
    return structureType === "company"
      ? "Структура роти повинна містити одне управління роти."
      : "Структура взводу повинна містити одне управління взводу.";
  }
  if (structureType === "platoon" && blocks.some((block) => block.kind === "companyManagement")) {
    return "У структурі взводу не може бути управління роти.";
  }
  const unnamedBlockIndex = blocks.findIndex((block) => !block.name.trim());
  if (unnamedBlockIndex >= 0) {
    const block = blocks[unnamedBlockIndex];
    return `Вкажіть назву блоку №${unnamedBlockIndex + 1} (${defaultBlockName(block.kind)}).`;
  }
  if (blocks.length > 2_000) return "У структурі може бути не більше 2 000 блоків.";
  if (blocks.some((block) => !Number.isInteger(block.slots) || block.slots < 1 || block.slots > 2_000)) {
    return "У кожному блоці має бути від 1 до 2 000 місць.";
  }
  if (totalSlots(blocks) > 20_000) {
    return "Загальна кількість рядків у структурі не може перевищувати 20 000.";
  }
  if (blocks.some((block) => block.kind === "crew" && !CREW_STATUSES.some((status) => status === block.status))) {
    return "Оберіть статус для кожного екіпажу.";
  }
  if (blocks.some((block) => block.kind === "crew" && !UAV_TYPES.some((type) => type === block.uavType))) {
    return "Оберіть тип БпАК для кожного екіпажу.";
  }
  if (blocks.some((block) => block.kind === "crew"
    && (!Number.isInteger(block.crewActual) || block.crewActual < 0 || block.crewActual > 2_000))) {
    return "Фактична кількість осіб у кожному екіпажі має бути цілим числом від 0 до 2 000.";
  }
  const singletons = new Set<string>();
  for (const block of blocks) {
    if (structureType === "battalion" && !isBattalionUnit(block.battalionUnit)) return "Для кожного блоку оберіть основний підрозділ.";
    if (!isSingletonBlockKind(block.kind)) continue;
    const key = singletonKey(block);
    if (singletons.has(key)) return "Управління роти, управління взводу та блок «Інші» можна додати лише по одному.";
    singletons.add(key);
  }
  return "";
}
