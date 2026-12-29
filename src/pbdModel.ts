import { recoverPbdImportNotes } from "./pbdImportNotes";
import { journalDate } from "./documentDate";
import { restoreReportFragments, type ReportFragment } from "./reportFragments";
import { pbdSignerDefaults } from "./documentSigner";
import type { DocumentRequisites } from "./documentRequisites";
import { editorPersonnelRows, type BcsEditorData } from "./bcsEditorData";
import { validCrewDate } from "./crewRegister";
import template from "./pbdTemplate.json";
import { isPbdStripCaption, normalizePbdOperations } from "./pbdStripCaptions";
import { buildPbdStructured, pbdStructuredChecks, restorePbdStructured, type PbdStructured } from "./pbdStructured";
import { buildPbdSectionFacts, pbdSectionFactsChecks, restorePbdSectionFacts, type PbdSectionFacts } from "./pbdSectionFacts";
import type { PaymentCategory } from "./paymentsModel";
export { createPbdSectionFacts, PBD_FACT_BLOCKS, type PbdFactBlock, type PbdFactState, type PbdSectionFacts } from "./pbdSectionFacts";

export interface PbdIssueTarget { field: string; row?: number; eventId?: string }
export interface PbdValidationIssue extends PbdIssueTarget { message: string }
export interface PbdField { key: string; label: string; multiline?: boolean; numeric?: boolean; required?: boolean }
export interface PbdSection { id: string; title: string; fields: PbdField[] }
export interface PbdParticipant { id: string; fullName: string; rank: string; position: string; callsign: string; unitName: string; category?: PaymentCategory }
export interface PbdEvent { fragments?: ReportFragment[]; id: string; date: string; time: string; text: string; included: boolean; participants: PbdParticipant[] }
export interface PbdShelling { id: string; time: string; shellingType: string; target: string; direction: string; response: string }
export interface PbdDay { date: string; values: Record<string, string>; events: PbdEvent[]; shellings: PbdShelling[]; structured?: PbdStructured; facts?: PbdSectionFacts; kspPositionId?: string; importedWord?: boolean; importNotes?: string; pendingCountDefaults?: boolean; inheritedFor?: string }
interface PbdParameters { values: Record<string, string>; kspPositionId?: string }
export interface PbdWorkspaceState {
  version: 1; selectedDate: string; days: Record<string, PbdDay>; zeroNewCounts?: boolean;
  /** Explicit parameter edits, independent of calendar navigation and Word snapshots. */
  parameterDefaults?: Record<string, PbdParameters>;
}
export interface PbdBlockLine { text: string; kind: "paragraph" | "item" | "continuation"; bold?: boolean; runs?: { text: string; bold?: boolean }[] }
export interface PbdDocument {
  values: Record<string, string>;
  shellingRows: Omit<PbdShelling, "id">[];
  blocks: Record<string, PbdBlockLine[]>;
}

export const PBD_TEMPLATE_KEYS: readonly string[] = template.keys;
const templateKeys = new Set(PBD_TEMPLATE_KEYS);
const field = (key: string, label: string, multiline = true): PbdField => ({ key, label, multiline });
const number = (key: string, label: string): PbdField => ({ key, label, numeric: true });
const triples = (prefix: string, categories: [string, string][]): PbdField[] => categories.flatMap(([key, label]) => [
  number(prefix + key, label + " — всього"),
  number(prefix + key + "_destroyed", label + " — знищено"),
  number(prefix + key + "_damaged", label + " — пошкоджено"),
]).filter((item) => templateKeys.has(item.key));

export const PBD_PARAMETER_FIELDS: PbdField[] = [
  { key: "recipient", label: "Адресат / повна назва батальйону в родовому відмінку", required: true },
  { key: "report_number", label: "Номер донесення", required: true },
  { key: "unit_short_name", label: "Коротка назва підрозділу", required: true },
  { key: "military_unit_short_name", label: "Військова частина / коротка назва батальйону", required: true },
  { key: "battalion_short_name", label: "Назва батальйону в тексті завдань" },
  { key: "ksp_name", label: "Назва КСП" },
  { key: "ksp_locality", label: "Населений пункт КСП" },
  { key: "ksp_mgrs", label: "Координати КСП (MGRS)" },
  { key: "ksp_outskirts", label: "Розташування КСП / околиці" },
  { key: "signer_position", label: "Посада підписанта", required: true, multiline: true },
  { key: "signer_rank", label: "Звання підписанта", required: true },
  { key: "signer_given_name", label: "Ім’я підписанта", required: true },
  { key: "signer_surname", label: "Прізвище підписанта", required: true },
  { key: "arm_number", label: "Номер АРМ" },
];

