import { editorPersonnelRows, editorPositionInBro, isEditorKsp, saveEditorPosition, setEditorBlockPosition, updateEditorBlock, type BcsEditorData, type BcsPosition } from "./bcsEditorData";
import { crewFlightData, flightAreaText, validFlightAircraftList, type CrewFlightData, type FlightPlanByBlock } from "./flightPlan";
import { createPbdCrew, createPbdMember, createPbdStartingPosition, createPbdUav, type PbdCrew, type PbdStartingPosition } from "./pbdStructured";
import { UAV_TYPES, type StructureBlock } from "./structure";

export interface PbdReferenceCompletion {
  crewId?: string;
  positionId?: string;
  crew?: Partial<Pick<StructureBlock, "name" | "uavName">>;
  position?: Partial<Pick<BcsPosition, "name" | "mgrs" | "locality" | "outskirts" | "broUnit" | "responsibilityUnit" | "interactionUnit">>;
  flight?: Partial<Pick<CrewFlightData, "boardNumber" | "area" | "task">>;
}
export interface PbdReferenceState { data: BcsEditorData; flightPlanByBlock: FlightPlanByBlock }
export interface PbdReferenceEdit {
  expected: string;
  crewId?: string;
  position?: BcsPosition;
  createPosition?: boolean;
  crew?: Partial<Pick<StructureBlock, "name" | "uavName" | "uavType">>;
  flight?: Partial<Pick<CrewFlightData, "boardNumber" | "area" | "task" | "aircraft">>;
}
export interface PbdReferenceEditResult extends PbdReferenceState { positionId?: string; crewId?: string }
export type PbdMissingCrewKey = "crewName" | "uavName" | "positionName" | "mgrs" | "locality" | "boardNumber" | "area" | "task" | "broUnit" | "responsibilityUnit" | "interactionUnit";
const canonical = (value: string) => value.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk");
const clean = (value: string | undefined) => value?.trim() ?? "";

