import { validCrewDate } from "./crewRegister";
import type { PersonInput } from "./structure";

export interface AttendancePeriod {
  id: string;
  location: string;
  startDate: string;
  /** Inclusive. Omitted means until the next status change, not future payroll. */
  endDate?: string;
  trainingLocation?: "unit" | "external";
}
export interface AttendanceStatus { location: string; trainingLocation?: "unit" | "external" }
export function attendanceHistoryBoundary(from: string | undefined, periods: readonly AttendancePeriod[], fallback?: string): string | undefined {
  return [from, ...periods.map((period) => period.startDate), fallback].filter((date): date is string => typeof date === "string" && validCrewDate(date)).sort()[0];
}
const sorted = (periods: readonly AttendancePeriod[]) => [...periods].sort((left, right) => left.startDate < right.startDate ? -1 : left.startDate > right.startDate ? 1 : left.id < right.id ? -1 : 1);
export function attendancePreviousDate(date: string): string {
  if (!validCrewDate(date)) throw new Error("Вкажіть коректну дату зміни стану.");
  const value = new Date(date + "T12:00:00Z"); value.setUTCDate(value.getUTCDate() - 1);
  return value.toISOString().slice(0, 10);
}
export function attendancePeriodsIssues(periods: readonly AttendancePeriod[]): string[] {
  const issues: string[] = [];
  if (periods.length > 4_000) return ["Забагато періодів місцезнаходження."];
  const ids = new Set<string>();
  const rows = sorted(periods);
  rows.forEach((period, index) => {
    const label = `Період ${index + 1}`;
    if (!period.id.trim() || ids.has(period.id)) issues.push(label + ": повторюється ідентифікатор.");
    ids.add(period.id);
    if (!period.location.trim()) issues.push(label + ": оберіть стан.");
    if (!validCrewDate(period.startDate)) issues.push(label + ": вкажіть дату початку.");
    if (period.endDate !== undefined && (!validCrewDate(period.endDate) || period.endDate < period.startDate)) issues.push(label + ": дата завершення не може бути раніше початку.");
    const next = rows[index + 1];
    if (next && validCrewDate(period.startDate) && validCrewDate(next.startDate)
      && (period.startDate === next.startDate || period.endDate !== undefined && period.endDate >= next.startDate)) issues.push(label + ": дати перетинаються з наступним періодом. Одна людина не може мати два стани в один день.");
  });
  return issues;
}

/** Strict reader shared by encrypted Data and financial source archives. */
export function restoreAttendancePeriods(value: unknown): AttendancePeriod[] {
  if (!Array.isArray(value) || value.length > 4_000) throw new Error("Некоректна історія періодів місцезнаходження.");
  const periods = value.map((raw): AttendancePeriod => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Некоректний період місцезнаходження.");
    const row = raw as Record<string, unknown>;
    const safe = (text: unknown, max: number): text is string => typeof text === "string" && text.length <= max && !Array.from(text).some((character) => {
      const code = character.codePointAt(0)!;
      return code < 32 && ![9, 10, 13].includes(code) || code >= 0xd800 && code <= 0xdfff || code === 0xfffe || code === 0xffff;
    });
    if (!safe(row.id, 160) || !safe(row.location, 120) || !safe(row.startDate, 10)
      || row.endDate !== undefined && !safe(row.endDate, 10)
      || row.trainingLocation !== undefined && row.trainingLocation !== "unit" && row.trainingLocation !== "external") throw new Error("Некоректні поля періоду місцезнаходження.");
    return { id: row.id, location: row.location, startDate: row.startDate,
      ...(typeof row.endDate === "string" ? { endDate: row.endDate } : {}),
      ...(row.trainingLocation === "unit" || row.trainingLocation === "external" ? { trainingLocation: row.trainingLocation } : {}) };
  });
  const issues = attendancePeriodsIssues(periods);
  if (issues.length) throw new Error(issues[0]);
  return sorted(periods);
}

