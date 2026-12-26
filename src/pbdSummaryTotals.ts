import { displayCrewDate, validCrewDate } from "./crewRegister";
import { shiftReportDate } from "./documentDate";
import template from "./pbdTemplate.json";

const marker = /\{\{([a-z_]+)\}\}/gu;
const normalize = (text: string) => text.replace(/[\u00ad\u200b\ufeff]/gu, "").trim().replace(/\s+/gu, " ");
// Normalize only the fixed-form matcher. Keep authored paragraphs verbatim.
const comparable = (line: string) => normalize(line)
  .replace(/[ʼ']/gu, "’")
  .replace("од. ланцет), пошкоджено", "од. ланцет, пошкоджено")
  .replace(/(\d{2}\.\d{2}\.) +(?=\d{4})/gu, "$1")
  .replace(/ –(?=\d)/gu, " – ")
  .replace(/ од(?=;|,|$)/gu, " од.")
  .replace(/ од\.[;,] пошкоджено/gu, " од. пошкоджено")
  .replace(/, з них:/gu, " з них:")
  .replace(/[;:.]$/u, "")
  .replace(/^Загальні втрати особового складу за минулу добу \(з 18:01 (?:год )?(\d{2}\.\d{2}\.\d{4}) по 18:00 (?:год )?(\d{2}\.\d{2}\.\d{4})\) склали /iu,
    "Загальні втрати особового складу за період з 18:01 год $1 по 18:00 год $2 склали ");

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const periodStart = "period_start_date";
const periodEnd = "period_end_date";

function compile(line: string, flags = "u") {
  const keys: string[] = [];
  const parts = comparable(line).split(marker);
  const pattern = parts.map((part, i) => {
    if (i % 2 === 0) return escape(part);
    keys.push(part);
    if (part === periodStart || part === periodEnd) return "(\\d{2}\\.\\d{2}\\.\\d{4})";
    return part === "unit_short_name" ? "(.+)" : "(\\d+|—)";
  }).join("");
  return { line, keys, match: new RegExp("^" + pattern + "$", flags) };
}

// The short and extended forms can have two slots in one Word paragraph.
// Recognize each slot once regardless of that paragraph boundary.
function separate(id: string, text: string) {
  if (id === "1") {
    const joined = /^(БпЛА\s+–[^\r\n]*?;)[ \u00a0]*(пункти\s+управління\/укриття[^\r\n]+)/imu.exec(text);
    if (!joined) return text;
    // Old editor forms append this row to the UAV line. The extended
    // form puts the same counters immediately before the depot row.
    const marker = /^(?=склади\s+боєприпасів\/ПММ)/imu;
    if (!marker.test(text)) return text;
    return text.replace(joined[0], () => joined[1]).replace(marker, () => joined[2] + "\n");
  }
  if (id === "6.1") return text.replace(/^(Бойові[^\r\n]*?:)[ \u00a0]*(?=санітарні\s+бойові)/gimu, "$1\n");
  return text.replace(/^(засоби\s+РЕБ[^\r\n]*?;)[ \u00a0]*(?=засоби\s+зв[’ʼ']язку)/gimu, "$1\n");
}

// Rows present in the battalion form but optional in company reports. A
// missing row is distinct from a zero reported by the originating unit.
const damage = (name: string, key: string) =>
  name + " – {{" + key + "}} од., з них: знищено – {{" + key + "_destroyed}} од.; пошкоджено – {{" + key + "_damaged}} од.;";
const power = (key: string) =>
  "Електропідстанції — {{" + key + "}} з них: знищено – {{" + key + "_destroyed}} од.; пошкоджено – {{" + key + "_damaged}} од.";
const extensions = new Map<string, string[]>([
  ["enemy_tanks", [damage("САУ", "enemy_spg")]],
  ["enemy_vehicles", [damage("МТТ", "enemy_mtt")]],
  ["enemy_uav", [damage("БпЛА (ждун)", "enemy_waiting_uav")]],
  ["enemy_ammo_depots", [power("enemy_power"), "Логістичні шляхи – {{enemy_routes}}."]],
  ["own_personnel_missing", ["Інші – {{own_other_temporary}}, з них:", "санітарні інші – {{own_other_wounded}};"]],
  ["own_uav", [power("own_power")]],
]);

// Only the contiguous fixed form belongs to the accumulator. A following
// per-source detail header (and everything below it) belongs to the author.
function layout(id: string) {
  const start = template.paragraphs.findIndex((line) => line.startsWith(id + "."));
  const body = template.paragraphs.slice(start + 1);
  const end = body.findIndex((line) => /^\d+\./u.test(line) || line.includes("{{unit_short_name}}"));
  const lines = body.slice(0, end).filter(Boolean);
  const first = lines.findIndex((line) => line.includes("{{"));
  const last = lines.length - 1 - [...lines].reverse().findIndex((line) => line.includes("{{"));
  const original = lines.slice(first, last + 1);
  const fixed = separate(id, original.join("\n")).split("\n").map((line) => compile(line));
  const optional = new Map(fixed.flatMap((row) =>
    (extensions.get(row.keys[0]) ?? []).map((line) => [line, compile(line, "iu")] as const)));
  const details = body[end]?.includes("{{unit_short_name}}") ? compile(body[end], "iu") : null;
  return { rows: fixed, original, optional, before: lines.slice(0, first), after: lines.slice(last + 1), details };
}

const layouts = new Map(["1", "6.1", "6.2"].map((id) => [id, layout(id)]));

export interface FormTotals { text: string; extra: string[]; incomplete: boolean; absentRows?: number; inconsistent?: boolean }
interface FormOptions { battalion?: boolean; zeroAbsent?: boolean }

/** Sum only complete, ordered rows from the editor's form. A mismatch returns
 * null so callers can preserve the original source paragraphs for review. */
export function totalFormLines(id: string, inputs: string[], date: string, options: FormOptions = {}): FormTotals | null {
  const form = layouts.get(id);
  if (!form || !form.rows.length || !inputs.length || !validCrewDate(date) || date === "2000-01-01") return null;
  const dates = new Map([[periodStart, displayCrewDate(shiftReportDate(date, -1))], [periodEnd, displayCrewDate(date)]]);
  const sums = new Map<string, number>();
  const missing = new Set<string>();
  const extras: string[][] = [];
  const labels: number[][] = [];
  const optionalCounts = new Map<string, number>();
  let inconsistent = false;

  for (const input of inputs) {
    const extra: string[] = [];
    const found: number[] = [];
    let index = 0;
    const seen = new Set<string>();
    for (const original of separate(id, input).split(/\r\n?|\n/u)) {
      const text = comparable(original);
      let row = form.rows[index];
      let match = row?.match.exec(text);
      const required = !!match;
      if (!match) {
        for (const [line, optional] of form.optional) {
          match = optional.match.exec(text);
          if (!match) continue;
          if (seen.has(line)) return null;
          seen.add(line);
          optionalCounts.set(line, (optionalCounts.get(line) ?? 0) + 1);
          row = optional;
          break;
        }
      }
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
        if (label && text === comparable(label)) found.push(extra.length);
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
      if (row.keys[0] === "own_equipment_total" && !match.includes("—")
        && Number(match[1]) !== Number(match[2]) + Number(match[3]) + Number(match[4])) inconsistent = true;
      if (required) index++;
    }
    if (index !== form.rows.length) return null;
    labels.push(found);
    extras.push(extra);
  }

  // Consolidate boilerplate only when every form actually contains it.
  const shared = labels.every((indices) => indices.length === form.before.length + form.after.length);
  let absentRows = 0;
  const extended = options.battalion || optionalCounts.size;
  const layout = extended ? form.rows.flatMap((row) => [
    row.line, ...(extensions.get(row.keys[0]) ?? []).filter((line) => options.battalion || optionalCounts.has(line)),
  ]) : form.original;
  const rows = layout.map((line) => {
    if (options.battalion && id === "6.1") {
      line = line.replace("за період з 18:01 год {{period_start_date}} по 18:00 год {{period_end_date}}",
        "за минулу добу (з 18:01 {{period_start_date}} по 18:00 {{period_end_date}})")
        .replace(/^СЗЧ (.+);$/u, "СЗЧ $1.");
    }
    if (options.battalion && id === "1") {
      line = line.replace("од. ланцет, пошкоджено", "од. ланцет), пошкоджено");
    }
    const count = optionalCounts.get(line) ?? 0;
    if (form.optional.has(line) && count < inputs.length) {
      absentRows++;
      if (options.zeroAbsent) return line.replace(marker, (_, key: string) =>
        missing.has(key) ? "—" : String(sums.get(key) ?? 0));
      for (const key of form.optional.get(line)!.keys) missing.add(key);
    }
    return line.replace(marker, (_, key: string) =>
      dates.get(key) ?? (missing.has(key) ? "—" : String(sums.get(key))));
  });
  return {
    ...(absentRows && { absentRows }),
    ...(inconsistent && { inconsistent }),
    text: (shared ? [...form.before, ...rows, ...form.after] : rows).join("\n"),
    extra: extras.map((lines, i) => lines.filter((_, j) => !shared || !labels[i].includes(j)).join("\n").trim()),
    incomplete: missing.size > 0,
  };
}

// Recover the individual counters of a single form without summing anything.
// Preserve unrecognised lines and out-of-period captions for manual review.
// Two identically labelled rows in a damaged form are not interchangeable.
export function readPbdFormFields(id: "1" | "6.1" | "6.2", input: string, date: string) {
  const form = layouts.get(id)!;
  const dates = new Map([[periodStart, displayCrewDate(shiftReportDate(date, -1))], [periodEnd, displayCrewDate(date)]]);
  const values: Record<string, string> = {};
  const extra: string[] = [];
  let index = 0;
  let matched = 0;
  let before = 0;
  let after = 0;
  for (const line of separate(id, input).split(/\r\n?|\n/u)) {
    const text = comparable(line);
    if (!text) continue;
    if (!index && before < form.before.length && text === comparable(form.before[before])) { before++; continue; }
    if (index === form.rows.length && after < form.after.length && text === comparable(form.after[after])) { after++; continue; }
    let row = form.rows[index];
    let match = row?.match.exec(text);
    if (!match) {
      // Continue past a missing row only for a label unique in this form.
      // In particular, do not guess which of the two «Бойові» rows this is.
      const candidates = form.rows.filter((other) => other.match.test(text));
      if (candidates.length === 1 && form.rows.indexOf(candidates[0]) > index) {
        row = candidates[0];
        match = row.match.exec(text);
        index = form.rows.indexOf(row);
      }
    }
    if (!match || row.keys.some((key, i) => dates.has(key) && match[i + 1] !== dates.get(key))) {
      extra.push(line);
      continue;
    }
    for (const [i, key] of row.keys.entries()) {
      if (!dates.has(key) && match[i + 1] !== "—") values[key] = match[i + 1];
    }
    index++;
    matched++;
  }
  return { values, extra: extra.join("\n"), complete: matched === form.rows.length };
}
