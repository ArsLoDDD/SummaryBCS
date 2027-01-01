import { MAX_LOCATIONS, validLocationName } from "./bcsLocations";
import { validPaymentAliases } from "./paymentAliases";
import { editorPersonnelRows, normalizeEditorData, type BcsEditorData, type BcsPosition } from "./bcsEditorData";
import { crewFlightData, FLIGHT_DATA_LABELS, LEGACY_FLIGHT_STRING_FIELDS, validFlightAircraftList, type FlightPlanByBlock } from "./flightPlan";
import { FLIGHT_WEATHER_FIELDS } from "./flightWeather";
import { validCrewDate } from "./crewRegister";
import { restoreCrewBcsDays, type CrewBcsDays } from "./crewBcsDays";
import { serviceFields } from "./serviceHistory";
import { paymentBcsFingerprint, validPaymentBcsFingerprint } from "./paymentBcsLive";
import { validPaymentBcsAccounting, type PaymentBcsAccounting } from "./paymentBcsAccounting";
import { restoreAttendancePeriods, type AttendancePeriod } from "./attendancePeriods";
import { DEFAULT_BATTALION_HEADING, validBattalionHeading } from "./bcsSettings";
import { isConfiguredBattalionHeading, restoreDocumentRequisites, validDocumentRequisites, type DocumentRequisites } from "./documentRequisites";
import {
  BLOCK_TYPES, CREW_STATUSES, isCrewReadiness, isCrewStrip, STRUCTURE_TYPES, UAV_TYPES, defaultBlockName,
  isBattalionUnit, singletonKey, isSingletonBlockKind, isValidAttachedFrom, normalizeLegacyBlockName, reconcileBlocksForStructure,
  type BlockKind, type PersonInput, type StructureBlock, type StructureType,
} from "./structure";

export interface WorkspaceDraft {
  version: 1;
  unitName: string;
  battalionHeading?: string;
  battalionHeadingConfigured?: boolean;
  documentRequisites?: DocumentRequisites;
  reportDate: string;
  /** Absent in legacy drafts. Retain their chosen day on the first open. */
  followToday?: boolean;
  /** Absent is a legacy draft; null deliberately has no dated payroll binding. */
  paymentDataDate?: string | null;
  paymentDataFingerprint?: string;
  paymentAccounting?: PaymentBcsAccounting;
  structureType: StructureType;
  authorizedStrength: number;
  /** True when authorizedStrength was entered for the whole battalion.
   * Older battalion drafts stored the sum of included units instead. */
  battalionTotal?: boolean;
  blocks: StructureBlock[];
  peopleBySlot: Record<string, PersonInput>;
  positions?: BcsPosition[];
  housingLocations?: string[];
  positionByBlock?: Record<string, string>;
  importWarnings?: string[];
  commanderByBlock?: Record<string, string>;
  flightPlanByBlock?: FlightPlanByBlock;
  crewBcsDays?: CrewBcsDays;
}