export const PBD_SECTIONS: PbdSection[] = [
  { id: "enemy", title: "1. Висновки з оцінки противника", fields: [
    ...[["personnel", "Особовий склад"], ["irreversible", "Безповоротні втрати"], ["sanitary", "Санітарні втрати"], ["captured", "Полон"]].map(([key, label]) => number("enemy_" + key, label)),
    ...triples("enemy_", [["ovt", "ОВТ"], ["tanks", "Танки"], ["afv", "ББМ"], ["artillery", "ГіМ"], ["mlrs", "РСЗВ"], ["reb", "РЕБ"], ["vehicles", "Автотранспорт"], ["aircraft", "Літаки / гелікоптери"]]),
    ...[["uav", "БпЛА — всього"], ["uav_damaged", "БпЛА — пошкоджено"], ["uav_loitering", "Баражуючі боєприпаси"], ["uav_molniya", "Молнія"], ["uav_lancet", "Ланцет"], ["uav_reb", "БпЛА, посаджені РЕБ"]].map(([key, label]) => number("enemy_" + key, label)),
    ...triples("enemy_", [["command_posts", "Пункти управління"], ["shelters", "Укриття"], ["special_equipment", "Спеціальна техніка"], ["recon_equipment", "Технічні засоби розвідки"], ["uav_control", "Пункти управління БпЛА"], ["communications", "Засоби зв’язку"]]),
    ...[["ammo_depots", "Склади боєприпасів"], ["fuel_depots", "Склади ПММ"], ["depots_destroyed", "Склади — знищено"], ["depots_damaged", "Склади — пошкоджено"]].map(([key, label]) => number("enemy_" + key, label)),
  ] },
  { id: "situation", title: "2. Положення та стан своїх підрозділів", fields: [
    field("composition_changes", "2.1. Зміни в складі та положенні"),
    field("force_composition", "2.2. Склад та бойовий порядок"),
    field("completeness", "Укомплектованість (ОС, АТ, БпАК, ЗББР, ПММ)"),
    field("positions", "Положення підрозділів"),
  ] },
  { id: "actions", title: "3. Хід виконання завдань", fields: [
    field("enemy_actions", "3.2. Дії противника"),
    field("assault_actions", "3.3. Дії свого підрозділу"),
    field("flight_count", "Фраза про кількість польотів за період", false),
    field("flight_operations", "Польоти / виконання спланованих завдань"),
    field("command_duties", "Позмінне управління боєм на КСП"),
    field("guard_duties", "Позмінна охорона та оборона КСП"),
    field("commissions", "3.4. Робота комісій, робочих та інспекційних груп"),
    field("fortification", "3.5. Фортифікаційне обладнання"),
  ] },
  { id: "dzvin", title: "4. АС «Дзвін»", fields: [field("dzvin", "Стан системи")] },
  { id: "tasks", title: "5. Завдання на наступну добу", fields: [field("next_tasks", "Заплановані завдання")] },
  { id: "personnel-losses", title: "6.1. Втрати особового складу", fields: [
    ...[["total", "Загальні втрати"], ["irreversible", "Безповоротні"], ["combat_irreversible", "Бойові безповоротні"], ["killed", "Загинули"], ["died_from_wounds", "Померли від ран"], ["other", "Інші"], ["temporary", "Тимчасові"], ["combat_temporary", "Бойові тимчасові"], ["wounded", "Санітарні бойові"], ["captured", "Полон"], ["missing", "Зникли безвісти"], ["deserters", "Дезертири"], ["szch", "СЗЧ"]].map(([key, label]) => number("own_personnel_" + key, label)),
  ] },
  { id: "equipment-losses", title: "6.2. Втрати ОВТ", fields: [
    ...[["total", "ОВТ — всього"], ["destroyed", "ОВТ — знищено"], ["lost", "ОВТ — втрачено"], ["damaged", "ОВТ — пошкоджено"]].map(([key, label]) => number("own_equipment_" + key, label)),
    ...triples("own_", [["tanks", "Танки"], ["afv", "ББМ"], ["artillery", "ГіМ"], ["air_defence", "Засоби ППО"], ["vehicles", "Автотранспорт"], ["reb", "Засоби РЕБ"], ["communications", "Засоби зв’язку"], ["uav", "БпЛА"]]),
    number("own_uav_lost", "БпЛА — втрачено"),
    field("equipment_losses_details", "Деталі втрат ОВТ"),
  ] },
  { id: "ammunition", title: "7. Витрати боєприпасів", fields: [field("ammunition_expenses", "Боєприпаси, інженерні та авіаційні засоби ураження")] },
  { id: "problems", title: "8. Проблемні питання", fields: [field("problems", "Проблемні питання")] },
  { id: "other", title: "9. Інші питання", fields: [field("other_issues", "Інші питання")] },
];

