import { combinedAliases, correctPaymentNames, validPaymentAliases, type PaymentAlias } from "./paymentAliases";
import { editorPersonnelRows, type BcsEditorData } from "./bcsEditorData";
import { currentBcsPaymentDate, restoreBcsPaymentSnapshots, validServiceLocation, type BcsPaymentSnapshot } from "./paymentSources";
import { validCrewDate } from "./crewRegister";

export type PaymentStatus = "БР" | "БР30" | "30Б" | "30" | "ПУСТО";
export type PaymentDayMarker = "ВІДП" | "ВІДР" | "ЛІК" | "НАВЧ" | "ПТЗ";
export type PaymentDayChoice = PaymentStatus | PaymentDayMarker;
export type PaymentCategory = "regular" | "attached" | "operational" | "temporary";
export type PaymentReportKind = "duty" | "tenK";
export interface PaymentBaselineWindow { from: string; through: string }
export interface PbdPaymentEvidence {
  status: PaymentStatus; priority: number; details: string; sourceIds: string[];
  legacy?: true;
}
export interface LegacyPbdPaymentHold {
  status: PaymentStatus; source: "pbd" | "bcs"; details: string; sourceIds: string[];
}
export interface AutomaticPaymentDay {
  status: PaymentStatus; source: "pbd" | "bcs"; details: string; sourceIds: string[];
  /** Independent PBD proof survives when a higher-priority BCS absence wins. */
  pbdEvidence?: PbdPaymentEvidence;
  /** An old mixed result cannot be reverse-engineered into independent proof. */
  legacyPbdHold?: LegacyPbdPaymentHold;
  bcsLocation?: string;
}
export interface PaymentPerson {
  paymentAliases?: PaymentAlias[];
  paymentTableIds?: string[];
  id: string; sourceKey: string; sourceName: string; fullName: string; rank: string;
  position: string; unitName: string; taxId: string; category: PaymentCategory;
  includedInReport: boolean; days: Record<string, PaymentStatus>; discipline: "" | "АЛКО" | "СЗЧ";
  /** Explicit day labels are not financial rates and never change BCS/PBD. */
  dayMarkers?: Record<string, PaymentDayMarker>;
  /** Source-derived facts are separate from explicit manual choices, including an explicit zero. */
  automaticDays?: Record<string, AutomaticPaymentDay>;
  /** Last committed battalion admission. null means a card with no date yet. */
  staffSince?: string | null;
  /** Calculation policy only, never attendance. */
  baseline30Windows?: PaymentBaselineWindow[];
  baseline30Active?: boolean;
}
export interface PaymentParameters {
  unitShortName: string; unitFullNameGenitive: string; militaryUnit: string;
  signerPosition: string; signerRank: string; signerFullName: string;
  corpsUnitCode: string; combatAreas: string[]; corpsOrderReference: string;
  unitOrderReference: string; basisSecond: string; basisThird: string;
  sectionThreeFirst: string; sectionThreeSecond: string; sectionThreeThird: string;
}
export interface PaymentMonth { month: string; people: PaymentPerson[]; parameters: PaymentParameters }
export interface PaymentsWorkspaceState { version: 1; selectedMonth: string; months: Record<string, PaymentMonth>; bcsSnapshots?: Record<string, BcsPaymentSnapshot>; baselineBcsMigration?: 1 }
export const PAYMENT_OPTIONS: ReadonlyArray<{ value: PaymentStatus; label: string; detail: string; tone: string }> = [
  { value: "БР", label: "БР", detail: "100 тис.", tone: "green" },
  { value: "БР30", label: "БР", detail: "30 тис.", tone: "yellow" },
  { value: "30Б", label: "10", detail: "10 тис.", tone: "blue" },
  { value: "30", label: "30", detail: "30 тис.", tone: "white" },
  { value: "ПУСТО", label: "—", detail: "Без виплати", tone: "empty" },
];
export const PAYMENT_DAY_MARKERS: ReadonlyArray<{ value: PaymentDayMarker; label: string }> = [
  { value: "ВІДП", label: "Відпустка" }, { value: "ВІДР", label: "Відрядження" },
  { value: "ЛІК", label: "Лікування" }, { value: "НАВЧ", label: "Навчання" }, { value: "ПТЗ", label: "ПТЗ" },
];
export const isPaymentDayMarker = (value: unknown): value is PaymentDayMarker => PAYMENT_DAY_MARKERS.some((marker) => marker.value === value);
export const hasManualPaymentDay = (person: PaymentPerson, date: string): boolean => Object.hasOwn(person.days, date) || Object.hasOwn(person.dayMarkers ?? {}, date);
const MONTH_NAMES = ["січень", "лютий", "березень", "квітень", "травень", "червень", "липень", "серпень", "вересень", "жовтень", "листопад", "грудень"];
const PARAMETER_KEYS = ["unitShortName", "unitFullNameGenitive", "militaryUnit", "signerPosition", "signerRank", "signerFullName", "corpsUnitCode", "corpsOrderReference", "unitOrderReference", "basisSecond", "basisThird", "sectionThreeFirst", "sectionThreeSecond", "sectionThreeThird"] as const;
const MAX_DRAFT_BYTES = 20 * 1024 * 1024;
const canonical = (value: string) => value.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk");
const newId = () => globalThis.crypto.randomUUID();

