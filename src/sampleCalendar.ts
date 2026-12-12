import { validCrewDate } from "./crewRegister";
import { journalDate } from "./documentDate";

// The index is an offset into the original string, including CRLF. Leave existing markers opaque.
const samples = /\{\{[^{}\r\n]{1,128}\}\}|(?<!\d)(?:(?<!\d\.)\d{1,2}\.\d{1,2}\.(?:\d{4}|\d{2})(?!\.\d)|(?:[01]?\d|2[0-3]):[0-5]\d)(?!\d)/gu;
const day = 86_400_000;

export function fieldValue(stamp: string): string {
  if (stamp.includes(":")) return stamp.padStart(5, "0");
  const [d, m, y] = stamp.split(".");
  return [y.length === 2 ? "20" + y : y, m.padStart(2, "0"), d.padStart(2, "0")].join("-");
}

function inOriginalFormat(stamp: string, value: string): string {
  if (stamp.includes(":")) return stamp.length === 4 ? value.replace(/^0/u, "") : value;
  const [d, m, y] = stamp.split(".");
  const [year, month, date] = value.split("-");
  return [d.length === 1 ? Number(date) : date, m.length === 1 ? Number(month) : month,
    y.length === 2 && year.startsWith("20") ? year.slice(2) : year].join(".");
}

export function dateFields(pattern: string) {
  const fields = [];
  let date = 0, time = 0;
  for (const match of pattern.matchAll(samples)) {
    const stamp = match[0];
    if (stamp.startsWith("{{")) continue;
    const isDate = stamp.includes(".");
    fields.push({ start: match.index, stamp, isDate, label: isDate ? "Дата " + (++date) : "Час " + (++time) });
  }
  return fields;
}

export function sampleDates(pattern: string) {
  const count = new Map<string, number>();
  for (const { stamp } of dateFields(pattern)) count.set(stamp, (count.get(stamp) ?? 0) + 1);
  return [...count].sort(([a], [b]) => Number(b.includes(".")) - Number(a.includes(".")));
}

/** Called only for a fresh template. Adjacent calendar days stay adjacent across
 * midnight. Calendar arithmetic in UTC is independent of daylight saving changes.
 */
export function defaultSampleDates(pattern: string, today = journalDate()): string {
  if (!validCrewDate(today)) return pattern;
  const dates = new Set(dateFields(pattern).filter((field) => field.isDate).map(({ stamp }) => fieldValue(stamp)).filter(validCrewDate));
  const replacements = new Map<string, string>();
  let previous: number | undefined, shift = 0;
  for (const date of [...dates].sort()) {
    const source = Date.parse(date);
    shift = previous !== undefined && source - previous === day ? shift + day : 0;
    const current = new Date(Date.parse(today) + shift).toISOString().slice(0, 10);
    if (!validCrewDate(current)) return pattern;
    replacements.set(date, current);
    previous = source;
  }
  return pattern.replace(samples, (stamp) => {
    if (stamp.startsWith("{{") || stamp.includes(":")) return stamp;
    const next = replacements.get(fieldValue(stamp));
    return next ? inOriginalFormat(stamp, next) : stamp;
  });
}

/** Set one occurrence by its exact position or update all identical values on request. */
export function changeSampleDate(pattern: string, original: string, value: string, start?: number) {
  if (original.includes(":") ? !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value) : !validCrewDate(value)) return pattern;
  return pattern.replace(samples, (part, index) =>
    part === original && !part.startsWith("{{") && (start === undefined || start === index) ? inOriginalFormat(part, value) : part);
}
