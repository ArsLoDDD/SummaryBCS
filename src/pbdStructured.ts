import { editorPersonnelRows, type BcsEditorData } from "./bcsEditorData";
import { validCrewDate } from "./crewRegister";
import { crewStripTitle } from "./pbdStripCaptions";
import type { PbdBlockLine, PbdIssueTarget, PbdParticipant, PbdValidationIssue } from "./pbdModel";

/** Report-owned snapshots only. No IDs here are resolved against operational data. */
export interface PbdPeriod { id: string; startDate: string; startTime: string; endDate: string; endTime: string }
export interface PbdMember { id: string; person: PbdParticipant; periods: PbdPeriod[]; role: "task" | "guard"; included?: boolean }
export interface PbdBroContext { inBro?: boolean; broScope?: "bro" | "broStrip"; broUnit?: string; responsibilityUnit?: string; interactionUnit?: string }
export interface PbdComposition extends PbdBroContext { id: string; count: string; uavKind: string; battleOrder: string; workStrip: string }
export interface PbdStartingPosition { id: string; uavName: string; positionName: string; mgrs: string; locality: string; sourcePositionId?: string; inBro?: boolean }
export interface PbdUav { id: string; name: string; serialNumber: string }
export interface PbdFlightTime { id: string; date: string; time: string }
export const PBD_CREW_DUTY_TASKS = [{ value: "recon", label: "Бойове чергування з повітряної розвідки" }, { value: "propertyGuard", label: "Бойове чергування та охорона майна" }] as const;
export type PbdCrewDutyTask = typeof PBD_CREW_DUTY_TASKS[number]["value"];
export interface PbdCrew extends PbdBroContext {
  id: string; crewName: string; unitName: string; positionName: string; mgrs: string; locality: string;
  task: string; taskArea: string; uavs: PbdUav[]; members: PbdMember[];
  flightState: "unconfirmed" | "none" | "recorded"; flights: PbdFlightTime[];
  sourceCrewId?: string; sourcePositionId?: string; uavKind?: string; battleOrder?: string; inBro?: boolean;
  dutyTask?: PbdCrewDutyTask;
}
export interface PbdStrip { id: string; name: string; armyCorps: string; positions: PbdStartingPosition[]; crews: PbdCrew[]; sourceSector?: string }
export type PbdDutyKind = "command" | "guard";
export interface PbdDuty {
  id: string; kind: PbdDutyKind; person: PbdParticipant | null; periods: PbdPeriod[];
  kspName: string; mgrs: string; locality: string; unitName: string;
  sourcePositionId?: string; inBro?: boolean;
}
export const PBD_EVENT_TYPES = [
  { value: "arrival", label: "Прибуття / заступання на позицію" },
  { value: "departure", label: "Вибуття / завершення чергування на позиції" },
  { value: "recon", label: "Рекогностування" },
  { value: "arrangement", label: "Облаштування позиції" },
  { value: "kspCommand", label: "Заступання на управління боєм КСП" },
  { value: "kspGuard", label: "Заступання на охорону КСП" },
] as const;
export type PbdTypedEventKind = typeof PBD_EVENT_TYPES[number]["value"];
export interface PbdTypedEvent {
  id: string; kind: PbdTypedEventKind; included: boolean; date: string; time: string;
  phase: "start" | "continue" | "finish"; locationKind: "position" | "area";
  positionName: string; mgrs: string; locality: string; workStrip: string;
  crewName: string; unitName: string; battleOrder: string; task: string;
  members: PbdMember[]; overrideText: string | null;
  sourceCrewId?: string; sourcePositionId?: string;
  inBro?: boolean;
}
export const PBD_STRUCTURED_BLOCKS = ["force_composition", "positions", "flight_operations", "command_duties", "guard_duties"] as const;
export type PbdStructuredBlock = typeof PBD_STRUCTURED_BLOCKS[number];
export interface PbdStructured {
  version: 1; modes: Partial<Record<PbdStructuredBlock, "structured" | "manual">>;
  composition: PbdComposition[]; strips: PbdStrip[]; duties: PbdDuty[]; events: PbdTypedEvent[];
  /** Explicit user adoption of the catalogue-backed constructor; old snapshots remain unchanged. */
  catalogVersion?: 1;
}
const id = () => crypto.randomUUID();
const dateText = (date: string) => validCrewDate(date) ? date.split("-").reverse().join(".") : date || "дату не вказано";
const fallback = (value: string, label: string) => value.trim() || label + " не вказано";
const identity = (person: PbdParticipant) => [person.rank, person.fullName].filter(Boolean).join(" ") || "особу не вказано";
const line = (text: string, kind: PbdBlockLine["kind"] = "paragraph", bold = false): PbdBlockLine => ({ text, kind, ...(bold ? { bold } : {}) });
export const emptyPbdStructured = (): PbdStructured => ({ version: 1, modes: {}, composition: [], strips: [], duties: [], events: [] });
export const createPbdComposition = (): PbdComposition => ({ id: id(), count: "", uavKind: "", battleOrder: "", workStrip: "" });
export const createPbdStrip = (): PbdStrip => ({ id: id(), name: "", armyCorps: "", positions: [], crews: [] });
export const createPbdStartingPosition = (): PbdStartingPosition => ({ id: id(), uavName: "", positionName: "", mgrs: "", locality: "" });
export const createPbdUav = (): PbdUav => ({ id: id(), name: "", serialNumber: "" });
export function pbdPeriodBounds(reportDate: string): Omit<PbdPeriod, "id"> {
  const previous = new Date(reportDate + "T12:00:00Z");
  previous.setUTCDate(previous.getUTCDate() - 1);
  return { startDate: previous.toISOString().slice(0, 10), startTime: "18:01", endDate: reportDate, endTime: "18:00" };
}
export const createPbdPeriod = (reportDate: string): PbdPeriod => ({ id: id(), ...pbdPeriodBounds(reportDate) });
export const createPbdMember = (person: PbdParticipant, reportDate: string): PbdMember => ({ id: id(), person: { ...person }, role: "task", periods: [createPbdPeriod(reportDate)] });
export const createPbdCrew = (unitName = ""): PbdCrew => ({ id: id(), crewName: "", unitName, positionName: "", mgrs: "", locality: "", task: "", taskArea: "", uavs: [], members: [], flightState: "unconfirmed", flights: [] });
export function createPbdDuty(kind: PbdDutyKind, reportDate: string, values: Record<string, string>): PbdDuty {
  return { id: id(), kind, person: null, periods: [createPbdPeriod(reportDate)], kspName: values.ksp_name ?? "", mgrs: values.ksp_mgrs ?? "", locality: values.ksp_locality ?? "", unitName: values.unit_short_name ?? "" };
}
export function createPbdTypedEvent(kind: PbdTypedEventKind, reportDate: string, values: Record<string, string>): PbdTypedEvent {
  const ksp = kind === "kspCommand" || kind === "kspGuard";
  return { id: id(), kind, included: true, date: reportDate, time: "", phase: "start", locationKind: "position", positionName: ksp ? values.ksp_name ?? "" : "", mgrs: ksp ? values.ksp_mgrs ?? "" : "", locality: ksp ? values.ksp_locality ?? "" : "", workStrip: "", crewName: "", unitName: values.unit_short_name ?? "", battleOrder: "", task: "", members: [], overrideText: null };
}
/** Explicitly copying one crew is the only place Data is read for crew facts. */
export function snapshotPbdCrew(data: BcsEditorData, blockId: string, reportDate: string, unitName: string): PbdCrew | null {
  const block = data.blocks.find((item) => item.id === blockId && item.kind === "crew");
  if (!block) return null;
  const result = createPbdCrew(unitName);
  result.crewName = block.name; result.positionName = block.positionName;
  if (block.uavName.trim()) result.uavs = [{ ...createPbdUav(), name: block.uavName }];
  result.members = editorPersonnelRows(data).filter((row) => row.block.id === blockId && row.person.fullName.trim()).map((row) => createPbdMember({ id: row.key + "|" + row.person.fullName.trim(), fullName: row.person.fullName, rank: row.person.rank, position: row.person.position, callsign: row.person.callsign ?? "", unitName: row.block.name, category: "regular" }, reportDate));
  return result;
}
export function formatPbdPeriod(period: Omit<PbdPeriod, "id">): string {
  return `з ${period.startTime || "час не вказано"} год ${dateText(period.startDate)} по ${period.endTime || "час не вказано"} год ${dateText(period.endDate)}`;
}
export const includedPbdMembers = (members: readonly PbdMember[]) => members.filter((member) => member.included !== false);
const memberLines = (members: PbdMember[]) => includedPbdMembers(members).flatMap((member) => member.periods.length
  ? member.periods.map((period) => line(`-${identity(member.person)} – ${formatPbdPeriod(period)};`, "item"))
  : [line(`-${identity(member.person)} – період не вказано;`, "item")]);