export function currentPaymentMonth(now = new Date()): string { return currentBcsPaymentDate(now).slice(0, 7); }
export function validPaymentMonth(month: string): boolean { return /^(20\d{2}|21\d{2}|2200)-(0[1-9]|1[0-2])$/u.test(month); }
export function paymentDays(month: string): string[] {
  if (!validPaymentMonth(month)) throw new Error("Вкажіть місяць від 2000 до 2200 року.");
  const [year, number] = month.split("-").map(Number);
  return Array.from({ length: new Date(Date.UTC(year, number, 0)).getUTCDate() }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);
}
export function paymentMonthLabel(month: string): string { paymentDays(month); return `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`; }
export function shiftPaymentMonth(month: string, direction: -1 | 1): string {
  paymentDays(month);
  const date = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + direction, 1));
  const next = date.toISOString().slice(0, 7); paymentDays(next); return next;
}
export function paymentStatusLabel(status?: PaymentStatus): string { return PAYMENT_OPTIONS.find((option) => option.value === status)?.label ?? ""; }
/** These five BCS markers are recorded as facts, not assigned a money rate. */
export function paymentBcsStatusLabel(location?: string): string {
  const value = canonical(location ?? "");
  if (value === "ПТЗ НОВОСТАВ") return "ПТЗ";
  return ["ВІДР", "ВІДП", "ЛІК", "НАВЧ", "ПТЗ"].includes(value) ? value : "";
}
/** Used for ordinary BCS captures and the compact cache of service-only days. */
export function paymentBcsEvidence(date: string, value: string, note = ""): { status: PaymentStatus; priority: number; details: string; exclusion?: boolean } {
  const location = canonical(value);
  const details = `БЧС ${date.split("-").reverse().join(".")}: ${value.trim() || "місцезнаходження не вказано"}${note.trim() ? ". " + note.trim() : ""}.`;
  const marker = paymentBcsStatusLabel(location);
  if (marker) return { status: "ПУСТО", priority: 950, details: details + ` За цей день зафіксовано ${marker}. Правила нарахування для цієї позначки ще не задано; автоматична сума не призначається.`, exclusion: true };
  if (["НА ПОЗИЦІЇ", "ЗБЗ", "ПБЗ"].includes(location)) return { status: "БР30", priority: 600, details: details + " Підтверджена присутність на позиції; без особистого вильоту чи іншого підтвердженого завдання на 100 — 30." };
  return { status: "30", priority: 400, details };
}
export function paymentTone(status?: PaymentStatus): string { return PAYMENT_OPTIONS.find((option) => option.value === status)?.tone ?? "empty"; }
export function mergePaymentBaselineWindows(windows: readonly PaymentBaselineWindow[]): PaymentBaselineWindow[] {
  const result: PaymentBaselineWindow[] = [];
  for (const window of [...windows].sort((left, right) => left.from.localeCompare(right.from) || left.through.localeCompare(right.through))) {
    const previous = result[result.length - 1];
    const next = previous ? new Date(previous.through + "T12:00:00Z") : null;
    next?.setUTCDate(next.getUTCDate() + 1);
    if (previous && window.from <= next!.toISOString().slice(0, 10)) previous.through = previous.through > window.through ? previous.through : window.through;
    else result.push({ ...window });
  }
  return result;
}
let baselineMinute = Number.NaN; let baselineToday = "";
/** Cache the calendar conversion, not a separate clock read for every cell. */
function currentBaselineDay(): string {
  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== baselineMinute) { baselineMinute = minute; baselineToday = currentBcsPaymentDate(); }
  return baselineToday;
}
export function paymentBaselineStatus(person: PaymentPerson, date: string): PaymentStatus | undefined {
  return person.baseline30Windows?.length && date <= currentBaselineDay() && validCrewDate(date) && person.baseline30Windows.some((window) => date >= window.from && date <= window.through) ? "30" : undefined;
}
export function blankPaymentParameters(unitName = ""): PaymentParameters {
  return { unitShortName: unitName, unitFullNameGenitive: "", militaryUnit: "", signerPosition: "", signerRank: "", signerFullName: "", corpsUnitCode: "", combatAreas: [""], corpsOrderReference: "", unitOrderReference: "", basisSecond: "", basisThird: "", sectionThreeFirst: "", sectionThreeSecond: "", sectionThreeThird: "" };
}
function personnel(data: BcsEditorData): Omit<PaymentPerson, "id" | "days" | "discipline" | "taxId" | "includedInReport">[] {
  return editorPersonnelRows(data).filter(({ person }) => person.fullName.trim()).map(({ key, block, person }) => ({
    ...(person.paymentAliases ? { paymentAliases: person.paymentAliases } : {}),
    sourceKey: key, sourceName: canonical(person.fullName), fullName: person.fullName.trim(), rank: person.rank,
    position: person.position, unitName: block.name, category: block.kind === "attached" ? "attached" : block.kind === "operationalSubordination" ? "operational" : block.kind === "temporary" || block.kind === "temporaryActing" ? "temporary" : "regular",
  }));
}
/** Repair lexical legacy identities and only provably empty duplicate rows.
 * Never merge two records containing decisions, source proof or report choices.
 */