const fields = [...PBD_PARAMETER_FIELDS, ...PBD_SECTIONS.flatMap((section) => section.fields)];
const fieldByKey = new Map(fields.map((item) => [item.key, item]));
const battalionKeys = ["recipient", "military_unit_short_name", "battalion_short_name"];
const parameterKeys = PBD_PARAMETER_FIELDS.map(({ key }) => key).filter((key) => key !== "report_number" && !key.startsWith("signer_"));
const kspKeys = parameterKeys.filter((key) => key.startsWith("ksp_"));
const unitKey = (name: string) => "unit:" + name.normalize().trim().replace(/\s+/gu, " ").toLocaleLowerCase("uk");
const specialKeys = new Set(["report_date", "period_start_date", "period_end_date", "period_events", "shelling_rows"]);
const blockKeys = ["force_composition", "positions", "flight_operations", "command_duties", "guard_duties"] as const;
export const PBD_TEXT_LIMIT = 32_767;
const maxEvents = 1_000;
const maxDays = 4_000;
const hasUnsafeCharacters = (value: string) => Array.from(value).some((character) => {
  const code = character.charCodeAt(0);
  return code < 32 && code !== 9 && code !== 10 && code !== 13;
});
const isTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/u.test(value);
const record = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const invalid = (): never => { throw new Error("Збережений ПБД має невідомий або пошкоджений формат. Початкові дані не перезаписано."); };
function text(value: unknown): string {
  if (typeof value !== "string" || value.length > PBD_TEXT_LIMIT || hasUnsafeCharacters(value)) return invalid();
  return value;
}
function uniqueIds<T extends { id: string }>(items: T[]): T[] {
  if (new Set(items.map((item) => item.id)).size !== items.length || items.some((item) => !item.id)) return invalid();
  return items;
}

export const pbdDisplayDate = (date: string): string => validCrewDate(date) ? date.split("-").reverse().join(".") : date;
export function shiftPbdDate(date: string, offset: number): string {
  if (!validCrewDate(date) || !Number.isInteger(offset)) throw new Error("Вкажіть коректну дату ПБД.");
  const shifted = new Date(date + "T12:00:00Z");
  shifted.setUTCDate(shifted.getUTCDate() + offset);
  return shifted.toISOString().slice(0, 10);
}
/** Same initial reporting day and 18:01–18:00 period as the original RaportGen. */
export const initialPbdDate = journalDate;
export function pbdPeriod(date: string) {
  return { startDate: shiftPbdDate(date, -1), startTime: "18:01", endDate: date, endTime: "18:00" };
}
export function pbdBattalionDefaults(settings?: DocumentRequisites): Record<string, string> {
  const name = settings?.battalionShortName?.trim();
  // The optional task title follows military_unit_short_name until the user supplies a separate one.
  return name ? { military_unit_short_name: name } : {};
}
// Scope by the unit in the editor settings. The short name printed on a
// report can be edited or imported and is not a stable key for preferences.
export function savedPbdParameters(state: PbdWorkspaceState, unitName: string) {
  return state.parameterDefaults?.[unitKey(unitName)];
}

export function pbdParametersOf(day: PbdDay): PbdParameters {
  const hasKsp = day.kspPositionId || kspKeys.some((key) => day.values[key] !== undefined);
  const values = Object.fromEntries(parameterKeys.filter((key) => day.values[key] !== undefined || (hasKsp && kspKeys.includes(key)))
    .map((key) => [key, day.values[key] ?? ""]));
  return { values, ...(day.kspPositionId && { kspPositionId: day.kspPositionId }) };
}

export function rememberPbdParameters(state: PbdWorkspaceState, unitName: string) {
  const saved = pbdParametersOf(state.days[state.selectedDate]);
  return { ...state, parameterDefaults: { ...state.parameterDefaults, [unitKey(unitName)]: saved } };
}