export function pbdTypedEventText(event: PbdTypedEvent, values: Record<string, string>): string {
  if (event.overrideText !== null) return event.overrideText;
  const includedMembers = includedPbdMembers(event.members);
  const people = includedMembers.map((member) => identity(member.person));
  const stamp = `${event.time || "час не вказано"} год ${dateText(event.date)}`;
  const position = `«${fallback(event.positionName, "назву").toLocaleUpperCase("uk")}» (${fallback(event.mgrs, "координати")}) в районі ${fallback(event.locality, "населений пункт")}`;
  if (event.kind === "kspCommand" || event.kind === "kspGuard") {
    const place = `КСП «${fallback(event.positionName, "назву")}» ${event.unitName} (${fallback(event.mgrs, "координати")}) в населеному пункті ${fallback(event.locality, "населений пункт")}`;
    return `${stamp} року ${people.length === 1 ? "заступив" : "заступили"} на ${event.kind === "kspGuard" ? "охорону та оборону" : "позмінне управління боєм на"} ${place}, ${people.length === 1 ? "військовослужбовець - " : "військовослужбовці:\n"}${people.join(";\n") || "склад не вказано"}.`;
  }
  if (event.kind === "arrival" || event.kind === "departure") {
    const leaving = event.kind === "departure";
    const singular = people.length === 1;
    const action = leaving ? `${singular ? "завершив" : "завершили"} бойове чергування та виконання` : `${singular ? "приступив" : "приступили"} до бойового чергування та виконання`;
    return `${stamp} ${action} бойових (спеціальних) завдань${event.task.trim() ? " з " + event.task.trim() : ""} з позиції ${position} в складі екіпажу «${fallback(event.crewName, "екіпаж") }»${leaving ? ` та ${singular ? "вибув" : "вибули"} в розташування ${fallback(event.unitName, "підрозділ")}` : ""} ${singular ? "військовослужбовець " : "військовослужбовці:\n"}${people.join(";\n") || "склад не вказано"};`;
  }
  const activity = event.kind === "recon" ? "рекогностування" : "дооблаштування";
  const verb = event.phase === "start" ? `приступили до ${activity}` : event.phase === "finish" ? `завершили ${activity}` : `продовжують ${activity}`;
  const place = event.locationKind === "area" ? `у смузі «${fallback(event.workStrip, "смугу") }» в районі ${fallback(event.locality, "населений пункт")}` : `позиції старту БпЛА ${position}`;
  const order = event.battleOrder.trim() ? ` на виконання БОЙОВОГО РОЗПОРЯДЖЕННЯ КОМАНДИРА ${values.military_unit_short_name || values.battalion_short_name || ""} ${event.battleOrder.trim()}` : "";
  const rows = includedMembers.map((member) => {
    const duty = member.role === "guard" ? "охорону та оборону, прикриття військовослужбовців, залучених до даного завдання" : event.kind === "recon" ? "рекогностування" : "дооблаштування позиції";
    return `${identity(member.person)}:\n${member.periods.map((period) => `-в період ${formatPbdPeriod(period)} здійснював ${duty};`).join("\n") || "-період участі не вказано;"}`;
  }).join("\n");
  return `${stamp}${order} ${verb} ${place} військовослужбовці:\n${rows || "склад не вказано;"}`;
}