/** A strip is a view of the existing work sector, never a new freehand dictionary. */
export function pbdWorkSectors(data: BcsEditorData): string[] {
  const sectors = new Map<string, string>();
  for (const sector of [...data.positions.map((position) => position.workSector), ...data.blocks.map((block) => block.workSector)]) {
    const key = canonical(sector);
    if (key && !sectors.has(key)) sectors.set(key, sector.trim());
  }
  return [...sectors.values()].sort((left, right) => left.localeCompare(right, "uk"));
}
export function pbdPositionsInSector(data: BcsEditorData, sector: string): BcsPosition[] {
  const key = canonical(sector);
  return data.positions.filter((position) => !isEditorKsp(position) && (!key || canonical(position.workSector) === key));
}
function crewPosition(data: BcsEditorData, crewId: string, positionId?: string): BcsPosition | undefined {
  const linked = data.positionByBlock[crewId];
  if (linked && positionId && linked !== positionId) throw new Error("За екіпажем уже закріплена інша позиція. Змініть її у вкладці «Дані».");
  return data.positions.find((position) => position.id === (linked || positionId));
}
export function pbdReferencePosition(data: BcsEditorData, positionId: string, flightPlanByBlock?: FlightPlanByBlock): PbdStartingPosition | null {
  const position = data.positions.find((item) => item.id === positionId);
  if (!position) return null;
  const names = [...new Set(data.blocks.filter((block) => block.kind === "crew" && data.positionByBlock[block.id] === positionId).flatMap((block) => {
    const aircraft = flightPlanByBlock?.[block.id]?.aircraft;
    return aircraft === undefined ? [block.uavName.trim()] : aircraft.map((item) => item.name.trim());
  }).filter(Boolean))];
  return { ...createPbdStartingPosition(), sourcePositionId: position.id, inBro: editorPositionInBro(position), positionName: position.name, mgrs: position.mgrs ?? "", locality: position.locality ?? "", uavName: names.join(", ") };
}
/** Copy canonical facts once on selection; report inclusion/periods belong only to PBD. */
export function pbdReferenceCrew(data: BcsEditorData, flightPlanByBlock: FlightPlanByBlock | undefined, crewId: string, date: string, unitName: string, positionId?: string): PbdCrew | null {
  const block = data.blocks.find((item) => item.kind === "crew" && item.id === crewId);
  if (!block) return null;
  const position = crewPosition(data, crewId, positionId);
  const flight = crewFlightData(flightPlanByBlock?.[crewId]);
  const crew = createPbdCrew(unitName);
  crew.sourceCrewId = block.id;
  if (position) crew.sourcePositionId = position.id;
  crew.crewName = block.name;
  crew.uavKind = block.uavType;
  crew.battleOrder = position?.bro ?? block.bro;
  crew.inBro = position ? editorPositionInBro(position) : false;
  if (position) {
    if (crew.inBro || position.broScope !== undefined) crew.broScope = position.broScope ?? "bro";
    for (const field of ["broUnit", "responsibilityUnit", "interactionUnit"] as const) if (position[field] !== undefined) crew[field] = position[field];
  }
  crew.positionName = position?.name ?? block.positionName;
  crew.mgrs = position?.mgrs ?? "";
  crew.locality = position?.locality ?? "";
  crew.task = flight.task;
  if (/розвід|recon/iu.test(flight.task)) crew.dutyTask = "recon";
  crew.taskArea = flightAreaText(flight);
  crew.uavs = flight.aircraft === undefined
    ? block.uavName.trim() ? [{ ...createPbdUav(), name: block.uavName, serialNumber: flight.boardNumber }] : []
    : flight.aircraft.filter((aircraft) => aircraft.name.trim() || aircraft.serialNumbers.some((serial) => serial.trim())).map((aircraft) => ({ id: aircraft.id, name: aircraft.name, serialNumber: aircraft.serialNumbers.map((serial) => serial.trim()).filter(Boolean).join("; ") }));
  // Data has named membership rows, not a separate identity list behind the
  // numerical crewActual counter. Never guess which first N people are present.
  crew.members = editorPersonnelRows(data).filter((row) => row.block.id === crewId && row.person.fullName.trim()).map((row) => ({
    ...createPbdMember({ id: row.key + "|" + row.person.fullName.trim(), fullName: row.person.fullName, rank: row.person.rank, position: row.person.position, callsign: row.person.callsign ?? "", unitName: row.block.name, category: "regular" }, date), included: true,
  }));
  return crew;
}
export function pbdMissingCrewFields(data: BcsEditorData, flightPlanByBlock: FlightPlanByBlock | undefined, crewId: string, positionId?: string): { key: PbdMissingCrewKey; label: string }[] {
  const block = data.blocks.find((item) => item.id === crewId && item.kind === "crew");
  if (!block) return [];
  const position = crewPosition(data, crewId, positionId);
  const flight = crewFlightData(flightPlanByBlock?.[crewId]);
  const result: { key: PbdMissingCrewKey; label: string }[] = [];
  if (!block.name.trim()) result.push({ key: "crewName", label: "Назва екіпажу" });
  if (flight.aircraft === undefined && !block.uavName.trim()) result.push({ key: "uavName", label: "Назва БпАК" });
  if (position) {
    if (!position.name.trim()) result.push({ key: "positionName", label: "Назва позиції" });
    if (!clean(position.mgrs)) result.push({ key: "mgrs", label: "Координати позиції MGRS" });
    if (!clean(position.locality)) result.push({ key: "locality", label: "Район / населений пункт позиції" });
    if (editorPositionInBro(position)) {
      if (!clean(position.broUnit)) result.push({ key: "broUnit", label: "Підрозділ БРО" });
      if (!clean(position.interactionUnit)) result.push({ key: "interactionUnit", label: "Підрозділ оперативної взаємодії" });
    }
  }
  if (flight.aircraft === undefined && !flight.boardNumber.trim()) result.push({ key: "boardNumber", label: "Серійний номер БпАК (за наявності)" });
  if (!flightAreaText(flight)) result.push({ key: "area", label: "Район виконання завдання" });
  if (!flight.task.trim()) result.push({ key: "task", label: "Завдання / характер чергування" });
  return result;
}