/** Tolerant for an in-progress form: an invalid/ambiguous draft is not a fact. */
export function statusAtAttendanceDate(history: readonly AttendancePeriod[], date: string): AttendanceStatus | undefined {
  if (!validCrewDate(date)) return undefined;
  let rows: AttendancePeriod[];
  try { rows = restoreAttendancePeriods(history); } catch { return undefined; }
  const active = rows.find((period, index) => period.startDate <= date && (period.endDate === undefined || date <= period.endDate)
    && (!rows[index + 1] || date < rows[index + 1].startDate));
  return active ? { location: active.location, ...(active.location === "НАВЧ" && active.trainingLocation ? { trainingLocation: active.trainingLocation } : {}) } : undefined;
}

/** Only explicit period editing calls this; viewing another day never mutates Data. */
export function syncPersonAttendanceAtDate(person: PersonInput, date: string): PersonInput {
  if (person.attendancePeriods === undefined) return person;
  const active = statusAtAttendanceDate(person.attendancePeriods, date);
  return { ...person, location: active?.location ?? "", trainingLocation: active?.trainingLocation };
}

/** A status selector is an explicit action for its displayed date, even when
 * a copied current label happens to match but history has a gap that day. */
export function setPersonAttendanceAtDate(person: PersonInput, status: AttendanceStatus, date: string, knownDate?: string): PersonInput {
  if (!validCrewDate(date)) return { ...person, ...status };
  const history = person.attendancePeriods ?? seedAttendancePeriods(person, knownDate);
  const active = statusAtAttendanceDate(history, date);
  if (active?.location === status.location && active.trainingLocation === (status.location === "НАВЧ" ? status.trainingLocation : undefined)) return syncPersonAttendanceAtDate({ ...person, ...status, attendancePeriods: history, attendanceHistoryFrom: attendanceHistoryBoundary(person.attendanceHistoryFrom, history, knownDate) }, date);
  const attendancePeriods = recordAttendanceStatus(history, status, date);
  const attendanceHistoryFrom = attendanceHistoryBoundary(person.attendanceHistoryFrom, [...history, ...attendancePeriods], date);
  return syncPersonAttendanceAtDate({ ...person, ...status, attendancePeriods, attendanceHistoryFrom }, date);
}

export function seedAttendancePeriods(status: AttendanceStatus, knownDate?: string): AttendancePeriod[] {
  return knownDate && validCrewDate(knownDate) && status.location.trim()
    ? [{ id: crypto.randomUUID(), location: status.location, startDate: knownDate, endDate: knownDate,
      ...(status.trainingLocation ? { trainingLocation: status.trainingLocation } : {}) }]
    : [];
}

export function withEditedAttendancePeriods(person: PersonInput, value: unknown, knownDate?: string): PersonInput {
  const attendancePeriods = restoreAttendancePeriods(value);
  const combined = [...(person.attendancePeriods ?? []), ...attendancePeriods];
  const attendanceHistoryFrom = attendanceHistoryBoundary(person.attendanceHistoryFrom, combined, combined.length ? undefined : knownDate);
  return { ...person, attendancePeriods, ...(attendanceHistoryFrom ? { attendanceHistoryFrom } : {}) };
}

/** Adopt an already known day only; never invent a status at month start. */
export function seedBcsAttendanceHistory<T extends { peopleBySlot: Record<string, PersonInput> }>(data: T, knownDate?: string): T {
  if (!knownDate || !validCrewDate(knownDate)) return data;
  let changed = false;
  const peopleBySlot = { ...data.peopleBySlot };
  for (const [key, person] of Object.entries(peopleBySlot)) {
    if (person.attendancePeriods !== undefined || !person.fullName.trim() || !person.location.trim()) continue;
    peopleBySlot[key] = { ...person, attendancePeriods: seedAttendancePeriods(person, knownDate), attendanceHistoryFrom: knownDate };
    changed = true;
  }
  return changed ? { ...data, peopleBySlot } : data;
}

