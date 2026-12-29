import { editorPersonnelRows, type BcsEditorData } from "./bcsEditorData";
import { validCrewDate } from "./crewRegister";
import type { PaymentCategory } from "./paymentsModel";
import { restoreAttendancePeriods, type AttendancePeriod } from "./attendancePeriods";
import { LOCATIONS, type PersonInput } from "./structure";

export interface BcsPaymentPerson {
  sourceKey: string; fullName: string; rank: string; position: string; unitName: string;
  category: PaymentCategory; location: string; note: string; trainingLocation?: "unit" | "external";
  attendancePeriods?: AttendancePeriod[];
  attendanceHistoryFrom?: string;
  /** This date came from the editable service card, not a legacy day capture. */
  fromHistory?: true;
}
export interface PaymentService {
  staffSince: string | null;
  periods: Array<{ date: string; through: string; location: string }>;
}
export type PaymentRosterPerson = BcsPaymentPerson & Pick<PersonInput, "paymentAliases"> & { service?: PaymentService; legacyBattalion?: true };
export interface BcsPaymentSnapshot {
  version: 1; date: string; capturedAt: string; origin: "export" | "confirmed" | "live" | "periods"; people: BcsPaymentPerson[];
  /** A roster containing service cards may have no confirmed rows for this date. */
  partial?: true;
}
const MAX_SNAPSHOTS = 4_000;
const MAX_PEOPLE = 10_000;
const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const strings = ["sourceKey", "fullName", "rank", "position", "unitName", "location", "note"] as const;
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const safeText = (value: unknown): value is string => typeof value === "string" && value.length <= 32767 && !Array.from(value).some((char) => {
  const code = char.codePointAt(0)!;
  return code < 32 && ![9, 10, 13].includes(code) || code >= 0xd800 && code <= 0xdfff || code === 0xfffe || code === 0xffff;
});
const invalid = (): never => { throw new Error("Збережені джерела БЧС для виплат мають невідомий або пошкоджений формат. Початкові дані не змінено."); };
function readHistory(person: { attendancePeriods?: unknown; attendanceHistoryFrom?: unknown }): Pick<BcsPaymentPerson, "attendancePeriods" | "attendanceHistoryFrom"> {
  if (person.attendancePeriods === undefined) { if (person.attendanceHistoryFrom !== undefined) return invalid(); return {}; }
  const attendancePeriods = restoreAttendancePeriods(person.attendancePeriods);
  if (attendancePeriods.some((period) => !safeText(period.id) || !safeText(period.location))) return invalid();
  const from = person.attendanceHistoryFrom ?? attendancePeriods[0]?.startDate;
  if (from !== undefined && (typeof from !== "string" || !validCrewDate(from) || attendancePeriods[0] && from > attendancePeriods[0].startDate)) return invalid();
  return { attendancePeriods, ...(typeof from === "string" ? { attendanceHistoryFrom: from } : {}) };
}

