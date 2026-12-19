import { displayCrewDate, validCrewDate } from "./crewRegister";
import { shiftReportDate } from "./documentDate";
import template from "./pbdTemplate.json";

const marker = /\{\{([a-z_]+)\}\}/gu;
const normalize = (text: string) => text.replace(/[\u00ad\u200b\ufeff]/gu, "").trim().replace(/\s+/gu, " ");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const periodStart = "period_start_date";
const periodEnd = "period_end_date";

function compile(line: string, flags = "u") {
  const keys: string[] = [];
  const parts = normalize(line).split(marker);
  const pattern = parts.map((part, i) => {
    if (i % 2 === 0) return escape(part);
    keys.push(part);
    if (part === periodStart || part === periodEnd) return "(\\d{2}\\.\\d{2}\\.\\d{4})";
    return part === "unit_short_name" ? "(.+)" : "(\\d+|—)";
  }).join("");
  return { line, keys, match: new RegExp("^" + pattern + "$", flags) };
}

// Only the contiguous fixed form belongs to the accumulator. A following
// per-source detail header (and everything below it) belongs to the author.
function layout(id: string) {
  const start = template.paragraphs.findIndex((line) => line.startsWith(id + "."));
  const body = template.paragraphs.slice(start + 1);
  const end = body.findIndex((line) => /^\d+\./u.test(line) || line.includes("{{unit_short_name}}"));
  const lines = body.slice(0, end).filter(Boolean);
  const first = lines.findIndex((line) => line.includes("{{"));
  const last = lines.length - 1 - [...lines].reverse().findIndex((line) => line.includes("{{"));
  const rows = lines.slice(first, last + 1).map((line) => compile(line));
  const details = body[end]?.includes("{{unit_short_name}}") ? compile(body[end], "iu") : null;
  return { rows, before: lines.slice(0, first), after: lines.slice(last + 1), details };
}

const layouts = new Map(["1", "6.1", "6.2"].map((id) => [id, layout(id)]));

export interface FormTotals { text: string; extra: string[]; incomplete: boolean }

/** Sum only complete, ordered rows from the editor's form. A mismatch returns
 * null so callers can preserve the original source paragraphs for review. */
export function totalFormLines(id: string, inputs: string[], date: string): FormTotals | null {
  const form = layouts.get(id);
  if (!form || !form.rows.length || !inputs.length || !validCrewDate(date) || date === "2000-01-01") return null;
  const dates = new Map([[periodStart, displayCrewDate(shiftReportDate(date, -1))], [periodEnd, displayCrewDate(date)]]);
  const sums = new Map<string, number>();
  const missing = new Set<string>();
  const extras: string[][] = [];
  const labels: number[][] = [];

  for (const input of inputs) {
    const extra: string[] = [];
    const found: number[] = [];
    let index = 0;
    for (const original of input.split(/\r\n?|\n/u)) {
      const text = normalize(original);
      const row = form.rows[index];
      const match = row?.match.exec(text);
      if (!match) {
        // An identical pattern can legitimately occur twice at different
        // positions. Only the next expected row is allowed to consume it.
        if (form.rows.some((other) => other.match.test(text))) return null;
        const detail = form.details?.match.exec(text);
        // A modified period caption must not bypass date validation and then
        // get collapsed under another report's date by equipmentNotes.
        if (form.details && !detail && /^Втрати ОВТ (?:.* )?за період(?: |$)/iu.test(text)) return null;
        if (detail) {
          if (index !== form.rows.length) return null;
          if (form.details?.keys.some((key, i) => dates.has(key) && detail[i + 1] !== dates.get(key))) return null;
        }
        const label = index === 0 ? form.before[found.length]
          : index === form.rows.length && found.length >= form.before.length ? form.after[found.length - form.before.length] : undefined;
        if (label && text === normalize(label)) found.push(extra.length);
        extra.push(original);
        continue;
      }
      for (const [i, key] of row.keys.entries()) {
        const value = match[i + 1];
        if (dates.has(key)) {
          if (value !== dates.get(key)) return null;
        } else if (value === "—") {
          missing.add(key);
        } else {
          const sum = (sums.get(key) ?? 0) + Number(value);
          if (!Number.isSafeInteger(sum)) return null;
          sums.set(key, sum);
        }
      }
      index++;
    }
    if (index !== form.rows.length) return null;
    labels.push(found);
    extras.push(extra);
  }

  // Consolidate boilerplate only when every form actually contains it.
  const shared = labels.every((indices) => indices.length === form.before.length + form.after.length);
  const rows = form.rows.map(({ line }) => line.replace(marker, (_, key: string) =>
    dates.get(key) ?? (missing.has(key) ? "—" : String(sums.get(key)))));
  return {
    text: (shared ? [...form.before, ...rows, ...form.after] : rows).join("\n"),
    extra: extras.map((lines, i) => lines.filter((_, j) => !shared || !labels[i].includes(j)).join("\n").trim()),
    incomplete: missing.size > 0,
  };
}