function checkedPatch(value: unknown, fields: readonly string[]): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Некоректні реквізити для доповнення Даних.");
  const result: Record<string, string> = {};
  for (const [key, field] of Object.entries(value)) {
    if (!fields.includes(key) || typeof field !== "string" || field.length > 32767 || Array.from(field).some((char) => { const code = char.codePointAt(0)!; return code < 32 && ![9, 10, 13].includes(code); })) throw new Error("Некоректне поле для доповнення Даних.");
    if (field.trim()) result[key] = field.trim();
  }
  return result;
}

/** Captured when the edit dialog opens, not recomputed just before saving. */
export function pbdReferenceRevision(data: BcsEditorData, flights: FlightPlanByBlock | undefined, crewId?: string, positionId?: string): string {
  const linked = crewId ? data.positionByBlock[crewId] : undefined;
  const target = positionId ?? linked;
  return JSON.stringify({ crewId, positionId: target, linked,
    crew: data.blocks.find((block) => block.id === crewId) ?? null,
    position: data.positions.find((position) => position.id === target) ?? null,
    linkedPosition: data.positions.find((position) => position.id === linked) ?? null,
    flight: crewId ? flights?.[crewId] ?? null : null,
  }, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))) : value);
}
const editableText = (value: unknown): value is string => typeof value === "string" && value.length <= 32767 && !Array.from(value).some((char) => {
  const code = char.codePointAt(0)!;
  return code < 32 && ![9, 10, 13].includes(code) || code >= 0xd800 && code <= 0xdfff || code === 0xfffe || code === 0xffff;
});
function editStrings(value: unknown, allowed: readonly string[]): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Некоректні реквізити для редагування.");
  return Object.fromEntries(Object.entries(value).map(([key, text]) => {
    if (!allowed.includes(key) || !editableText(text)) throw new Error("Некоректне поле для редагування реквізитів.");
    return [key, text.trim()];
  }));
}
function editPosition(value: unknown): BcsPosition {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Некоректні реквізити позиції.");
  const raw = value as Record<string, unknown>;
  const stringFields = ["id", "name", "bro", "workSector", "mgrs", "locality", "outskirts", "broUnit", "responsibilityUnit", "interactionUnit"];
  if (Object.keys(raw).some((key) => ![...stringFields, "inBro", "isKsp", "broScope"].includes(key))
    || ["id", "name", "bro", "workSector"].some((key) => !editableText(raw[key]))
    || !String(raw.id).trim() || String(raw.id).length > 200
    || ["inBro", "isKsp"].some((key) => raw[key] !== undefined && typeof raw[key] !== "boolean")
    || raw.broScope !== undefined && raw.broScope !== "bro" && raw.broScope !== "broStrip") throw new Error("Некоректні реквізити позиції.");
  const strings = editStrings(Object.fromEntries(stringFields.filter((key) => raw[key] !== undefined).map((key) => [key, raw[key]])), stringFields);
  const position = { ...strings, ...Object.fromEntries(["inBro", "isKsp", "broScope"].filter((key) => raw[key] !== undefined).map((key) => [key, raw[key]])) } as unknown as BcsPosition;
  if (!position.name.trim()) throw new Error("Вкажіть назву позиції.");
  if (!isEditorKsp(position) && !position.workSector.trim()) throw new Error("Оберіть або вкажіть смугу позиції.");
  return position;
}