export function editPbdParameters(state: PbdWorkspaceState, unitName: string, patch: Record<string, string>, kspPositionId?: string) {
  const ksp = kspKeys.some((key) => Object.hasOwn(patch, key));
  const next = updatePbdDay(state, (current) => ({
    ...current, values: { ...current.values, ...patch }, ...(ksp && { kspPositionId }),
  }));
  const keys = Object.keys(patch).filter((key) => parameterKeys.includes(key));
  if (!keys.length) return next;
  const previous = savedPbdParameters(state, unitName);
  const values = { ...previous?.values };
  for (const key of keys) values[key] = patch[key];
  // Keep the position and the four values from the same selection together.
  if (ksp) for (const key of kspKeys) values[key] = next.days[next.selectedDate].values[key] ?? "";
  const position = ksp ? kspPositionId : previous?.kspPositionId;
  return { ...next, parameterDefaults: { ...state.parameterDefaults,
    [unitKey(unitName)]: { values, ...(position && { kspPositionId: position }) } } };
}

// Older drafts contain only daily copies. Use them for missing defaults, but
// never promote an imported document to the user's saved preferences.
function inheritedParameters(state: PbdWorkspaceState, unitName: string, settings?: DocumentRequisites): PbdParameters {
  const previous = state.days[state.selectedDate];
  const saved = savedPbdParameters(state, unitName);
  const unit = saved?.values.unit_short_name ?? (unitName.trim() || previous.values.unit_short_name || "");
  const matches = (day: PbdDay) => unitKey(day.values.unit_short_name ?? "") === unitKey(unit);
  const values = pbdBattalionDefaults(settings);
  const source = matches(previous) || (!state.parameterDefaults && !previous.importedWord) ? previous : undefined;
  const legacy = Object.values(state.days).filter((day) => !day.importedWord && matches(day))
    .sort((a, b) => b.date.localeCompare(a.date));
  for (const key of [...battalionKeys, "arm_number"]) {
    const current = source?.values[key];
    if (current !== undefined && current !== values[key] && (!source?.importedWord || current.trim())) values[key] = current;
    else {
      const prior = legacy.find((day) => day.values[key] !== undefined && day.values[key] !== values[key]);
      if (prior) values[key] = prior.values[key];
    }
  }
  const ksp = saved && kspKeys.some((key) => saved.values[key] !== undefined) ? saved : source;
  for (const key of kspKeys) if (ksp?.values[key] !== undefined) values[key] = ksp.values[key];
  return { values: { ...values, unit_short_name: unit, ...saved?.values },
    ...(ksp?.kspPositionId && { kspPositionId: ksp.kspPositionId }) };
}

function emptyDay(date: string, unitName: string, state?: PbdWorkspaceState, settings?: DocumentRequisites): PbdDay {
  if (!validCrewDate(date)) throw new Error("Вкажіть коректну дату ПБД.");
  const parameters = state ? inheritedParameters(state, unitName, settings)
    : { values: { ...pbdBattalionDefaults(settings), unit_short_name: unitName.trim() } };
  return { date, ...parameters, values: { ...parameters.values, ...pbdSignerDefaults(settings) }, events: [], shellings: [] };
}

// A date visited with the calendar already exists on disk. Only refresh a
// placeholder, never change a report with authored fields or imported text.
function placeholder(day: PbdDay, unitName: string, settings?: DocumentRequisites) {
  if (day.importedWord || day.structured || day.facts || day.events.length || day.shellings.length) return false;
  if (day.inheritedFor) return day.inheritedFor === unitKey(unitName);
  if (day.kspPositionId) return false;
  const initial = pbdBattalionDefaults(settings);
  return Object.entries(day.values).every(([key, value]) => key.startsWith("signer_") ||
    (key === "unit_short_name" ? !value || unitKey(value) === unitKey(unitName) : value === initial[key]));
}

export function fillImportedPbdParameters(state: PbdWorkspaceState, unitName: string, day: PbdDay): PbdDay {
  const saved = savedPbdParameters(state, unitName);
  const unit = day.values.unit_short_name?.trim();
  if (!saved || !unit || ![unitName, saved.values.unit_short_name].some((name) => name && unitKey(unit) === unitKey(name))) return day;
  const values = { ...day.values };
  for (const key of [...battalionKeys, "arm_number"]) {
    if (!values[key]?.trim() && saved.values[key]) values[key] = saved.values[key];
  }
  // Do not mix imported and saved location details or link a Word file to a directory entry.
  if (!kspKeys.some((key) => values[key]?.trim())) {
    for (const key of kspKeys) if (saved.values[key]) values[key] = saved.values[key];
  }
  return Object.keys(values).some((key) => values[key] !== day.values[key]) ? { ...day, values } : day;
}