/** Source roles stay faithful to their UAV category: FPV is not invented to be an aircraft. */
export function pbdCrewRole(uavKind: string): string {
  const kind = uavKind.trim();
  if (!kind) return "екіпажі БпЛА (тип не вказано)";
  if (/^екіпажі?\s/u.test(kind)) return kind;
  if (/літак|крил/iu.test(kind) && /удар/iu.test(kind)) return "екіпажі ударних БпЛА літакового типу";
  if (/літак|крил/iu.test(kind) && /розв/iu.test(kind)) return "екіпажі розвідувальних БпЛА літакового типу";
  return `екіпажі БпЛА типу «${kind}»`;
}

/** Section 2 is a projection of the same selected report crews that section 3 explains. */
interface PbdCrewContext { strip: PbdStrip; crew: PbdCrew }
const contextKey = ({ strip, crew }: PbdCrewContext) => JSON.stringify([strip.name, crew.sourcePositionId || crew.positionName, crew.uavKind ?? "", crew.battleOrder ?? "", crew.inBro, crew.broScope, crew.broUnit, crew.responsibilityUnit, crew.interactionUnit]);
function crewPresencePeriods(crew: PbdCrew): PbdPeriod[] {
  return includedPbdMembers(crew.members).flatMap((member) => member.periods).filter(validInterval);
}
function latestPresenceKey(crew: PbdCrew): string {
  return crewPresencePeriods(crew).reduce((latest, period) => {
    const candidate = period.endDate + "T" + period.endTime + "|" + period.startDate + "T" + period.startTime;
    return candidate > latest ? candidate : latest;
  }, "");
}
/** Presence facts, not the visual strip order, determine the latest section-2 context. */
export function latestPbdCatalogueCrews(structured: PbdStructured): PbdCrewContext[] {
  const latest = new Map<string, PbdCrewContext>();
  for (const strip of structured.strips) for (const crew of strip.crews) {
    const id = crew.sourceCrewId || crew.id; const current = latest.get(id); const candidate = { strip, crew };
    if (!current) { latest.set(id, candidate); continue; }
    const at = latestPresenceKey(crew); const previous = latestPresenceKey(current.crew);
    if (at > previous || !at && !previous || at === previous && (contextKey(candidate) + crew.id).localeCompare(contextKey(current) + current.crew.id) > 0) latest.set(id, candidate);
  }
  return [...latest.values()];
}
function catalogueContextIssues(structured: PbdStructured, crewRows: Map<PbdCrew, number>): PbdValidationIssue[] {
  const groups = new Map<string, PbdCrewContext[]>();
  structured.strips.forEach((strip) => strip.crews.forEach((crew) => {
    if (!crew.sourceCrewId) return;
    const contexts = groups.get(crew.sourceCrewId) ?? []; contexts.push({ strip, crew }); groups.set(crew.sourceCrewId, contexts);
  }));
  const issues: PbdValidationIssue[] = [];
  for (const contexts of groups.values()) {
    if (contexts.length < 2 || new Set(contexts.map(contextKey)).size < 2) continue;
    const label = `Екіпаж «${contexts[0].crew.crewName || "без назви"}»`;
    const add = (message: string) => issues.push({ field: "flight_operations", row: crewRows.get(contexts[0].crew), message });
    const keys = contexts.map(({ crew }) => latestPresenceKey(crew));
    const latest = [...keys].sort().at(-1) ?? "";
    if (!latest || new Set(contexts.filter((_, index) => keys[index] === latest).map(contextKey)).size > 1) add(label + ": неможливо однозначно визначити останню позицію для розділу 2. Уточніть періоди перебування; порядок смуг не є часом події.");
    const spans = (crew: PbdCrew) => {
      const rows = crewPresencePeriods(crew).map((period) => ({ start: period.startDate + "T" + period.startTime, end: period.endDate + "T" + period.endTime })).sort((left, right) => left.start.localeCompare(right.start));
      const merged: typeof rows = [];
      for (const row of rows) { const last = merged.at(-1); if (!last || row.start > last.end) merged.push({ ...row }); else if (row.end > last.end) last.end = row.end; }
      return merged;
    };
    const intervals = contexts.map(({ crew }) => spans(crew));
    let overlap = false;
    for (let left = 0; left < contexts.length && !overlap; left += 1) for (let right = left + 1; right < contexts.length && !overlap; right += 1) {
      if (contextKey(contexts[left]) === contextKey(contexts[right])) continue;
      let a = 0; let b = 0;
      while (a < intervals[left].length && b < intervals[right].length) {
        const first = intervals[left][a]; const second = intervals[right][b];
        if (first.start <= second.end && second.start <= first.end) { overlap = true; break; }
        if (first.end < second.end) a += 1; else b += 1;
      }
    }
    if (overlap) add(label + ": періоди різних позицій або смуг перекриваються. Один екіпаж не може одночасно перебувати у двох контекстах.");
  }
  return issues;
}
export function derivePbdCatalogueComposition(structured: PbdStructured): PbdComposition[] {
  const groups = new Map<string, { row: PbdComposition; crews: Set<string> }>();
  for (const { strip, crew } of latestPbdCatalogueCrews(structured)) {
    const role = pbdCrewRole(crew.uavKind ?? ""); const battleOrder = crew.battleOrder ?? "";
    const context: PbdBroContext = Object.fromEntries((["inBro", "broScope", "broUnit", "responsibilityUnit", "interactionUnit"] as const).filter((field) => crew[field] !== undefined).map((field) => [field, crew[field]]));
    const key = JSON.stringify([role, battleOrder, strip.name, context]);
    const group = groups.get(key) ?? { row: { id: "derived-" + key, count: "0", uavKind: role, battleOrder, workStrip: strip.name, ...context }, crews: new Set<string>() };
    group.crews.add(crew.sourceCrewId || crew.id); group.row.count = String(group.crews.size); groups.set(key, group);
  }
  return [...groups.values()].map(({ row }) => row);
}