export interface RestoredWorkspace {
  draft: WorkspaceDraft;
  data: BcsEditorData;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** One restore path for encrypted drafts and imported BCS files. Invalid drafts must never autosave defaults. */
export function restoreWorkspaceDraft(value: unknown): RestoredWorkspace | null {
  const raw = record(value);
  if (!raw || raw.version !== 1 || !Array.isArray(raw.blocks) || !raw.blocks.length || raw.blocks.length > 2_000) return null;
  if (typeof raw.unitName !== "string" || typeof raw.reportDate !== "string"
    || typeof raw.authorizedStrength !== "number" || !Number.isFinite(raw.authorizedStrength)) return null;
  if (raw.battalionTotal !== undefined && (raw.structureType !== "battalion" || typeof raw.battalionTotal !== "boolean")) return null;
  // A blank total is saved as zero while editing. Do not reject legacy sums
  // above the current limit before the operator can correct them.
  if (raw.battalionTotal && (!Number.isInteger(raw.authorizedStrength) || raw.authorizedStrength < 0 || raw.authorizedStrength > 20_000)) return null;
  if (raw.battalionHeading !== undefined && !validBattalionHeading(raw.battalionHeading)) return null;
  if (raw.battalionHeadingConfigured !== undefined && typeof raw.battalionHeadingConfigured !== "boolean") return null;
  if (raw.documentRequisites !== undefined && !validDocumentRequisites(raw.documentRequisites)) return null;
  if (raw.followToday !== undefined && typeof raw.followToday !== "boolean") return null;
  if (raw.paymentDataDate !== undefined && raw.paymentDataDate !== null
    && (typeof raw.paymentDataDate !== "string" || !validCrewDate(raw.paymentDataDate))) return null;
  if (raw.paymentDataFingerprint !== undefined && !validPaymentBcsFingerprint(raw.paymentDataFingerprint)) return null;
  if (raw.paymentAccounting !== undefined && !validPaymentBcsAccounting(raw.paymentAccounting)) return null;
  const knownKinds = new Set(BLOCK_TYPES.map((item) => item.value));
  const seenIds = new Set<string>();
  const battalionSettings = new Map<string, { disabled: boolean; strength: number }>();
  const blocks: StructureBlock[] = [];
  let slotsTotal = 0;
  for (const value of raw.blocks) {
    const block = record(value);
    if (!block || typeof block.id !== "string" || !block.id || seenIds.has(block.id)
      || typeof block.kind !== "string" || !knownKinds.has(block.kind as BlockKind)) return null;
    seenIds.add(block.id);
    const kind = block.kind as BlockKind;
    if (block.crewStrip != null && block.crewStrip !== "" && !isCrewStrip(block.crewStrip)) return null;
    if (block.readiness !== undefined && block.readiness !== null && block.readiness !== "" && !isCrewReadiness(block.readiness)) return null;
    const slots = typeof block.slots === "number" ? block.slots : 1;
    if (!Number.isInteger(slots) || slots < 1 || slots > 2_000) return null;
    slotsTotal += slots;
    if (slotsTotal > 20_000) return null;
    let battalion: Pick<StructureBlock, "battalionUnit" | "battalionDisabled" | "battalionStrength"> = {};
    if (raw.structureType === "battalion") {
      const parent = block.battalionUnit;
      if (!isBattalionUnit(parent)) return null;
      const strength = block.battalionStrength === undefined ? 0 : block.battalionStrength;
      const disabled = block.battalionDisabled === undefined ? false : block.battalionDisabled;
      if (typeof disabled !== "boolean" || typeof strength !== "number" || !Number.isInteger(strength) || strength < 0 || strength > 20_000) return null;
      const previous = battalionSettings.get(parent);
      if (previous && (previous.strength !== strength || previous.disabled !== disabled)) return null;
      battalionSettings.set(parent, { disabled, strength });
      battalion = { battalionUnit: parent, battalionDisabled: disabled, battalionStrength: strength };
    } else if (block.battalionUnit !== undefined || block.battalionDisabled !== undefined || block.battalionStrength !== undefined) return null;
    blocks.push({
      id: block.id, kind, ...battalion,
      ...(kind === "crew" && isCrewStrip(block.crewStrip) ? { crewStrip: block.crewStrip } : {}),
      ...(kind === "crew" && isCrewReadiness(block.readiness) ? { readiness: block.readiness } : {}),
      name: normalizeLegacyBlockName(kind, stringValue(block.name), battalion.battalionUnit) || defaultBlockName(kind),
      positionName: stringValue(block.positionName), slots,
      status: typeof block.status === "string" ? block.status : kind === "crew" ? CREW_STATUSES[0] : "",
      uavType: typeof block.uavType === "string" ? block.uavType : kind === "crew" ? UAV_TYPES[0] : "",
      bro: stringValue(block.bro), workSector: stringValue(block.workSector), uavName: stringValue(block.uavName),
      crewActual: typeof block.crewActual === "number" ? block.crewActual : kind === "crew" ? slots : 0,
    });
  }
  if (raw.housingLocations !== undefined && (!Array.isArray(raw.housingLocations)
    || raw.housingLocations.length > MAX_LOCATIONS || !raw.housingLocations.every(validLocationName))) return null;
  const people = record(raw.peopleBySlot);
  if (!people) return null;
  const peopleBySlot: Record<string, PersonInput> = {};
  for (const [key, value] of Object.entries(people)) {
    const person = record(value);
    if (!person) return null;
    if (["callsign", "phone", "positionIndex"].some((field) => person[field] !== undefined && typeof person[field] !== "string")) return null;
    if (person.excludeFromCounts !== undefined && typeof person.excludeFromCounts !== "boolean") return null;
    if (person.paymentAliases !== undefined && !validPaymentAliases(person.paymentAliases)) return null;
    if (person.attachedFrom !== undefined && !isValidAttachedFrom(person.attachedFrom)) return null;
    if (person.housingLocation !== undefined && !validLocationName(person.housingLocation)) return null;
    if (person.trainingLocation !== undefined && person.trainingLocation !== "unit" && person.trainingLocation !== "external") return null;
    if (person.attendanceHistoryFrom !== undefined && (typeof person.attendanceHistoryFrom !== "string" || !validCrewDate(person.attendanceHistoryFrom) || person.attendancePeriods === undefined)) return null;
    let attendancePeriods: AttendancePeriod[] | undefined;
    if (person.attendancePeriods !== undefined) {
      try { attendancePeriods = restoreAttendancePeriods(person.attendancePeriods); } catch { return null; }
      if (typeof person.attendanceHistoryFrom === "string" && attendancePeriods[0] && person.attendanceHistoryFrom > attendancePeriods[0].startDate) return null;
    }
    let service;
    try { service = serviceFields(person); } catch { return null; }
    peopleBySlot[key] = {
      ...service,
      ...(person.excludeFromCounts ? { excludeFromCounts: true } : {}),
      ...(person.housingLocation ? { housingLocation: person.housingLocation } : {}),
      ...(person.paymentAliases ? { paymentAliases: structuredClone(person.paymentAliases) } : {}),
      ...(typeof person.callsign === "string" ? { callsign: person.callsign } : {}),
      ...(typeof person.phone === "string" ? { phone: person.phone } : {}),
      ...(typeof person.positionIndex === "string" && person.positionIndex.trim() ? { positionIndex: person.positionIndex.trim() } : {}),
      ...(person.attachedFrom ? { attachedFrom: person.attachedFrom } : {}),
      ...(person.trainingLocation === "unit" || person.trainingLocation === "external" ? { trainingLocation: person.trainingLocation } : {}),
      ...(attendancePeriods !== undefined ? { attendancePeriods } : {}),
      ...(typeof person.attendanceHistoryFrom === "string" ? { attendanceHistoryFrom: person.attendanceHistoryFrom } : {}),
      blockId: stringValue(person.blockId), position: stringValue(person.position),
      rank: stringValue(person.rank), fullName: stringValue(person.fullName),
      duties: stringValue(person.duties), location: stringValue(person.location), note: stringValue(person.note),
    };
  }
  if (raw.positions !== undefined && (!Array.isArray(raw.positions) || raw.positions.some((value) => {
    const position = record(value);
    return !position || !["id", "name", "bro", "workSector"].every((key) => typeof position[key] === "string")
      || ["mgrs", "locality", "outskirts", "broUnit", "responsibilityUnit", "interactionUnit"].some((key) => position[key] !== undefined && typeof position[key] !== "string")
      || (position.broScope !== undefined && position.broScope !== "bro" && position.broScope !== "broStrip")
      || ["inBro", "isKsp"].some((key) => position[key] !== undefined && typeof position[key] !== "boolean");
  }))) return null;
  if (raw.positionByBlock !== undefined && !record(raw.positionByBlock)) return null;
  const structureType = STRUCTURE_TYPES.some((type) => type.value === raw.structureType)
    ? raw.structureType as StructureType : "company";
  const importWarnings = Array.isArray(raw.importWarnings)
    ? raw.importWarnings.filter((warning): warning is string => typeof warning === "string") : [];
  const seenSingletons = new Set<string>();
  // Reconciliation removes invalid management blocks and duplicate singletons.
  // Keep legacy records intact instead: the user can redistribute them explicitly.
  const preservedBlocks: StructureBlock[] = blocks.map((block, index) => {
    const incompatibleManagement = structureType === "platoon" && block.kind === "companyManagement";
    const duplicateSingleton = isSingletonBlockKind(block.kind) && seenSingletons.has(singletonKey(block));
    if (isSingletonBlockKind(block.kind)) seenSingletons.add(singletonKey(block));
    if (!incompatibleManagement && !duplicateSingleton) return block;
    const reason = incompatibleManagement ? "Управління роти у структурі взводу" : "Повторний одиничний блок";
    importWarnings.push(`${reason} «${block.name}» (блок ${index + 1}) збережено як «Не розподілені». Місця й людей збережено. Дані позиції залишилися в довіднику. Перевірте тип підрозділу у вкладці «Дані».`);
    return { ...block, kind: "unassigned" };
  });
  const data = normalizeEditorData(
    reconcileBlocksForStructure(structureType, preservedBlocks), peopleBySlot, raw.positions, raw.positionByBlock, raw.housingLocations,
  );
  if ((data.housingLocations?.length ?? 0) > MAX_LOCATIONS) return null;
  if (structureType === "battalion" && data.blocks.some((block) => !block.battalionUnit)) return null;
  // Reconciliation may reveal hidden legacy rows. Check before allocating row objects.
  if (data.blocks.length > 2_000 || data.blocks.some((block) => block.slots > 2_000)
    || data.blocks.reduce((count, block) => count + block.slots, 0) > 20_000) return null;
  const crewIds = new Set(data.blocks.filter((block) => block.kind === "crew").map((block) => block.id));
  const crewBcsDays = restoreCrewBcsDays(raw.crewBcsDays, crewIds);
  if (!crewBcsDays) return null;
  const commanderByBlock: Record<string, string> = {};
  if (raw.commanderByBlock !== undefined) {
    const selections = record(raw.commanderByBlock);
    if (!selections) return null;
    const personnel = new Map(editorPersonnelRows(data).map((row) => [row.key, row]));
    for (const [blockId, key] of Object.entries(selections)) {
      if (typeof key !== "string" || !crewIds.has(blockId)) return null;
      const row = personnel.get(key);
      if (row?.block.id !== blockId || !/[^\s\u0085]/u.test(row.person.fullName)) return null;
      commanderByBlock[blockId] = key;
    }
  }
  const flightPlanByBlock: FlightPlanByBlock = {};
  if (raw.flightPlanByBlock !== undefined) {
    const flights = record(raw.flightPlanByBlock);
    if (!flights) return null;
    for (const [id, value] of Object.entries(flights)) {
      const flight = record(value);
      if (!flight || typeof flight.included !== "boolean"
        || LEGACY_FLIGHT_STRING_FIELDS.some((key) => typeof flight[key] !== "string")
        || Object.keys(FLIGHT_DATA_LABELS).some((key) => flight[key] !== undefined && typeof flight[key] !== "string")) return null;
      if (["routePoints", "areaPoints"].some((key) => flight[key] !== undefined
        && (!Array.isArray(flight[key]) || flight[key].some((point: unknown) => typeof point !== "string")))) return null;
      if (flight.aircraft !== undefined && !validFlightAircraftList(flight.aircraft)) return null;
      if (flight.weatherValues !== undefined) {
        const weather = record(flight.weatherValues);
        if (!weather || FLIGHT_WEATHER_FIELDS.some(({ key }) => typeof weather[key] !== "string")) return null;
      }
      if (crewIds.has(id)) flightPlanByBlock[id] = crewFlightData(flight);
    }
  }
  const draft: WorkspaceDraft = {
    version: 1, unitName: raw.unitName, reportDate: raw.reportDate, structureType,
    ...(raw.battalionTotal === undefined ? {} : { battalionTotal: raw.battalionTotal }),
    ...(raw.followToday === undefined ? {} : { followToday: raw.followToday }),
    battalionHeading: typeof raw.battalionHeading === "string" ? raw.battalionHeading : DEFAULT_BATTALION_HEADING,
    battalionHeadingConfigured: isConfiguredBattalionHeading(raw.battalionHeading, raw.battalionHeadingConfigured),
    documentRequisites: restoreDocumentRequisites(raw.documentRequisites),
    paymentDataDate: raw.paymentDataDate === null ? null : typeof raw.paymentDataDate === "string" ? raw.paymentDataDate : validCrewDate(raw.reportDate) ? raw.reportDate : null,
    paymentDataFingerprint: raw.paymentDataFingerprint ?? paymentBcsFingerprint(data),
    ...(raw.paymentAccounting === undefined ? {} : { paymentAccounting: structuredClone(raw.paymentAccounting) }),
    authorizedStrength: raw.authorizedStrength, ...data, importWarnings, commanderByBlock, flightPlanByBlock,
    ...(Object.keys(crewBcsDays).length ? { crewBcsDays } : {}),
  };
  return { draft, data };
}