export function createPbdWorkspace(date = initialPbdDate(), unitName = "", settings?: DocumentRequisites): PbdWorkspaceState {
  return { version: 1, selectedDate: date, days: { [date]: emptyDay(date, unitName, undefined, settings) } };
}
export function openPbdDate(state: PbdWorkspaceState, date: string, unitName: string, settings?: DocumentRequisites): PbdWorkspaceState {
  if (!validCrewDate(date)) throw new Error("Вкажіть коректну дату ПБД.");
  const existing = state.days[date];
  if (existing) {
    const opened = { ...state, selectedDate: date };
    if (!placeholder(existing, unitName, settings)) return opened;
    const parameters = inheritedParameters(state, unitName, settings);
    const refreshed = { ...existing, ...parameters, values: { ...existing.values, ...parameters.values } };
    if (savedPbdParameters(state, unitName)) refreshed.inheritedFor = unitKey(unitName);
    return { ...opened, days: { ...state.days, [date]: refreshed } };
  }
  if (Object.keys(state.days).length >= maxDays) throw new Error("Досягнуто ліміт збережених дат ПБД.");
  const day = emptyDay(date, unitName, state, settings);
  if (savedPbdParameters(state, unitName)) day.inheritedFor = unitKey(unitName);
  if (state.zeroNewCounts) day.pendingCountDefaults = true;
  return { ...state, selectedDate: date, days: { ...state.days, [date]: day } };
}
export function updatePbdDay(state: PbdWorkspaceState, update: (day: PbdDay) => PbdDay): PbdWorkspaceState {
  const current = state.days[state.selectedDate];
  if (!current) throw new Error("Спочатку оберіть дату ПБД.");
  const next = update(withPbdCountDefaults(current));
  if (next.date !== state.selectedDate) throw new Error("Дата донесення змінюється окремо від його вмісту.");
  // Once a user starts writing, this date owns its exact header permanently.
  const edited = next.inheritedFor === undefined ? next : { ...next };
  if (edited.inheritedFor !== undefined) delete edited.inheritedFor;
  return { ...state, days: { ...state.days, [state.selectedDate]: edited } };
}

/** Only an explicit edit confirms that empty counts are zero. */
export function fillEmptyPbdCounts(day: PbdDay, section?: PbdSection): PbdDay {
  const empty = (section?.fields ?? fields).filter(({ key, numeric }) => numeric && !day.values[key]?.trim());
  if (!empty.length) return day;
  const values = { ...day.values };
  for (const { key } of empty) values[key] = "0";
  return { ...day, values };
}

// The preview can show defaults without adding 94 real values to a date the
// user merely browsed. The first edit commits them once, so later clears stick.
export function withPbdCountDefaults(day: PbdDay): PbdDay {
  if (!day.pendingCountDefaults) return day;
  const next = { ...day };
  delete next.pendingCountDefaults;
  return fillEmptyPbdCounts(next);
}

export function setPbdCountDefaults(state: PbdWorkspaceState, enabled: boolean): PbdWorkspaceState {
  if (enabled === Boolean(state.zeroNewCounts)) return state;
  if (enabled) {
    return updatePbdDay({ ...state, zeroNewCounts: true }, (day) => fillEmptyPbdCounts(day));
  }
  // Discard only unused previews. Edited days retain their saved numbers.
  const days = { ...state.days };
  for (const [date, day] of Object.entries(days)) {
    if (!day.pendingCountDefaults) continue;
    days[date] = { ...day };
    delete days[date].pendingCountDefaults;
  }
  return { ...state, zeroNewCounts: false, days };
}

export function createPbdEvent(date: string): PbdEvent {
  return { id: crypto.randomUUID(), date, time: "", text: "", included: true, participants: [] };
}
export function createPbdShelling(): PbdShelling {
  return { id: crypto.randomUUID(), time: "", shellingType: "", target: "", direction: "", response: "" };
}
export function pbdParticipants(data: BcsEditorData): PbdParticipant[] {
  return editorPersonnelRows(data).filter((row) => row.person.fullName.trim()).map((row) => ({
    // Never resolve historical selection by a mutable roster-slot address alone.
    id: row.key + "|" + row.person.fullName.trim(),
    fullName: row.person.fullName, rank: row.person.rank, position: row.person.position,
    callsign: row.person.callsign ?? "", unitName: row.block.name,
    category: row.block.kind === "attached" ? "attached" : row.block.kind === "operationalSubordination" ? "operational" : row.block.kind === "temporary" || row.block.kind === "temporaryActing" ? "temporary" : "regular",
  }));
}