export function derivePbdCataloguePositions(strip: PbdStrip, structured?: PbdStructured): PbdStartingPosition[] {
  const positions = new Map<string, PbdStartingPosition>();
  const add = (position: PbdStartingPosition) => {
    const key = position.sourcePositionId || position.positionName.trim().toLocaleUpperCase("uk") || position.id;
    const previous = positions.get(key);
    if (!previous) { positions.set(key, { ...position }); return; }
    const names = [...new Set([...previous.uavName.split(", "), ...position.uavName.split(", ")].map((name) => name.trim()).filter(Boolean))];
    // Never mutate or replace a captured coordinate with the current source's value.
    positions.set(key, { ...previous, uavName: names.join(", "), mgrs: previous.mgrs || position.mgrs, locality: previous.locality || position.locality });
  };
  strip.positions.forEach(add);
  const crews = latestPbdCatalogueCrews(structured ?? { version: 1, modes: {}, composition: [], strips: [strip], duties: [], events: [] }).filter((context) => context.strip.id === strip.id).map((context) => context.crew);
  crews.forEach((crew) => add({ id: "crew-position-" + crew.id, sourcePositionId: crew.sourcePositionId, positionName: crew.positionName, mgrs: crew.mgrs, locality: crew.locality, uavName: [...new Set(crew.uavs.map((uav) => uav.name.trim()).filter(Boolean))].join(", "), ...(crew.inBro === undefined ? {} : { inBro: crew.inBro }) }));
  return [...positions.values()];
}

/** Group the captured strip and BRO under the same heading used by Summary. */
function crewBroGroups(strip: PbdStrip): { header: string; crews: PbdCrew[] }[] {
  const groups = new Map<string, { header: string; crews: PbdCrew[] }>();
  for (const crew of strip.crews) {
    const explicitBro = crew.inBro === true && crew.broScope !== undefined;
    const header = crewStripTitle(fallback(strip.name, "смугу"),
      explicitBro ? fallback(crew.broUnit ?? "", "підрозділ БРО") : undefined, crew.responsibilityUnit);
    const key = header.toLocaleLowerCase("uk-UA");
    const group = groups.get(key) ?? { header, crews: [] };
    group.crews.push(crew); groups.set(key, group);
  }
  return [...groups.values()];
}