/** Payroll follows the unit's calendar, never the build machine's timezone. */
export function currentBcsPaymentDate(now = new Date()): string {
  if (!Number.isFinite(now.getTime())) throw new Error("Не вдалося визначити поточну дату для виплат.");
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

const knownLocations = new Map([...LOCATIONS, "ПТЗ", "АЛКО"].map((location) => [location.toLocaleUpperCase("uk"), location]));
export const validServiceLocation = (location: string): boolean => knownLocations.get(location.toLocaleUpperCase("uk")) === location;
/** Keep personal notes, territories and arbitrary text out of payroll. Explicit
 * ranges are manual periods or compacted consecutive daily confirmations. */
function paymentService(person: PersonInput): PaymentService | undefined {
  if (person.serviceHistory === undefined && !person.staffSince) return undefined;
  if (person.staffSince && !validCrewDate(person.staffSince)) return invalid();
  const periods: PaymentService["periods"] = [];
  for (const event of person.serviceHistory ?? []) {
    const location = knownLocations.get(event.location?.trim().toLocaleUpperCase("uk") ?? "");
    if (!location) continue;
    const through = event.through ?? event.date;
    if (!validCrewDate(event.date) || !validCrewDate(through) || through < event.date) return invalid();
    periods.push({ date: event.date, through, location });
  }
  return { staffSince: person.staffSince || null, periods };
}

/** Expand only the requested calendar days. null denotes conflicting statuses. */
export function paymentServiceDays(service: PaymentService, days: readonly string[]): Map<string, string | null> {
  const result = new Map<string, string | null>();
  for (const period of service.periods) {
    if (period.through < days[0] || period.date > days[days.length - 1]) continue;
    for (const date of days) {
      if (date < period.date || date > period.through) continue;
      const previous = result.get(date);
      result.set(date, previous === undefined || previous === period.location ? period.location : null);
    }
  }
  return result;
}

/** The canonical payroll projection is also used for detecting real source edits. */
export function bcsPaymentPeople(data: BcsEditorData): PaymentRosterPerson[] {
  const rows = editorPersonnelRows(data).filter(({ person }) => person.fullName.trim());
  return rows.map(({ key, block, person }): PaymentRosterPerson => {
    if (person.trainingLocation !== undefined && person.trainingLocation !== "unit" && person.trainingLocation !== "external") return invalid();
    const service = paymentService(person);
    return {
      sourceKey: key, fullName: person.fullName.trim(), rank: person.rank, position: person.position,
      unitName: block.name, category: block.kind === "attached" ? "attached" : block.kind === "operationalSubordination" ? "operational" : block.kind === "temporary" || block.kind === "temporaryActing" ? "temporary" : "regular",
      location: person.location, note: service ? "" : person.note,
      ...(person.paymentAliases ? { paymentAliases: person.paymentAliases } : {}),
      ...(service ? { service } : {}),
      ...(block.battalionUnit && !service ? { legacyBattalion: true } : {}),
      ...(person.trainingLocation ? { trainingLocation: person.trainingLocation } : {}),
      ...readHistory(person),
    };
  });
}

/** Explicitly dated evidence only: navigation or a future BCS plan is not actual attendance. */
export function snapshotBcsPayments(date: string, data: BcsEditorData, origin: Exclude<BcsPaymentSnapshot["origin"], "periods">, now = new Date()): BcsPaymentSnapshot {
  if (!validCrewDate(date)) throw new Error("Для джерела виплат вкажіть коректну дату БЧС.");
  if (date > currentBcsPaymentDate(now)) throw new Error("Майбутній БЧС можна планувати й експортувати, але ще не можна підтверджувати як фактичне джерело виплат.");
  if (!["export", "confirmed", "live"].includes(origin)) throw new Error("Оберіть підтверджене джерело БЧС для виплат.");
  const roster = bcsPaymentPeople(data);
  if (roster.length > MAX_PEOPLE) throw new Error("Забагато людей в одному джерелі виплат. Початкові дані не змінено.");
  const people: BcsPaymentPerson[] = [];
  let partial = false;
  for (const person of roster) {
    if (person.legacyBattalion) { partial = true; continue; }
    if (!person.service) { people.push(person); continue; }
    partial = true;
    if (person.service.staffSince && date < person.service.staffSince) continue;
    const location = paymentServiceDays(person.service, [date]).get(date);
    if (!location) continue;
    const { sourceKey, fullName, rank, position, unitName, category } = person;
    people.push({ sourceKey, fullName, rank, position, unitName, category, location, note: "", fromHistory: true });
  }
  const snapshot: BcsPaymentSnapshot = { version: 1, date, capturedAt: now.toISOString(), origin, people, ...(partial ? { partial: true } : {}) };
  // Use the same reader as persisted snapshots, so a capture cannot create a
  // payload that this version would be unable to reopen.
  return restoreBcsPaymentSnapshots({ [date]: snapshot })[date];
}

/** Absent in old drafts is valid; malformed or partially bad archives reject as a whole. */
export function restoreBcsPaymentSnapshots(value: unknown): Record<string, BcsPaymentSnapshot> {
  if (value === undefined) return {};
  if (!object(value) || Object.keys(value).length > MAX_SNAPSHOTS) return invalid();
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > MAX_SOURCE_BYTES) return invalid();
  const result: Record<string, BcsPaymentSnapshot> = {};
  for (const [date, raw] of Object.entries(value)) {
    if (!validCrewDate(date) || !object(raw) || raw.version !== 1 || raw.date !== date || !safeText(raw.capturedAt)
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(raw.capturedAt)
      || !Number.isFinite(Date.parse(raw.capturedAt)) || new Date(raw.capturedAt).toISOString() !== raw.capturedAt
      || raw.partial !== undefined && raw.partial !== true
      || !["export", "confirmed", "live", "periods"].includes(String(raw.origin)) || !Array.isArray(raw.people) || raw.people.length > MAX_PEOPLE) return invalid();
    if (raw.origin !== "periods" && date > currentBcsPaymentDate(new Date(raw.capturedAt))) return invalid();
    const seen = new Set<string>();
    const people = raw.people.map((person): BcsPaymentPerson => {
      if (!object(person) || strings.some((field) => !safeText(person[field])) || !String(person.sourceKey).trim() || String(person.sourceKey).length > 1024
        || !String(person.fullName).trim() || seen.has(String(person.sourceKey))
        || person.fromHistory !== undefined && person.fromHistory !== true
        || !["regular", "attached", "operational", "temporary"].includes(String(person.category))
        || person.trainingLocation !== undefined && person.trainingLocation !== "unit" && person.trainingLocation !== "external") return invalid();
      seen.add(String(person.sourceKey));
      if (raw.origin === "periods" && person.attendancePeriods === undefined) return invalid();
      return {
        sourceKey: person.sourceKey as string, fullName: person.fullName as string, rank: person.rank as string,
        position: person.position as string, unitName: person.unitName as string, category: person.category as PaymentCategory,
        location: person.location as string, note: person.note as string,
        ...(person.fromHistory ? { fromHistory: true } : {}),
        ...(person.trainingLocation ? { trainingLocation: person.trainingLocation as "unit" | "external" } : {}),
        ...readHistory(person),
      };
    });
    result[date] = { version: 1, date, capturedAt: raw.capturedAt, origin: raw.origin as BcsPaymentSnapshot["origin"], people, ...(raw.partial ? { partial: true } : {}) };
  }
  return result;
}