export function restorePbdWorkspace(value: unknown): PbdWorkspaceState {
  const raw = record(value);
  const storedDays = record(raw?.days);
  if (!raw || raw.version !== 1 || typeof raw.selectedDate !== "string" || !validCrewDate(raw.selectedDate)
    || raw.zeroNewCounts !== undefined && typeof raw.zeroNewCounts !== "boolean"
    || !storedDays || !Object.keys(storedDays).length || Object.keys(storedDays).length > maxDays
    || JSON.stringify(raw).length > 16 * 1024 * 1024) return invalid();
  const days: Record<string, PbdDay> = {};
  for (const [date, stored] of Object.entries(storedDays)) {
    const day = record(stored); const storedValues = record(day?.values);
    if (!validCrewDate(date) || !day || day.date !== date || !storedValues
      || day.importedWord !== undefined && typeof day.importedWord !== "boolean"
      || day.pendingCountDefaults !== undefined && typeof day.pendingCountDefaults !== "boolean"
      || !Array.isArray(day.events) || day.events.length > maxEvents
      || !Array.isArray(day.shellings) || day.shellings.length > maxEvents) return invalid();
    const values: Record<string, string> = {};
    for (const [key, value] of Object.entries(storedValues)) {
      if (!fieldByKey.has(key)) return invalid();
      values[key] = text(value);
    }
    const events = uniqueIds(day.events.map((value): PbdEvent => {
      const event = record(value);
      if (!event || typeof event.included !== "boolean" || !Array.isArray(event.participants) || event.participants.length > 2_000) return invalid();
      const participants = uniqueIds(event.participants.map((value): PbdParticipant => {
        const person = record(value);
        if (!person || person.category !== undefined && (typeof person.category !== "string" || !["regular", "attached", "operational", "temporary"].includes(person.category))) return invalid();
        return { id: text(person.id), fullName: text(person.fullName), rank: text(person.rank), position: text(person.position), callsign: text(person.callsign), unitName: text(person.unitName), ...(person.category === undefined ? {} : { category: person.category as PaymentCategory }) };
      }));
      const body = text(event.text);
      const fragments = restoreReportFragments(event.fragments, body, PBD_TEXT_LIMIT);
      return { id: text(event.id), date: text(event.date), time: text(event.time), text: body,
        included: event.included, participants, ...(fragments ? { fragments } : {}) };
    }));
    const shellings = uniqueIds(day.shellings.map((value): PbdShelling => {
      const row = record(value);
      if (!row) return invalid();
      return { id: text(row.id), time: text(row.time), shellingType: text(row.shellingType), target: text(row.target), direction: text(row.direction), response: text(row.response) };
    }));
    days[date] = { date, values, events, shellings, ...(day.structured === undefined ? {} : { structured: restorePbdStructured(day.structured, text, invalid) }), ...(day.facts === undefined ? {} : { facts: restorePbdSectionFacts(day.facts, text, invalid) }), ...(day.kspPositionId === undefined ? {} : { kspPositionId: text(day.kspPositionId) }) };
    if (day.importedWord !== undefined) days[date].importedWord = day.importedWord;
    if (day.importNotes !== undefined) days[date].importNotes = text(day.importNotes);
    if (day.importedWord && day.importNotes === undefined) recoverPbdImportNotes(days[date]);
    if (day.pendingCountDefaults !== undefined) days[date].pendingCountDefaults = day.pendingCountDefaults;
    if (day.inheritedFor !== undefined) {
      const unit = text(day.inheritedFor);
      if (unitKey(unit.slice(5)) !== unit || day.importedWord || Object.keys(values).some((key) =>
        !parameterKeys.includes(key) && !key.startsWith("signer_"))) return invalid();
      days[date].inheritedFor = unit;
    }
  }
  if (!days[raw.selectedDate]) return invalid();
  const result: PbdWorkspaceState = { version: 1, selectedDate: raw.selectedDate, days,
    ...(raw.zeroNewCounts === undefined ? {} : { zeroNewCounts: raw.zeroNewCounts }) };
  if (raw.parameterDefaults !== undefined) {
    const presets = record(raw.parameterDefaults);
    if (!presets || Object.keys(presets).length > maxDays) return invalid();
    result.parameterDefaults = {};
    for (const [unit, entry] of Object.entries(presets)) {
      const preset = record(entry);
      const fields = record(preset?.values);
      if (unitKey(text(unit).slice(5)) !== unit || !preset || !fields) return invalid();
      const values: Record<string, string> = {};
      for (const [key, value] of Object.entries(fields)) {
        if (!parameterKeys.includes(key)) return invalid();
        values[key] = text(value);
      }
      result.parameterDefaults[unit] = { values,
        ...(preset.kspPositionId === undefined ? {} : { kspPositionId: text(preset.kspPositionId) }) };
    }
  }
  return result;
}