export function repairPaymentPeople(month: PaymentMonth): PaymentMonth {
  let changed = false;
  const normalized = month.people.map((person) => {
    const sourceName = canonical(person.sourceName);
    if (sourceName === person.sourceName) return person;
    changed = true;
    return { ...person, sourceName };
  });
  const groups = new Map<string, PaymentPerson[]>();
  for (const person of normalized) {
    if (!person.sourceKey.trim() || !canonical(person.fullName) || !person.sourceName) continue;
    const identity = JSON.stringify([person.sourceKey, canonical(person.fullName)]);
    const group = groups.get(identity);
    if (group) group.push(person);
    else groups.set(identity, [person]);
  }
  const protectedData = (person: PaymentPerson) => Boolean(
    Object.keys(person.days).length || Object.keys(person.dayMarkers ?? {}).length
    || Object.keys(person.automaticDays ?? {}).length || person.discipline
    || person.taxId.trim() || !person.includedInReport,
  );
  const decisionFields = new Set(["id", "sourceName", "fullName", "days", "dayMarkers", "automaticDays", "discipline", "taxId", "baseline30Windows", "baseline30Active"]);
  const reportMetadata = (person: PaymentPerson) => JSON.stringify(Object.fromEntries(
    Object.entries(person).filter(([field]) => !decisionFields.has(field)).sort(([left], [right]) => left.localeCompare(right)),
  ));
  const removed = new Set<string>(); const replacements = new Map<string, PaymentPerson>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const protectedRows = group.filter(protectedData);
    if (protectedRows.length > 1) continue;
    const keeper = protectedRows[0] ?? group[0];
    const metadata = reportMetadata(keeper);
    if (group.some((person) => person.sourceName !== keeper.sourceName || reportMetadata(person) !== metadata)) continue;
    const windows = mergePaymentBaselineWindows(group.flatMap((person) => person.baseline30Windows ?? []));
    const hasPolicy = group.some((person) => person.baseline30Windows !== undefined);
    const active = !group.some((person) => person.baseline30Active === false) && group.some((person) => person.baseline30Active === true);
    replacements.set(keeper.id, hasPolicy ? { ...keeper, baseline30Windows: windows, baseline30Active: active } : keeper);
    group.forEach((person) => { if (person.id !== keeper.id) removed.add(person.id); });
    changed = true;
  }
  return changed ? { ...month, people: normalized.filter((person) => !removed.has(person.id)).map((person) => replacements.get(person.id) ?? person) } : month;
}
/** Explicit refresh: never removes a departed person or overwrites any payment decision. */
export function syncPaymentPeople(month: PaymentMonth, data: BcsEditorData): PaymentMonth {
  month = repairPaymentPeople(month);
  const rows = personnel(data);
  month = correctPaymentNames(month, rows);
  const sourceNames = new Map(month.people.map((person) => [person.id, canonical(person.sourceName)]));
  const rowNameCounts = new Map<string, number>();
  for (const row of rows) { const name = canonical(row.sourceName); rowNameCounts.set(name, (rowNameCounts.get(name) ?? 0) + 1); }
  const used = new Set<string>();
  const refreshed = rows.map((row): PaymentPerson => {
    // A moved person may retain their snapshot only when their name is unambiguous
    // on both sides. Slot indexes alone must never transfer money to a replacement.
    const name = canonical(row.sourceName);
    const exact = month.people.find((person) => !used.has(person.id) && person.sourceKey === row.sourceKey && sourceNames.get(person.id) === name);
    const byName = month.people.filter((person) => !used.has(person.id) && sourceNames.get(person.id) === name);
    const unique = rowNameCounts.get(name) === 1 && byName.length === 1 ? byName[0] : undefined;
    const previous = exact ?? unique;
    if (previous) {
      used.add(previous.id);
      const aliases = combinedAliases(row, previous.paymentAliases);
      return { ...previous, ...row, ...(aliases.length ? { paymentAliases: aliases } : {}) };
    }
    return { ...row, id: newId(), taxId: "", includedInReport: true, days: {}, discipline: "" };
  });
  // Historical people stay visible at the end of their own category, including
  // those removed from the Data tab before the month's report was generated.
  const people = [...refreshed, ...month.people.filter((person) => !used.has(person.id))];
  return { ...month, people: [...people.filter((person) => person.category === "regular"), ...people.filter((person) => person.category !== "regular")] };
}
function newMonth(month: string, unitName: string, data?: BcsEditorData, previous?: PaymentParameters): PaymentMonth {
  paymentDays(month);
  const parameters = previous ? { ...previous, combatAreas: [...previous.combatAreas], unitShortName: unitName || previous.unitShortName } : blankPaymentParameters(unitName);
  const result: PaymentMonth = { month, people: [], parameters };
  return data ? syncPaymentPeople(result, data) : result;
}
export function createPaymentsWorkspace(month = currentPaymentMonth(), unitName = "", data?: BcsEditorData): PaymentsWorkspaceState {
  return { version: 1, selectedMonth: month, months: { [month]: newMonth(month, unitName, data) }, baselineBcsMigration: 1 };
}
export function openPaymentsMonth(state: PaymentsWorkspaceState, month: string, unitName = "", data?: BcsEditorData): PaymentsWorkspaceState {
  paymentDays(month);
  if (state.months[month]) return { ...state, selectedMonth: month };
  const prior = repairPaymentPeople(state.months[state.selectedMonth]);
  const next = newMonth(month, unitName, data, prior.parameters);
  const previous = correctPaymentNames(prior, next.people);
  // Carry optional personal report metadata, never payment decisions or sanctions.
  next.people = next.people.map((person) => {
    const matches = previous?.people.filter((old) => canonical(old.sourceName) === canonical(person.sourceName)) ?? [];
    return matches.length === 1 && next.people.filter((item) => canonical(item.sourceName) === canonical(person.sourceName)).length === 1
      ? { ...person, ...(matches[0].paymentAliases?.length ? { paymentAliases: combinedAliases(person, matches[0].paymentAliases) } : {}),
          taxId: matches[0].taxId, includedInReport: matches[0].includedInReport, ...(matches[0].baseline30Windows ? { baseline30Windows: matches[0].baseline30Windows.map((window) => ({ ...window })), baseline30Active: Boolean(matches[0].baseline30Active) } : {}) } : person;
  });
  return { ...state, selectedMonth: month, months: { ...state.months, [month]: next } };
}
export function updatePaymentMonth(state: PaymentsWorkspaceState, update: (month: PaymentMonth) => PaymentMonth): PaymentsWorkspaceState {
  const next = update(state.months[state.selectedMonth]);
  if (next.month !== state.selectedMonth) throw new Error("Не можна змінити місяць запису.");
  return { ...state, months: { ...state.months, [state.selectedMonth]: next } };
}
export function setPaymentDays(month: PaymentMonth, id: string, dates: readonly string[], status: PaymentDayChoice | ""): PaymentMonth {
  if (status && !isPaymentDayMarker(status) && !PAYMENT_OPTIONS.some((option) => option.value === status)) throw new Error("Невідоме значення виплати.");
  if (!month.people.some((person) => person.id === id)) throw new Error("Військовослужбовця не знайдено.");
  const allowed = new Set(paymentDays(month.month));
  if (dates.some((date) => !allowed.has(date))) throw new Error("Оберіть дні лише цього місяця.");
  return { ...month, people: month.people.map((person) => {
    if (person.id !== id) return person;
    const days = { ...person.days }; const dayMarkers = { ...person.dayMarkers };
    for (const date of dates) {
      delete days[date]; delete dayMarkers[date];
      if (isPaymentDayMarker(status)) dayMarkers[date] = status;
      else if (status) days[date] = status;
    }
    return { ...person, days, ...(person.dayMarkers || Object.keys(dayMarkers).length ? { dayMarkers } : {}) };
  }) };
}
export function effectivePaymentDay(person: PaymentPerson, date: string): { status?: PaymentStatus; source: "manual" | "pbd" | "bcs" | "default" | "none"; details: string; sourceIds: string[]; bcsLocation?: string } {
  const automatic = person.automaticDays?.[date];
  const location = automatic?.bcsLocation === undefined ? {} : { bcsLocation: automatic.bcsLocation };
  if (person.discipline) return { status: "ПУСТО", source: "manual", details: `Рішення за місяць: ${person.discipline}.${automatic ? " Дані за день: " + automatic.details : " Підтверджених даних про місцезнаходження за цей день немає."}`, sourceIds: automatic ? [...automatic.sourceIds] : [], ...location };
  if (person.dayMarkers?.[date]) return { status: "ПУСТО", source: "manual", details: `Встановлено вручну: ${person.dayMarkers[date]}. Для цієї позначки автоматичну суму не призначено.${automatic ? " За джерелами: " + automatic.details : ""}`, sourceIds: automatic ? [...automatic.sourceIds] : [], ...location };
  if (Object.hasOwn(person.days, date)) return { status: person.days[date], source: "manual", details: automatic ? `Встановлено вручну. За джерелами: ${automatic.details}` : "Встановлено вручну; підтверджених даних за цей день немає.", sourceIds: automatic ? [...automatic.sourceIds] : [], ...location };
  if (automatic) return { status: automatic.status, source: automatic.source, details: automatic.details, sourceIds: [...automatic.sourceIds], ...location };
  return paymentBaselineStatus(person, date) ? { status: "30", source: "default", details: person.staffSince ? "Базове 30 від дати зарахування до штату. Стан за день не підтверджено. Перевірте історію або ПБД." : "Базове 30 за погодженим правилом від моменту початку обліку в програмі. Запису БЧС або ПБД за цей день немає; це не факт місцезнаходження.", sourceIds: [] } : { source: "none", details: "За цей день немає підтверджених даних у БЧС або ПБД.", sourceIds: [] };
}
export function effectivePaymentStatus(person: PaymentPerson, date: string): PaymentStatus | undefined { return person.discipline || person.dayMarkers?.[date] ? "ПУСТО" : person.days[date] ?? person.automaticDays?.[date]?.status ?? paymentBaselineStatus(person, date); }
export function paymentCounts(person: PaymentPerson, month?: string) {
  const counts = { hundred: 0, thirty: 0, ten: 0, empty: 0, unfilled: 0 };
  const selectedMonth = month ?? Object.keys(person.days)[0]?.slice(0, 7) ?? Object.keys(person.automaticDays ?? {})[0]?.slice(0, 7) ?? person.baseline30Windows?.at(-1)?.through.slice(0, 7);
  const dates = selectedMonth ? paymentDays(selectedMonth) : [];
  for (const date of dates) {
    const value = effectivePaymentStatus(person, date);
    if (person.discipline) counts.empty += 1;
    else if (value === "БР") counts.hundred += 1;
    else if (value === "БР30" || value === "30") counts.thirty += 1;
    else if (value === "30Б") counts.ten += 1;
    else if (value === "ПУСТО") counts.empty += 1;
    else counts.unfilled += 1;
  }
  return counts;
}
export function paymentExportIssues(month: PaymentMonth): string[] {
  const issues: string[] = [];
  if (!month.parameters.unitShortName.trim()) issues.push("У параметрах РДВ вкажіть коротку назву підрозділу.");
  if (!month.parameters.unitFullNameGenitive.trim()) issues.push("У параметрах РДВ вкажіть повну назву підрозділу в родовому відмінку.");
  if (!month.parameters.militaryUnit.trim()) issues.push("У параметрах РДВ вкажіть номер військової частини.");
  if (!month.people.some((person) => person.includedInReport)) issues.push("Немає військовослужбовців для рапорту.");
  return issues;
}
export function paymentFileName(month: PaymentMonth, kind: PaymentReportKind): string {
  const safeName = Array.from(month.parameters.unitShortName.trim()).map((char) => char.codePointAt(0)! < 32 ? "_" : char).join("").replace(/[<>:"/\\|?*]/gu, "_").replace(/[. ]+$/gu, "").slice(0, 100) || "Підрозділ";
  const label = paymentMonthLabel(month.month);
  return kind === "duty" ? `Рапорт на ДВ ${safeName} ${label}.xlsx` : `Рапорт 10к ${label} ${safeName}.xlsx`;
}
export function buildPaymentReport(month: PaymentMonth, kind: PaymentReportKind) {
  const { unitShortName, militaryUnit, signerPosition, signerRank, signerFullName, ...parameters } = month.parameters;
  return { month: month.month, kind, unitShortName, militaryUnit, signerPosition, signerRank, signerFullName,
    parameters, people: month.people.map((person) => {
      const { id, fullName, rank, position, taxId, category, includedInReport, discipline } = person;
      const days: Record<string, PaymentStatus> = {};
      for (const date of paymentDays(month.month)) { const value = effectivePaymentStatus(person, date); if (value) days[date] = value; }
      return { id, fullName, rank, position, taxId, category, includedInReport, days, discipline };
    }) };
}

function object(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function text(value: unknown, maximum = 32767): value is string {
  return typeof value === "string" && value.length <= maximum && !Array.from(value).some((char) => {
    const code = char.codePointAt(0)!;
    return (code < 32 && ![9, 10, 13].includes(code)) || (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff;
  });
}
function fail(): never { throw new Error("Чернетка виплат має невідомий або пошкоджений формат. Початкові дані не змінено."); }
/** The 20 MB workspace holds every month. A service-only day can be restored
 * from one status. Never compact a mixed source, manual decision or legacy day. */
export function paymentsWorkspaceForStorage(state: PaymentsWorkspaceState) {
  const months = Object.fromEntries(Object.entries(state.months).map(([key, month]) => [key, {
    ...month, people: month.people.map((person) => {
      if (person.staffSince === undefined || !person.automaticDays) return person;
      const automaticDays = Object.fromEntries(Object.entries(person.automaticDays).map(([date, fact]) => {
        const single = fact.source === "bcs" && !fact.pbdEvidence && !fact.legacyPbdHold
          && fact.sourceIds.length === 1 && fact.sourceIds[0] === `service:${date}:${person.sourceKey}`;
        return [date, single && fact.bcsLocation && validServiceLocation(fact.bcsLocation) ? fact.bcsLocation : fact];
      }));
      return { ...person, automaticDays };
    }),
  }]));
  return { ...state, months };
}

export function serializePaymentsWorkspace(state: PaymentsWorkspaceState): string {
  return JSON.stringify(paymentsWorkspaceForStorage(state));
}

/** Strict restoration: a bad record rejects the whole payload, never silently drops facts. */
export function restorePaymentsWorkspace(value: unknown): PaymentsWorkspaceState {
  if (!object(value) || value.version !== 1 || !text(value.selectedMonth, 7) || !validPaymentMonth(value.selectedMonth) || !object(value.months)) return fail();
  if (value.baselineBcsMigration !== undefined && value.baselineBcsMigration !== 1) return fail();
  const entries = Object.entries(value.months);
  if (entries.length < 1 || entries.length > 2412 || !Object.hasOwn(value.months, value.selectedMonth)) return fail();
  const months: Record<string, PaymentMonth> = {};
  for (const [key, raw] of entries) {
    if (!validPaymentMonth(key) || !object(raw) || raw.month !== key || !Array.isArray(raw.people) || raw.people.length > 10000 || !object(raw.parameters)) return fail();
    const parameters = raw.parameters;
    if (PARAMETER_KEYS.some((field) => !text(parameters[field])) || !Array.isArray(parameters.combatAreas) || parameters.combatAreas.length > 1000 || parameters.combatAreas.some((area) => !text(area))) return fail();
    const allowedDates = new Set(paymentDays(key));
    const ids = new Set<string>();
    const people: PaymentPerson[] = raw.people.map((person) => {
      if (!object(person) || !text(person.id, 200) || !person.id || ids.has(person.id) || !["sourceKey", "sourceName", "fullName", "rank", "position", "unitName", "taxId"].every((field) => text(person[field])) || !["regular", "attached", "operational", "temporary"].includes(String(person.category)) || !["", "АЛКО", "СЗЧ"].includes(String(person.discipline)) || typeof person.includedInReport !== "boolean" || !object(person.days)) return fail();
      if (person.paymentAliases !== undefined && !validPaymentAliases(person.paymentAliases)) return fail();
      if (person.paymentTableIds !== undefined && (!Array.isArray(person.paymentTableIds) || person.paymentTableIds.length > 1000
        || new Set(person.paymentTableIds).size !== person.paymentTableIds.length || person.paymentTableIds.some((id) => !text(id, 200) || !id.trim()))) return fail();
      ids.add(person.id);
      if (Object.entries(person.days).some(([date, status]) => !allowedDates.has(date) || !PAYMENT_OPTIONS.some((option) => option.value === status))) return fail();
      let dayMarkers: Record<string, PaymentDayMarker> | undefined;
      if (person.dayMarkers !== undefined) {
        if (!object(person.dayMarkers) || Object.entries(person.dayMarkers).some(([date, marker]) => !allowedDates.has(date) || !isPaymentDayMarker(marker) || Object.hasOwn(person.days as object, date))) return fail();
        dayMarkers = { ...person.dayMarkers } as Record<string, PaymentDayMarker>;
      }
      if (person.staffSince !== undefined && person.staffSince !== null && (typeof person.staffSince !== "string" || !validCrewDate(person.staffSince))) return fail();
      let baseline30Windows: PaymentBaselineWindow[] | undefined;
      if (person.baseline30Windows !== undefined || person.baseline30Active !== undefined) {
        if (!Array.isArray(person.baseline30Windows) || person.baseline30Windows.length > 1000 || typeof person.baseline30Active !== "boolean") return fail();
        baseline30Windows = person.baseline30Windows.map((window) => {
          if (!object(window) || typeof window.from !== "string" || typeof window.through !== "string" || !validCrewDate(window.from) || !validCrewDate(window.through) || window.from > window.through) return fail();
          return { from: window.from, through: window.through };
        });
        if (baseline30Windows.some((window, index) => index > 0 && window.from <= baseline30Windows![index - 1].through)) return fail();
      }
      let automaticDays: Record<string, AutomaticPaymentDay> | undefined;
      if (person.automaticDays !== undefined) {
        if (!object(person.automaticDays)) return fail();
        automaticDays = {};
        for (const [date, fact] of Object.entries(person.automaticDays)) {
          if (typeof fact === "string") {
            if (person.staffSince === undefined || !allowedDates.has(date) || !validServiceLocation(fact)) return fail();
            const sourceId = `service:${date}:${person.sourceKey}`;
            if (!text(sourceId, 2048)) return fail();
            const { status, details } = paymentBcsEvidence(date, fact);
            automaticDays[date] = { status, source: "bcs", details, sourceIds: [sourceId], bcsLocation: fact };
            continue;
          }
          if (!allowedDates.has(date) || !object(fact) || !PAYMENT_OPTIONS.some((option) => option.value === fact.status) || !["pbd", "bcs"].includes(String(fact.source)) || !text(fact.details) || !Array.isArray(fact.sourceIds) || fact.sourceIds.length > 1000 || fact.sourceIds.some((id) => !text(id, 2048) || !id)) return fail();
          let pbdEvidence: PbdPaymentEvidence | undefined;
          if (fact.pbdEvidence !== undefined) {
            const evidence = fact.pbdEvidence;
            if (!object(evidence) || !["БР", "БР30", "ПУСТО"].includes(String(evidence.status)) || typeof evidence.priority !== "number" || ![480, 500, 600, 780, 800, 900].includes(evidence.priority) || evidence.status === "БР" && evidence.priority < 780 || evidence.status === "БР30" && evidence.priority > 600 || !text(evidence.details) || !Array.isArray(evidence.sourceIds) || evidence.sourceIds.length < 1 || evidence.sourceIds.length > 1000 || evidence.sourceIds.some((id) => !text(id, 2048) || !id || !id.startsWith("pbd:")) || evidence.legacy !== undefined && evidence.legacy !== true) return fail();
            pbdEvidence = { status: evidence.status as PaymentStatus, priority: evidence.priority, details: evidence.details, sourceIds: [...evidence.sourceIds] as string[], ...(evidence.legacy ? { legacy: true } : {}) };
          }
          let legacyPbdHold: LegacyPbdPaymentHold | undefined;
          if (fact.legacyPbdHold !== undefined) {
            const hold = fact.legacyPbdHold;
            if (pbdEvidence || !object(hold) || !PAYMENT_OPTIONS.some((option) => option.value === hold.status) || !["pbd", "bcs"].includes(String(hold.source)) || !text(hold.details) || !Array.isArray(hold.sourceIds) || hold.sourceIds.length < 1 || hold.sourceIds.length > 1000 || hold.sourceIds.some((id) => !text(id, 2048) || !id) || !hold.sourceIds.some((id) => id.startsWith("pbd:"))) return fail();
            legacyPbdHold = { status: hold.status as PaymentStatus, source: hold.source as AutomaticPaymentDay["source"], details: hold.details, sourceIds: [...hold.sourceIds] as string[] };
          }
          if (fact.bcsLocation !== undefined && !text(fact.bcsLocation, 200)) return fail();
          automaticDays[date] = { status: fact.status as PaymentStatus, source: fact.source as AutomaticPaymentDay["source"], details: fact.details, sourceIds: [...fact.sourceIds] as string[], ...(pbdEvidence ? { pbdEvidence } : {}), ...(legacyPbdHold ? { legacyPbdHold } : {}), ...(fact.bcsLocation === undefined ? {} : { bcsLocation: fact.bcsLocation as string }) };
        }
      }
      return { ...person, days: { ...person.days }, ...(dayMarkers === undefined ? {} : { dayMarkers }), ...(automaticDays === undefined ? {} : { automaticDays }), ...(baseline30Windows === undefined ? {} : { baseline30Windows }) } as unknown as PaymentPerson;
    });
    months[key] = repairPaymentPeople({ month: key, people, parameters: { ...parameters, combatAreas: [...parameters.combatAreas] } as unknown as PaymentParameters });
  }
  return { version: 1, selectedMonth: value.selectedMonth, months, ...(value.bcsSnapshots === undefined ? {} : { bcsSnapshots: restoreBcsPaymentSnapshots(value.bcsSnapshots) }), ...(value.baselineBcsMigration === undefined ? {} : { baselineBcsMigration: 1 }) };
}
export function validatePaymentsDraftPayload(payload: string): string {
  if (new TextEncoder().encode(payload).byteLength > MAX_DRAFT_BYTES) throw new Error("Чернетка виплат перевищує 20 МБ. Зміни ще не збережено.");
  restorePaymentsWorkspace(JSON.parse(payload)); return payload;
}
