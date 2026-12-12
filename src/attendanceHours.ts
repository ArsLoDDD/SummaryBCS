import { displayCrewDate, validCrewDate } from "./crewRegister";
import { journalDate } from "./documentDate";
import { splitClockRange } from "./timeIntervals";

export interface AttendanceHours {
  date: string;
  start: string;
  end: string;
  repeats: number;
}

export function defaultHours(date = journalDate()): AttendanceHours {
  return { date, start: "00:00", end: "23:59", repeats: 1 };
}

export function validHours(input: unknown): input is AttendanceHours {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return false;
  const value = input as Record<string, unknown>;
  return Object.keys(value).every((key) => ["start", "end", "date", "repeats"].includes(key))
    && typeof value.start === "string" && typeof value.end === "string" && typeof value.date === "string"
    && typeof value.repeats === "number" && Number.isSafeInteger(value.repeats)
    && value.repeats >= 1 && value.repeats <= 1440 && validCrewDate(value.date)
    && [value.start, value.end].every((time) => /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time));
}

/** A time sheet contains only an ordered set of rows and calendar boundaries.
 * Every row occurs once before the next round starts. */
export function attendanceRows(settings: AttendanceHours, size: number) {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("Перевірте кількість осіб.");
  if (!validHours(settings)) throw new Error("Перевірте дату, час і кількість чергувань.");
  const { date, start, end, repeats } = settings;
  const ranges = splitClockRange(start, end, Math.max(1, size) * repeats);
  if (!size) return [];
  const dates = [date, new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10)];
  if (ranges.at(-1)?.endDay && !validCrewDate(dates[1])) throw new Error("Перевірте дату завершення.");
  return ranges.map(({ start, end, startDay, endDay }, i) => ({
    index: i % size,
    start, end,
    startDate: displayCrewDate(dates[startDay]), endDate: displayCrewDate(dates[endDay]),
  }));
}

export function hoursError(settings: AttendanceHours, size: number) {
  try { attendanceRows(settings, size); return ""; }
  catch (error) { return error instanceof Error ? error.message : "Перевірте години."; }
}

export function attendanceText(labels: string[], settings: AttendanceHours) {
  if (!labels.length || labels.some((label) => !label.trim()) || hoursError(settings, labels.length)) return "";
  const groups: string[][] = labels.map(() => []);
  for (const entry of attendanceRows(settings, labels.length)) {
    groups[entry.index].push("з " + entry.start + " год " + entry.startDate + " по " + entry.end + " год " + entry.endDate);
  }
  return labels.map((label, i) => label + " – " + groups[i].join(", ")).join(";\n");
}