/** Never replace a readable draft with data that this same version cannot reopen. */
export function validatePbdDraftPayload(payload: string): string {
  if (new TextEncoder().encode(payload).length > 20 * 1024 * 1024) {
    throw new Error("ПБД перевищує ліміт збереження 20 МБ. Скоротіть завеликі поля; попередню чернетку не змінено.");
  }
  restorePbdWorkspace(JSON.parse(payload));
  return payload;
}

export function pbdEventPreview(event: PbdEvent): string {
  const date = validCrewDate(event.date) ? pbdDisplayDate(event.date) + " року" : "";
  const stamp = [event.time ? event.time + " год" : "", date].filter(Boolean).join(" ");
  const people = event.participants.map((person) => [person.rank, person.fullName, person.callsign ? "(" + person.callsign + ")" : ""].filter(Boolean).join(" ")).join(";\n");
  return [stamp, event.text.trim()].filter(Boolean).join(" ") + (people ? "\nЗалучений особовий склад:\n" + people + "." : "");
}
function includedEvents(day: PbdDay): PbdEvent[] {
  return day.events.filter((event) => event.included && (event.text.trim() || event.participants.length))
    .map((event, index) => ({ event, index }))
    .sort((left, right) => (left.event.date + "T" + (left.event.time || "23:59")).localeCompare(right.event.date + "T" + (right.event.time || "23:59")) || left.index - right.index)
    .map(({ event }) => event);
}
function lines(value: string, operations = false): PbdBlockLine[] {
  let inList = false;
  return value.split("\n").map((text) => {
    if (operations && isPbdStripCaption(text)) {
      inList = false;
      return { text, kind: "paragraph", bold: true };
    }
    if (/^\s*[-–]/u.test(text)) inList = true;
    return { text, kind: inList ? /^\s*[-–]/u.test(text) ? "item" : "continuation" : "paragraph" };
  });
}
export function buildPbdDocument(storedDay: PbdDay): PbdDocument {
  return buildPbdPreview(storedDay).document;
}