/** Insert a real status change; chronological future entries are never discarded. */
export function recordAttendanceStatus(history: readonly AttendancePeriod[], status: AttendanceStatus, date: string): AttendancePeriod[] {
  if (!validCrewDate(date)) return history.map((period) => ({ ...period }));
  const rows = restoreAttendancePeriods(history);
  const sameDay = rows.find((period) => period.startDate === date);
  const later = rows.find((period) => period.startDate > date);
  const previousDay = attendancePreviousDate(date);
  const next = rows.filter((period) => period.startDate !== date).map((period) => period.startDate < date && (period.endDate === undefined || period.endDate >= date)
    ? { ...period, endDate: previousDay } : period);
  if (!status.location.trim()) return restoreAttendancePeriods(next);
  const followingBoundary = later ? attendancePreviousDate(later.startDate) : undefined;
  const endDate = sameDay?.location === status.location ? sameDay.endDate ?? followingBoundary : followingBoundary;
  next.push({ id: sameDay?.id ?? crypto.randomUUID(), location: status.location, startDate: date,
    ...(endDate ? { endDate } : {}), ...(status.location === "НАВЧ" && status.trainingLocation ? { trainingLocation: status.trainingLocation } : {}) });
  return restoreAttendancePeriods(next);
}

/** Explicit history edits win; normal status changes update history atomically. */
export function recordPersonAttendanceChange(previous: PersonInput | undefined, person: PersonInput, date: string, knownDate?: string): PersonInput {
  const previousHistory = previous?.attendancePeriods;
  if (person.attendancePeriods !== undefined && JSON.stringify(person.attendancePeriods) !== JSON.stringify(previousHistory)) return withEditedAttendancePeriods({ ...person, attendanceHistoryFrom: attendanceHistoryBoundary(person.attendanceHistoryFrom ?? previous?.attendanceHistoryFrom, previousHistory ?? []) }, person.attendancePeriods, knownDate);
  const subtype = (value: PersonInput | undefined) => value?.location === "НАВЧ" ? value.trainingLocation : undefined;
  if (previous?.location === person.location && subtype(previous) === subtype(person)) return person;
  if (!validCrewDate(date)) return person;
  const history = person.attendancePeriods ?? previousHistory ?? (previous?.fullName.trim() ? seedAttendancePeriods(previous, knownDate) : []);
  const attendancePeriods = recordAttendanceStatus(history, person, date);
  const attendanceHistoryFrom = attendanceHistoryBoundary(person.attendanceHistoryFrom ?? previous?.attendanceHistoryFrom, [...history, ...attendancePeriods], date);
  return { ...person, attendancePeriods, ...(attendanceHistoryFrom ? { attendanceHistoryFrom } : {}) };
}

export function recordBcsAttendanceEdit<T extends { peopleBySlot: Record<string, PersonInput> }>(before: T, after: T, date: string, knownDate?: string): T {
  if (!validCrewDate(date)) return after;
  const identity = (person: PersonInput) => person.fullName.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk");
  const named = new Map<string, PersonInput[]>();
  Object.values(before.peopleBySlot).forEach((person) => { const name = identity(person); if (name) named.set(name, [...(named.get(name) ?? []), person]); });
  const nextCounts = new Map<string, number>();
  Object.values(after.peopleBySlot).forEach((person) => { const name = identity(person); if (name) nextCounts.set(name, (nextCounts.get(name) ?? 0) + 1); });
  let changed = false;
  const peopleBySlot = { ...after.peopleBySlot };
  for (const [key, person] of Object.entries(after.peopleBySlot)) {
    const matches = named.get(identity(person));
    const previous = matches?.length === 1 && nextCounts.get(identity(person)) === 1 ? matches[0] : before.peopleBySlot[key];
    const recorded = recordPersonAttendanceChange(previous, person, date, knownDate);
    if (recorded !== person) { peopleBySlot[key] = recorded; changed = true; }
  }
  return changed ? { ...after, peopleBySlot } : after;
}