export function buildPbdStructured(structured: PbdStructured | undefined, reportDate: string, values: Record<string, string>,
  period = pbdPeriodBounds(reportDate)): {
  blocks: Partial<Record<PbdStructuredBlock, PbdBlockLine[]>>;
  events: { id: string; date: string; time: string; text: string }[];
  flightCount?: string;
} {
  if (!structured) return { blocks: {}, events: [] };
  const blocks: Partial<Record<PbdStructuredBlock, PbdBlockLine[]>> = {};
  const appendBlock = (key: PbdStructuredBlock, rows: PbdBlockLine[]) => {
    if (structured.modes[key] !== "structured") return;
    const empty = structured.catalogVersion === 1 ? key === "positions" ? "Позиції для донесення не вибрано." : key === "force_composition" || key === "flight_operations" ? "Екіпажі для донесення не вибрано." : key === "command_duties" ? "Чергових з управління боєм не зазначено." : "Склад охорони не зазначено." : "не заповнено";
    blocks[key] = rows.length ? rows : [line(empty)];
  };
  const counts = ["Нуль", "Один", "Два", "Три", "Чотири", "П’ять", "Шість", "Сім", "Вісім", "Дев’ять", "Десять"];
  const composition = structured.catalogVersion === 1 ? derivePbdCatalogueComposition(structured) : structured.composition;
  appendBlock("force_composition", composition.map((item) => {
    const count = Number(item.count); const one = count % 10 === 1 && count % 100 !== 11;
    const few = [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100);
    const crewRole = item.uavKind.replace(/^екіпажі?(?=\s|$)/u, one ? "екіпаж" : few ? "екіпажі" : "екіпажів");
    const explicitBro = item.inBro === true && item.broScope !== undefined;
    const boundary = explicitBro ? `${item.broScope === "broStrip" ? "смуги БРО" : "БРО"} ${fallback(item.broUnit ?? "", "підрозділ БРО")}${item.responsibilityUnit?.trim() ? ` в смузі відповідальності ${item.responsibilityUnit.trim()}` : ""}` : `смуги оборони ${fallback(item.battleOrder, "БрО")}`;
    const interaction = explicitBro ? fallback(item.interactionUnit ?? "", "підрозділ взаємодії") : fallback(item.workStrip, "смугу роботи");
    return line(`${counts[count] && item.count.trim() ? counts[count] : item.count || "Кількість не вказано"} ${fallback(crewRole, "тип екіпажів")} (${[values.unit_short_name, values.military_unit_short_name].filter(Boolean).join(" ") || "підрозділ не вказано"}) ${one ? "забезпечує" : "забезпечують"} виконання бойових (спеціальних) завдань в межах ${boundary} в оперативній взаємодії з підрозділами ${interaction};`);
  }));
  const strips = structured.strips.map((strip) => ({ ...strip, positions: structured.catalogVersion === 1 ? derivePbdCataloguePositions(strip, structured) : strip.positions }));
  appendBlock("positions", strips.filter((strip) => strip.positions.length).flatMap((strip) => [
    line(`Для виконання бойових (спеціальних) завдань в смузі оборони ${fallback(strip.name, "смугу")}${strip.armyCorps.trim() ? " " + strip.armyCorps.trim() + " АК" : ""} на глибину батальйонних районів оборони підрозділів виставлено:`),
    ...strip.positions.map((position) => line(`- стартову позицію БпАК «${fallback(position.uavName, "назву БпАК")}» – «${fallback(position.positionName, "назву позиції").toLocaleUpperCase("uk")}» (${fallback(position.mgrs, "координати")}) в районі ${fallback(position.locality, "населений пункт")};`, "item")),
  ]));
  appendBlock("flight_operations", structured.strips.flatMap((strip) => crewBroGroups(strip).flatMap((group) => [
    line(group.header, "paragraph", true),
    ...group.crews.flatMap((crew) => {
      const uavs = crew.uavs.map((uav) => `${fallback(uav.name, "назву")}${uav.serialNumber.trim() ? ", серійний № " + uav.serialNumber.trim() : ""}`).join("; ") || "БпЛА не вказано";
      const times = crew.flights.map((flight) => `${dateText(flight.date)} о ${flight.time || "час не вказано"} год`).join(", ");
      const result = crew.flightState === "none" ? "вильоти не здійснювалися." : crew.flightState === "recorded" ? `здійснено вильоти у кількості ${crew.flights.length}: ${times || "дати й час не вказано"}.` : "відомості про вильоти не внесено.";
      const task = crew.dutyTask === "propertyGuard" ? "виконується бойове чергування та здійснювалась охорона майна" : crew.dutyTask === "recon" ? `виконується бойове чергування з повітряної розвідки в районі ${fallback(crew.taskArea, "район завдання")}` : `виконується бойове чергування${crew.task.trim() ? " з " + crew.task.trim() : " — завдання не вказано"} в районі ${fallback(crew.taskArea, "район завдання")}`;
      return [line(`Зі стартової позиції «${fallback(crew.positionName, "позицію")}» (${fallback(crew.mgrs, "координати")}) в районі ${fallback(crew.locality, "населений пункт")} екіпажем ${crew.unitName} «${fallback(crew.crewName, "екіпаж")}» (БпЛА ${uavs}) ${task} у складі:`), ...memberLines(crew.members), ...(crew.dutyTask !== "propertyGuard" || crew.flightState === "recorded" ? [line(`В період ${formatPbdPeriod(period)} ${result}`)] : [])];
    }),
  ])));
  for (const [kind, key] of [["command", "command_duties"], ["guard", "guard_duties"]] as const) {
    appendBlock(key, structured.duties.filter((duty) => duty.kind === kind).map((duty) => {
      const differentKsp = [[duty.kspName, values.ksp_name], [duty.mgrs, values.ksp_mgrs], [duty.locality, values.ksp_locality], [duty.unitName, values.unit_short_name]].some(([captured, global]) => captured?.trim() && captured !== (global ?? ""));
      const context = differentKsp ? ` на КСП «${fallback(duty.kspName, "назву")}»${duty.unitName.trim() ? " " + duty.unitName.trim() : ""} (${fallback(duty.mgrs, "координати")}) в районі ${fallback(duty.locality, "населений пункт")}` : "";
      return line(`-${duty.person ? identity(duty.person) : "Особу не вказано"}${context} в ${duty.periods.length === 1 ? "період" : "періоди"} ${duty.periods.map(formatPbdPeriod).join("; ") || "період не вказано"};`, "item");
    }));
  }
  const crews = structured.strips.flatMap((strip) => strip.crews);
  const count = crews.reduce((sum, crew) => sum + (crew.flightState === "recorded" ? crew.flights.length : 0), 0);
  const countNoun = count % 10 === 1 && count % 100 !== 11 ? "раз" : [2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? "рази" : "разів";
  const flightCrews = crews.filter((crew) => crew.dutyTask !== "propertyGuard" || crew.flightState !== "unconfirmed");
  const flightCount = structured.modes.flight_operations === "structured" && flightCrews.length && flightCrews.every((crew) => crew.flightState !== "unconfirmed") ? count ? `здійснювалися ${count} ${countNoun}.` : "не здійснювалися." : undefined;
  return { blocks, events: structured.events.filter((event) => event.included).map((event) => ({ id: event.id, date: event.date, time: event.time, text: pbdTypedEventText(event, values) })), ...(flightCount === undefined ? {} : { flightCount }) };
}

const isTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/u.test(value);
function validInterval(period: PbdPeriod): boolean {
  return validCrewDate(period.startDate) && validCrewDate(period.endDate) && isTime(period.startTime) && isTime(period.endTime) && period.startDate + "T" + period.startTime <= period.endDate + "T" + period.endTime;
}
export function pbdStructuredIssues(structured: PbdStructured | undefined, reportDate: string): string[] {
  return [...new Set(pbdStructuredChecks(structured, reportDate).map((issue) => issue.message))];
}

export function pbdStructuredChecks(structured: PbdStructured | undefined, reportDate: string): PbdValidationIssue[] {
  if (!structured) return [];
  const issues: PbdValidationIssue[] = [];
  const add = (target: PbdIssueTarget, message: string) => issues.push({ ...target, message });
  const crewRows = new Map<PbdCrew, number>();
  const window = pbdPeriodBounds(reportDate);
  const start = window.startDate + "T" + window.startTime; const end = window.endDate + "T" + window.endTime;
  const occupancy: { person: PbdParticipant; period: PbdPeriod; label: string; target: PbdIssueTarget }[] = [];
  const periods = (target: PbdIssueTarget, rows: PbdPeriod[], prefix: string, person?: PbdParticipant) => {
    if (!rows.length) add(target, prefix + ": додайте період участі.");
    rows.forEach((period, index) => {
      // Duties list all intervals in one paragraph. Members get a row per interval.
      const at = target.field.endsWith("_duties") ? target : { ...target, row: (target.row ?? 0) + index };
      if (!validInterval(period)) add(at, prefix + ": перевірте дати та час періоду.");
      else if (period.startDate + "T" + period.startTime < start || period.endDate + "T" + period.endTime > end) add(at, prefix + ": період виходить за межі звітної доби 18:01–18:00.");
      else if (person) occupancy.push({ person, period, label: prefix, target: at });
    });
  };
  const memberPeriods = (target: PbdIssueTarget, members: PbdMember[], prefix: string) => {
    let row = (target.row ?? 0) + 1;
    for (const member of members) {
      if (target.field === "period_events") row++; // name before the event intervals
      periods({ ...target, row }, member.periods, prefix + ", " + member.person.fullName, member.person);
      row += Math.max(1, member.periods.length);
    }
    return row;
  };
  const required = (target: PbdIssueTarget, fields: string[], prefix: string) => { if (fields.some((value) => !value.trim())) add(target, prefix + ": заповніть відсутні реквізити у «Даних» або в картці додавання."); };
  const composition = structured.catalogVersion === 1 ? derivePbdCatalogueComposition(structured) : structured.composition;
  if (structured.modes.force_composition === "structured") composition.forEach((row, index) => {
    const target = { field: "force_composition", row: index };
    if (!/^[1-9]\d*$/u.test(row.count)) add(target, `Група екіпажів ${index + 1}: вкажіть додатну цілу кількість.`);
    required(target, row.inBro && row.broScope ? [row.uavKind, row.broUnit ?? "", row.interactionUnit ?? ""] : [row.uavKind, row.battleOrder, row.workStrip], `Група екіпажів ${index + 1}`);
  });
  let positionRow = 0;
  let flightRow = 0;
  structured.strips.forEach((strip, index) => {
    const positions = structured.catalogVersion === 1 ? derivePbdCataloguePositions(strip, structured) : strip.positions;
    if (structured.modes.positions === "structured" && positions.length) {
      required({ field: "positions", row: positionRow++ }, [strip.name], `Смуга ${index + 1}`);
      positions.forEach((row) => required({ field: "positions", row: positionRow++ }, [row.uavName, row.positionName, row.mgrs, row.locality], `Позиція «${row.positionName || "без назви"}»`));
    }
    if (structured.modes.flight_operations !== "structured") return;
    // Follow the same grouped order as buildPbdStructured, including strip captions.
    for (const group of crewBroGroups(strip)) {
      flightRow++;
      for (const crew of group.crews) {
        const target = { field: "flight_operations", row: flightRow };
        crewRows.set(crew, flightRow);
        const prefix = `Екіпаж «${crew.crewName || "без назви"}»`;
        required(target, [strip.name, crew.crewName, crew.unitName, crew.positionName, crew.mgrs, crew.locality, ...(crew.dutyTask === "propertyGuard" ? [] : [crew.taskArea]), ...(crew.dutyTask ? [] : [crew.task])], prefix);
        if (!crew.uavs.length || crew.uavs.some((uav) => !uav.name.trim())) add(target, prefix + ": вкажіть БпЛА; серійний номер — за наявності.");
        if (structured.catalogVersion === 1 && !crew.uavKind?.trim()) add(target, prefix + ": оберіть функціональний тип БпЛА у «Даних».");
        const members = includedPbdMembers(crew.members);
        if (!members.length) add(target, prefix + ": оберіть хоча б одного учасника для цього донесення або приберіть екіпаж із донесення.");
        flightRow = memberPeriods(target, members, prefix);
        const flights = { field: "flight_operations", row: flightRow };
        if (crew.dutyTask !== "propertyGuard" || crew.flightState === "recorded") flightRow++;
        if (crew.dutyTask !== "propertyGuard" && crew.flightState === "unconfirmed") add(flights, prefix + ": зазначте, чи були вильоти.");
        if (crew.flightState === "recorded" && !crew.flights.length) add(flights, prefix + ": додайте дату й час хоча б одного вильоту.");
        if (crew.flightState === "recorded") crew.flights.forEach((flight) => {
          const at = flight.date + "T" + flight.time;
          if (!validCrewDate(flight.date) || !isTime(flight.time) || at < start || at > end) add(flights, prefix + ": дата й час вильоту повинні входити у звітну добу 18:01–18:00.");
        });
      }
    }
  });
  if (structured.catalogVersion === 1) issues.unshift(...catalogueContextIssues(structured, crewRows));
  const dutyRows = { command: 0, guard: 0 };
  structured.duties.forEach((duty) => {
    const field = duty.kind === "command" ? "command_duties" : "guard_duties";
    if (structured.modes[field] !== "structured") return;
    const target = { field, row: dutyRows[duty.kind]++ };
    const prefix = (duty.kind === "command" ? "Управління боєм КСП" : "Охорона КСП") + (duty.person ? ", " + duty.person.fullName : "");
    if (!duty.person) add(target, prefix + ": оберіть військовослужбовця.");
    periods(target, duty.periods, prefix, duty.person ?? undefined);
  });
  structured.events.filter((event) => event.included).forEach((event) => {
    const target = { field: "period_events", eventId: event.id };
    const prefix = PBD_EVENT_TYPES.find((kind) => kind.value === event.kind)?.label ?? "Подія";
    const at = event.date + "T" + event.time;
    if (!validCrewDate(event.date) || !isTime(event.time) || at < start || at > end) add(target, prefix + ": вкажіть дату й час у межах звітного періоду 18:01–18:00.");
    if (event.overrideText !== null) { if (!event.overrideText.trim()) add(target, prefix + ": власний текст порожній."); return; }
    const members = includedPbdMembers(event.members);
    if (!members.length) add(target, prefix + ": додайте залучених людей.");
    required(target, event.locationKind === "area" && event.kind === "recon" ? [event.workStrip, event.locality] : [event.positionName, event.mgrs, event.locality], prefix);
    if (event.kind === "arrival" || event.kind === "departure") required(target, [event.crewName, event.unitName], prefix);
    if (event.kind === "recon" || event.kind === "arrangement") memberPeriods(target, members, prefix);
  });
  const byPerson = new Map<string, typeof occupancy>();
  occupancy.forEach((item) => { const rows = byPerson.get(item.person.id); if (rows) rows.push(item); else byPerson.set(item.person.id, [item]); });
  byPerson.forEach((rows) => {
    rows.sort((left, right) => (left.period.startDate + "T" + left.period.startTime).localeCompare(right.period.startDate + "T" + right.period.startTime));
    let latest = rows[0];
    for (const current of rows.slice(1)) {
      const latestEnd = latest.period.endDate + "T" + latest.period.endTime;
      if (current.period.startDate + "T" + current.period.startTime <= latestEnd) add(current.target, `Конфлікт періодів: ${current.person.fullName} одночасно зазначений у «${latest.label}» та «${current.label}». Перевірте час; дані не змінено автоматично.`);
      if (current.period.endDate + "T" + current.period.endTime > latestEnd) latest = current;
    }
  });
  return [...new Map(issues.map((issue) => [JSON.stringify(issue), issue])).values()];
}

/** Strict shape checks preserve partial input, but never silently discard an unreadable draft. */
export function restorePbdStructured(value: unknown, readText: (value: unknown) => string, invalid: () => never): PbdStructured {
  const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : invalid();
  const array = <T>(value: unknown, parse: (raw: Record<string, unknown>) => T & { id: string }): (T & { id: string })[] => {
    if (!Array.isArray(value) || value.length > 2_000) return invalid();
    const result = value.map((item) => parse(object(item)));
    if (result.some((item) => !item.id) || new Set(result.map((item) => item.id)).size !== result.length) return invalid();
    return result;
  };
  const fields = <K extends string>(raw: Record<string, unknown>, keys: readonly K[]): Record<K, string> => Object.fromEntries(keys.map((key) => [key, readText(raw[key])])) as Record<K, string>;
  const optionalFields = <K extends string>(raw: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, string>> => Object.fromEntries(keys.filter((key) => raw[key] !== undefined).map((key) => [key, readText(raw[key])])) as Partial<Record<K, string>>;
  const optionalBool = <K extends string>(raw: Record<string, unknown>, key: K): Partial<Record<K, boolean>> => raw[key] === undefined ? {} : typeof raw[key] === "boolean" ? { [key]: raw[key] } as Record<K, boolean> : invalid();
  const choice = <T extends string>(value: unknown, options: readonly T[]): T => options.includes(value as T) ? value as T : invalid();
  const broContext = (raw: Record<string, unknown>): PbdBroContext => ({
    ...optionalBool(raw, "inBro"), ...optionalFields(raw, ["broUnit", "responsibilityUnit", "interactionUnit"]),
    ...(raw.broScope === undefined ? {} : { broScope: choice(raw.broScope, ["bro", "broStrip"] as const) }),
  });
  const person = (value: unknown): PbdParticipant => {
    const raw = object(value); const result = fields(raw, ["id", "fullName", "rank", "position", "callsign", "unitName"]);
    return result.id ? { ...result, ...(raw.category === undefined ? {} : { category: choice(raw.category, ["regular", "attached", "operational", "temporary"] as const) }) } : invalid();
  };
  const period = (raw: Record<string, unknown>): PbdPeriod => fields(raw, ["id", "startDate", "startTime", "endDate", "endTime"]);
  const member = (raw: Record<string, unknown>): PbdMember => ({ id: readText(raw.id), person: person(raw.person), role: choice(raw.role, ["task", "guard"]), periods: array(raw.periods, period), ...optionalBool(raw, "included") });
  const raw = object(value);
  if (raw.version !== 1) return invalid();
  if (raw.catalogVersion !== undefined && raw.catalogVersion !== 1) return invalid();
  const modes: PbdStructured["modes"] = {};
  for (const [key, value] of Object.entries(object(raw.modes))) {
    if (!PBD_STRUCTURED_BLOCKS.includes(key as PbdStructuredBlock)) return invalid();
    modes[key as PbdStructuredBlock] = choice(value, ["structured", "manual"] as const);
  }
  return {
    version: 1, modes, ...(raw.catalogVersion === 1 ? { catalogVersion: 1 } : {}),
    composition: array(raw.composition, (row) => ({ ...fields(row, ["id", "count", "uavKind", "battleOrder", "workStrip"]), ...broContext(row) })),
    strips: array(raw.strips, (strip): PbdStrip => ({ ...fields(strip, ["id", "name", "armyCorps"]), ...optionalFields(strip, ["sourceSector"]), positions: array(strip.positions, (row) => ({ ...fields(row, ["id", "uavName", "positionName", "mgrs", "locality"]), ...optionalFields(row, ["sourcePositionId"]), ...optionalBool(row, "inBro") })), crews: array(strip.crews, (crew): PbdCrew => ({ ...fields(crew, ["id", "crewName", "unitName", "positionName", "mgrs", "locality", "task", "taskArea"]), ...optionalFields(crew, ["sourceCrewId", "sourcePositionId", "uavKind", "battleOrder"]), ...broContext(crew), ...(crew.dutyTask === undefined ? {} : { dutyTask: choice(crew.dutyTask, ["recon", "propertyGuard"] as const) }), uavs: array(crew.uavs, (row) => fields(row, ["id", "name", "serialNumber"])), members: array(crew.members, member), flightState: choice(crew.flightState, ["unconfirmed", "none", "recorded"]), flights: array(crew.flights, (row) => fields(row, ["id", "date", "time"])) })) })),
    duties: array(raw.duties, (row): PbdDuty => ({ ...fields(row, ["id", "kspName", "mgrs", "locality", "unitName"]), ...optionalFields(row, ["sourcePositionId"]), ...optionalBool(row, "inBro"), kind: choice(row.kind, ["command", "guard"]), person: row.person === null ? null : person(row.person), periods: array(row.periods, period) })),
    events: array(raw.events, (row): PbdTypedEvent => ({ ...fields(row, ["id", "date", "time", "positionName", "mgrs", "locality", "workStrip", "crewName", "unitName", "battleOrder", "task"]), ...optionalFields(row, ["sourceCrewId", "sourcePositionId"]), ...optionalBool(row, "inBro"), kind: choice(row.kind, PBD_EVENT_TYPES.map((item) => item.value)), included: typeof row.included === "boolean" ? row.included : invalid(), phase: choice(row.phase, ["start", "continue", "finish"]), locationKind: choice(row.locationKind, ["position", "area"]), members: array(row.members, member), overrideText: row.overrideText === null ? null : readText(row.overrideText) })),
  };
}