// Keep sorted event addresses outside the DOCX payload and saved drafts.
export function buildPbdPreview(storedDay: PbdDay) {
  const day = withPbdCountDefaults(storedDay);
  const values: Record<string, string> = {};
  for (const key of PBD_TEMPLATE_KEYS) {
    if (key !== "shelling_rows") values[key] = day.values[key]?.trim() || (fieldByKey.get(key)?.numeric ? "—" : "не заповнено");
  }
  values.report_date = pbdDisplayDate(day.date);
  const workstation = day.values.arm_number?.trim().replace(/^№\s*/u, "");
  values.arm_number = workstation || "____________________________";
  const period = pbdPeriod(day.date);
  values.period_start_date = pbdDisplayDate(period.startDate);
  values.period_end_date = pbdDisplayDate(period.endDate);
  values.battalion_short_name = day.values.battalion_short_name?.trim() || day.values.military_unit_short_name?.trim() || "не заповнено";
  values.signer_surname = day.values.signer_surname?.trim().toLocaleUpperCase("uk-UA") || "не заповнено";
  const events = includedEvents(day);
  const structured = buildPbdStructured(day.structured, day.date, day.values);
  const combinedEvents = [
    ...events.map((event) => ({ id: event.id, date: event.date, time: event.time, text: pbdEventPreview(event) })),
    ...structured.events,
  ].map((event, index) => ({ ...event, index })).sort((left, right) => (left.date + "T" + (left.time || "23:59")).localeCompare(right.date + "T" + (right.time || "23:59")) || left.index - right.index);
  values.period_events = combinedEvents.map((event) => event.text).join("\n\n") || "Події ще не внесено.";
  values.flight_operations = normalizePbdOperations(values.flight_operations);
  const blocks: Record<string, PbdBlockLine[]> = Object.fromEntries(blockKeys.map((key) =>
    [key, lines(values[key], key === "flight_operations")]));
  for (const [key, rows] of Object.entries(structured.blocks)) {
    if (!rows) continue;
    blocks[key] = rows;
    values[key] = rows.map((row) => row.text).join("\n");
  }
  const facts = buildPbdSectionFacts(day.facts, day.values);
  Object.assign(values, facts.values);
  Object.assign(blocks, facts.blocks);
  if (!day.values.flight_count?.trim() && structured.flightCount !== undefined) values.flight_count = structured.flightCount;
  const eventRows = new Map<string, number>();
  blocks.period_events = combinedEvents.length ? [] : lines(values.period_events);
  for (const event of combinedEvents) {
    eventRows.set(event.id, blocks.period_events.length);
    blocks.period_events.push(...lines("-" + event.text), { text: "", kind: "paragraph" });
  }
  const shellingRows = day.shellings.filter((row) => [row.time, row.shellingType, row.target, row.direction, row.response].some((value) => value.trim()))
    .map(({ time, shellingType, target, direction, response }) => ({ time, shellingType, target, direction, response }));
  return { document: { values, blocks, shellingRows } satisfies PbdDocument, eventRows };
}
export function pbdExportIssues(day: PbdDay): string[] {
  return pbdValidationIssues(day).map((issue) => issue.message);
}
export function pbdValidationIssues(day: PbdDay): PbdValidationIssue[] {
  const issues: PbdValidationIssue[] = [];
  const add = (field: string, message: string) => issues.push({ field, message });
  if (!validCrewDate(day.date)) return [{ field: "report_date", message: "Вкажіть коректну дату ПБД." }];
  for (const item of PBD_PARAMETER_FIELDS.filter((item) => item.required)) {
    if (!day.values[item.key]?.trim()) add(item.key, "Заповніть: " + item.label + ".");
  }
  for (const [key, value] of Object.entries(day.values)) {
    if (value.length > PBD_TEXT_LIMIT || hasUnsafeCharacters(value)) add(key, "Завеликий або некоректний текст: " + (fieldByKey.get(key)?.label ?? key) + ".");
    if (fieldByKey.get(key)?.numeric && value.trim() && !/^\d+$/u.test(value.trim())) add(key, "Вкажіть ціле невід’ємне число: " + fieldByKey.get(key)?.label + ".");
  }
  const period = pbdPeriod(day.date);
  day.events.forEach((event, index) => {
    if (!event.included) return;
    const eventIssue = (message: string) => issues.push({ field: "period_events", eventId: event.id, message });
    const prefix = "Подія " + String(index + 1) + ": ";
    if (!event.text.trim()) eventIssue(prefix + "додайте опис або вимкніть включення в донесення.");
    if (!validCrewDate(event.date)) eventIssue(prefix + "вкажіть коректну дату.");
    if (event.time && !isTime(event.time)) eventIssue(prefix + "вкажіть час у форматі ГГ:ХХ.");
    if (validCrewDate(event.date) && (event.date < period.startDate || event.date > period.endDate
      || event.time && isTime(event.time) && (event.date + "T" + event.time < period.startDate + "T" + period.startTime || event.date + "T" + event.time > period.endDate + "T" + period.endTime))) {
      eventIssue(prefix + "дата й час не входять у звітний період 18:01–18:00.");
    }
    if (event.text.length > PBD_TEXT_LIMIT || hasUnsafeCharacters(event.text)) eventIssue(prefix + "завеликий або некоректний опис.");
  });
  return [...issues, ...pbdStructuredChecks(day.structured, day.date), ...pbdSectionFactsChecks(day.facts)];
}
export function pbdFileName(day: PbdDay): string {
  const unit = (day.values.unit_short_name?.trim() || "підрозділ").replace(/[<>:"/\\|?*]|\p{Cc}/gu, "_").replace(/[ .]+$/u, "").slice(0, 100);
  return "Підсумкове бойове донесення_" + unit + "_" + pbdDisplayDate(day.date) + ".docx";
}
/** Plain text of the same template for copy/browser fallback, not a fake Word preview. */
const imprintIndex = template.paragraphs.findIndex((p) => p.trim() === "Надруковано один примірник.");
export function pbdTemplateParagraphs(document: PbdDocument) {
  const values: Record<string, string> = { ...document.values, shelling_rows: document.shellingRows.map((row, index) => [String(index + 1), row.time, row.shellingType, row.target, row.direction, row.response].join("\t")).join("\n") };
  // Split the fixed template, never the user's text, which may quote the imprint.
  return template.paragraphs.map((paragraph) => {
    if (paragraph === "АРМ № {{arm_number}}" && /^_+$/u.test(values.arm_number)) return "АРМ №" + values.arm_number;
    return paragraph.replace(/\{\{([a-z_]+)\}\}/gu, (_, key: string) => values[key] ?? "");
  });
}
export function pbdDocumentPages(day: PbdDay): [string, string] {
  const lines = pbdTemplateParagraphs(buildPbdDocument(day));
  return [lines.slice(0, imprintIndex).join("\n"), lines.slice(imprintIndex).join("\n")];
}
export function pbdDocumentText(day: PbdDay): string {
  return pbdDocumentPages(day).join("\n");
}

/** Every real placeholder must be owned by a form field or a derived document value. */
export function pbdUnmappedTemplateKeys(): string[] {
  return PBD_TEMPLATE_KEYS.filter((key) => !fieldByKey.has(key) && !specialKeys.has(key));
}