/** Explicit atomic edit. Other reports are never traversed or rewritten. */
export function editPbdReferenceData(data: BcsEditorData, flights: FlightPlanByBlock | undefined, request: PbdReferenceEdit): PbdReferenceEditResult {
  if (!request || typeof request !== "object" || Array.isArray(request)
    || Object.keys(request).some((key) => !["expected", "crewId", "position", "createPosition", "crew", "flight"].includes(key))
    || typeof request.expected !== "string" || request.expected.length > 1_000_000
    || request.crewId !== undefined && (typeof request.crewId !== "string" || !request.crewId)
    || request.createPosition !== undefined && typeof request.createPosition !== "boolean"
    || JSON.stringify(request).length > 2_000_000) throw new Error("Некоректне редагування реквізитів ПБД.");
  const position = request.position === undefined ? undefined : editPosition(request.position);
  const block = request.crewId ? data.blocks.find((item) => item.id === request.crewId && item.kind === "crew") : undefined;
  if (request.crewId && !block) throw new Error("Екіпаж уже відсутній. Закрийте картку та оберіть актуальний запис.");
  if (request.expected !== pbdReferenceRevision(data, flights, request.crewId, position?.id)) throw new Error("Реквізити вже змінилися. Закрийте це вікно та відкрийте редагування повторно; ваші зміни ще не застосовано.");
  const existing = position ? data.positions.find((item) => item.id === position.id) : undefined;
  if (position && request.createPosition && existing) throw new Error("Позиція з таким ідентифікатором уже існує. Оберіть її зі списку.");
  if (position && !request.createPosition && !existing) throw new Error("Позицію вже видалено. Оберіть актуальний запис або додайте нову позицію.");
  if (request.createPosition && !position) throw new Error("Вкажіть реквізити нової позиції.");
  if (position && request.createPosition && data.positions.some((item) => canonical(item.name) === canonical(position.name) && canonical(item.bro) === canonical(position.bro) && canonical(item.workSector) === canonical(position.workSector) && isEditorKsp(item) === isEditorKsp(position))) throw new Error("Така позиція вже є. Оберіть її зі списку, щоб не створювати дублікат.");
  if (position && isEditorKsp(position) && (block || data.blocks.some((item) => item.kind === "crew" && data.positionByBlock[item.id] === position.id))) throw new Error("За екіпажем може бути закріплена стартова позиція, а не КСП.");
  const crew = editStrings(request.crew, ["name", "uavName", "uavType"]);
  if (Object.hasOwn(crew, "name") && !crew.name) throw new Error("Вкажіть назву екіпажу.");
  if (Object.hasOwn(crew, "uavType") && !UAV_TYPES.some((type) => type === crew.uavType)) throw new Error("Оберіть тип БпЛА зі списку.");
  if ((Object.keys(crew).length || request.flight !== undefined) && !block) throw new Error("Для редагування БпАК та завдання оберіть екіпаж.");
  const rawFlight = request.flight;
  if (rawFlight !== undefined && (!rawFlight || typeof rawFlight !== "object" || Array.isArray(rawFlight) || Object.keys(rawFlight).some((key) => !["boardNumber", "area", "task", "aircraft"].includes(key)))) throw new Error("Некоректні параметри БпАК або завдання.");
  const flightPatch: Partial<CrewFlightData> = editStrings(rawFlight === undefined ? undefined : Object.fromEntries(Object.entries(rawFlight).filter(([key]) => key !== "aircraft")), ["boardNumber", "area", "task"]);
  if (rawFlight && Object.hasOwn(rawFlight, "aircraft")) {
    if (rawFlight.aircraft !== undefined && (!validFlightAircraftList(rawFlight.aircraft) || rawFlight.aircraft.length > 200 || rawFlight.aircraft.some((aircraft) => !editableText(aircraft.id) || !editableText(aircraft.name) || aircraft.serialNumbers.length > 2000 || aircraft.serialNumbers.some((serial) => !editableText(serial))))) throw new Error("Перевірте перелік БпАК та серійні номери.");
    flightPatch.aircraft = rawFlight.aircraft?.map((aircraft) => ({ id: aircraft.id, name: aircraft.name.trim(), serialNumbers: aircraft.serialNumbers.map((serial) => serial.trim()).filter(Boolean) }));
  }
  if (Object.hasOwn(flightPatch, "area")) flightPatch.areaPoints = flightPatch.area!.split(/[,;\n]+/u).map((point) => point.trim()).filter(Boolean);
  let next = position ? saveEditorPosition(data, position) : data;
  if (block && Object.keys(crew).length) next = updateEditorBlock(next, block.id, crew);
  if (block && position) next = setEditorBlockPosition(next, block.id, position.id);
  const nextFlights = block && rawFlight !== undefined ? { ...(flights ?? {}), [block.id]: { ...crewFlightData(flights?.[block.id]), ...flightPatch } } : { ...(flights ?? {}) };
  return { data: next, flightPlanByBlock: nextFlights, ...(position ? { positionId: position.id } : {}), ...(block ? { crewId: block.id } : {}) };
}
function fillOnlyMissing(current: Record<string, string | undefined>, incoming: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(incoming)) {
    const existing = clean(current[key]);
    if (existing && canonical(existing) !== canonical(value)) throw new Error("Реквізит уже заповнений у «Даних». Відкрийте картку повторно або змініть його у «Даних».");
    if (!existing) result[key] = value;
  }
  return result;
}
/** Atomic pure preparation. No writes occur when any identifier or field is stale. */
export function completePbdReferenceData(data: BcsEditorData, flightPlanByBlock: FlightPlanByBlock | undefined, request: PbdReferenceCompletion): PbdReferenceState {
  if (!request || typeof request !== "object" || Array.isArray(request) || Object.keys(request).some((key) => !["crewId", "positionId", "crew", "position", "flight"].includes(key))) throw new Error("Некоректне доповнення реквізитів ПБД.");
  const block = request.crewId === undefined ? undefined : data.blocks.find((item) => item.id === request.crewId && item.kind === "crew");
  if (request.crewId !== undefined && !block) throw new Error("Екіпаж уже відсутній у «Даних». Оберіть актуальний запис.");
  const position = block ? crewPosition(data, block.id, request.positionId) : data.positions.find((item) => item.id === request.positionId);
  if (request.positionId !== undefined && (!position || position.id !== request.positionId)) throw new Error("Позиція вже відсутня у «Даних». Оберіть актуальний запис.");
  const crewPatch = checkedPatch(request.crew, ["name", "uavName"]);
  const positionPatch = checkedPatch(request.position, ["name", "mgrs", "locality", "outskirts", "broUnit", "responsibilityUnit", "interactionUnit"]);
  const flightPatch = checkedPatch(request.flight, ["boardNumber", "area", "task"]);
  if ((Object.keys(crewPatch).length || Object.keys(flightPatch).length) && !block) throw new Error("Для реквізитів екіпажу оберіть екіпаж із «Даних».");
  if (Object.keys(positionPatch).length && !position) throw new Error("Спочатку оберіть позицію із «Даних».");
  if (block && position && isEditorKsp(position)) throw new Error("Для екіпажу оберіть стартову позицію, а не КСП.");
  const safeCrew = block ? fillOnlyMissing({ name: block.name, uavName: block.uavName }, crewPatch) : {};
  const safePosition = position ? fillOnlyMissing({ name: position.name, mgrs: position.mgrs, locality: position.locality, outskirts: position.outskirts, broUnit: position.broUnit, responsibilityUnit: position.responsibilityUnit, interactionUnit: position.interactionUnit }, positionPatch) : {};
  const flight = block ? crewFlightData(flightPlanByBlock?.[block.id]) : undefined;
  if (flight?.aircraft !== undefined && Object.keys(flightPatch).includes("boardNumber")) throw new Error("Серійні номери кількох БпАК редагуються в переліку БпАК у «Даних».");
  const safeFlight = flight ? fillOnlyMissing({ boardNumber: flight.boardNumber, area: flightAreaText(flight), task: flight.task }, flightPatch) : {};
  let next = data;
  if (Object.keys(safeCrew).length && block) next = updateEditorBlock(next, block.id, safeCrew);
  if (Object.keys(safePosition).length && position) next = saveEditorPosition(next, { ...position, ...safePosition });
  if (block && position && !data.positionByBlock[block.id]) next = setEditorBlockPosition(next, block.id, position.id);
  const nextFlights = { ...(flightPlanByBlock ?? {}) };
  if (block && flight && Object.keys(safeFlight).length) {
    nextFlights[block.id] = { ...flight, ...safeFlight, ...(safeFlight.area ? { areaPoints: safeFlight.area.split(/[,;\n]+/u).map((point) => point.trim()).filter(Boolean) } : {}) };
  }
  return { data: next, flightPlanByBlock: nextFlights };
}
