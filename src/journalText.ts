import { displayCrewDate, validCrewDate } from "./crewRegister";
import { shiftPbdDate } from "./pbdModel";
import { isPbdStripCaption, operationRows } from "./pbdStripCaptions";

export interface JournalWindow { date: string; from: string; to: string }

const clock = /^([01]?\d|2[0-3]):[0-5]\d$/u;
const iso = (value: string) => value.split(".").reverse().join("-");
const range = /(?<![\p{L}\d])(?:(?:із|з)\s+)?(\d{1,2}:\d\d)(?:\s+год\.?)?(?:\s+(\d\d\.\d\d\.\d{4})(?:\s+року)?)?\s*(?:по|до|[-–—])\s*(\d{1,2}:\d\d)(?:\s+год\.?)?(?:\s+(\d\d\.\d\d\.\d{4})(?:\s+року)?)?(?!\d)/giu;
const point = /(?<!\d)(?:(\d\d\.\d\d\.\d{4})\s+(?:о\s+)?(\d{1,2}:\d\d)|(\d{1,2}:\d\d)(?:\s+год\.?)?(?:\s+(\d\d\.\d\d\.\d{4}))?)(?!\d)/giu;
const dateOnly = /^[-–—•]?\s*(\d\d\.\d\d\.\d{4})(?!\d)/u;
// Unrecognised dates are ambiguous. References to orders ("від ...") are
// part of the wording, not an additional activity date.
const unresolved = /\d{1,2}:\d+|(?<!\d)(?<!від\s+)(?:\d{1,2}\.\d{1,2}\.\d{4}|\d{4}-\d\d-\d\d)/iu;
const crewStart = /^(?:(?:із|зі?) (?:стартової позиції|позиції старту) |екіпаж(?:ем)? .+:$)/iu;
const flightResult = /(?:здійснено вильоти|вильоти не здійснювалися|відомості про вильоти)/iu;
const aggregate = /(?:\d+\s*(?:раз(?:и|ів)?|вильот\p{L}*|шт\.?|од\.?|осіб|боєприпас\p{L}*|обстріл\p{L}*)(?!\p{L})|(?:кількості|всього|усього|разом|витрачено|втрачено)\s*[:–—-]?\s*\d+)/iu;

// A clock without a date occurs only once in an 18:01–18:00 report.
function stamp(time: string, date: string | undefined, window: JournalWindow) {
  if (!clock.test(time) || date && !validCrewDate(iso(date))) return;
  const hhmm = time.padStart(5, "0");
  const offset = (window.from >= "18:01" ? 1 : 0) - (hhmm >= "18:01" ? 1 : 0);
  return (date ? iso(date) : shiftPbdDate(window.date, offset)) + "T" + hhmm;
}

function clipped(match: RegExpMatchArray, window: JournalWindow) {
  const start = stamp(match[1], match[2], window);
  const end = stamp(match[3], match[4], window);
  if (!start || !end || start > end) return;
  const from = window.date + "T" + window.from;
  const to = window.date + "T" + window.to;
  const date = displayCrewDate(window.date);
  const text = start > to || end < from ? "" : "з " + (start < from ? window.from : start.slice(-5))
    + " год " + date + " по " + (end > to ? window.to : end.slice(-5)) + " год " + date;
  return { start, end, text };
}

// Empty means confidently outside the window. Undefined needs human review.
function timedLine(line: string, window: JournalWindow, allowProse = false): string | undefined {
  const spans = [...line.matchAll(range)];
  if (spans.length) {
    const first = spans[0];
    const last = spans[spans.length - 1];
    const before = line.slice(0, first.index);
    const after = line.slice(last.index! + last[0].length);
    if (unresolved.test(before) || unresolved.test(after)) return;
    const counted = aggregate.test(before) || aggregate.test(after);
    const kept: string[] = [];
    for (const [i, span] of spans.entries()) {
      const prev = spans[i - 1];
      if (prev && !/^\s*[,;]\s*$/u.test(line.slice(prev.index! + prev[0].length, span.index))) return;
      const result = clipped(span, window);
      if (!result) return;
      if (counted && (spans.length > 1 || result.start < window.date + "T" + window.from || result.end > window.date + "T" + window.to)) return;
      if (result.text) kept.push(result.text);
    }
    if (!kept.length) return "";
    return (kept.length === 1 ? before.replace(/періоди\s+$/iu, "період ") : before) + kept.join("; ") + after;
  }
  const points = [...line.matchAll(point)];
  if (points.length) {
    if (unresolved.test(line.replace(point, ""))) return;
    const matches = points.map((item) => {
      const value = stamp(item[2] || item[3], item[1] || item[4], window);
      return value && value >= window.date + "T" + window.from && value <= window.date + "T" + window.to;
    });
    if (matches.every(Boolean)) return line;
    if (matches.every((item) => item === false)) return "";
    return;
  }
  const day = dateOnly.exec(line)?.[1];
  if (day) return !validCrewDate(iso(day)) ? undefined : iso(day) === window.date ? line : "";
  if (aggregate.test(line) || unresolved.test(line) || /не вказано/iu.test(line)) return;
  return allowProse ? line : undefined;
}

// Word keeps a report-wide result after each crew. Only a complete, consistent
// list can establish the number of flights in the selected part of the report.
function flightLine(line: string, window: JournalWindow) {
  const span = [...line.matchAll(range)][0];
  const period = span && clipped(span, window);
  if (span && (!period || unresolved.test(line.slice(0, span.index)))) return;
  const tail = span ? line.slice(span.index! + span[0].length).trim() : line;
  const flights: string[] = [];
  if (/^вильоти не здійснювалися[.;]?$/iu.test(tail)) {
    if (!period) return;
  } else {
    const list = /^здійснено вильоти [ув] кількості (\d+)\s*:\s*(.+)$/iu.exec(tail);
    if (!list) return;
    const entries = list[2].replace(/[.;]$/u, "").split(/\s*[,;]\s*/u);
    if (entries.length !== Number(list[1])) return;
    for (const entry of entries) {
      const item = /^(\d\d\.\d\d\.\d{4}) о (\d{1,2}:\d\d)(?: год\.?)?$/iu.exec(entry);
      if (!item) return;
      const when = stamp(item[2], item[1], window);
      if (!when || period && (when < period.start || when > period.end)) return;
      if (when >= window.date + "T" + window.from && when <= window.date + "T" + window.to) flights.push(entry);
    }
  }
  const prefix = period ? line.slice(0, span.index) + period.text + " " : "";
  const text = flights.length ? "здійснено вильоти у кількості " + flights.length + ": " + flights.join(", ") + "." : "вильоти не здійснювалися.";
  return { text: period?.text === "" ? "" : prefix + text, count: flights.length };
}

// A result can span the entire report even if this crew worked only one
// shift. Its heading belongs in the journal only for actual work or flights.
function crewBlock(lines: string[], start: number, window: JournalWindow) {
  let end = start;
  let header = crewStart.test(lines[start]) ? lines[start] : "";
  if (header && !header.endsWith(":") && /^екіпажем /iu.test(lines[end + 1])) header += " " + lines[++end];
  const members: string[] = [];
  const withheld: string[] = [];
  const memberStart = end;
  while (header && /^[-–—•](?!\s*\d{1,2}[:.])/u.test(lines[end + 1])) {
    const source = lines[++end];
    const member = source.search(range) < 0 ? undefined : timedLine(source, window);
    if (member === undefined) withheld.push(source);
    else if (member) members.push(member);
  }
  const source = !header ? lines[start] : flightResult.test(lines[end + 1]) ? lines[++end] : "";
  const result = source ? flightLine(source, window) : undefined;
  if (source && !result) withheld.push(source);
  const hasReview = withheld.length > 0 || (header && end === memberStart);
  const review = hasReview ? [header, ...withheld].filter(Boolean).join("\n") : "";
  const uncertain = !result && (!!source || !/охорона майна/iu.test(header) && !!(members.length || review));
  const rows = members.length || result?.count || !header
    ? [header, ...members, result?.text ?? ""].filter(Boolean) : [];
  return { end, rows, review, uncertain, count: result?.text ? result.count : undefined };
}

export function journalText(text: string, window: JournalWindow, field: string): {
  text: string; review: string[]; flights: number | undefined;
} {
  const operations = field === "flight_operations";
  const lines = (operations ? operationRows(text).map((row) => row.text) : text.split(/\r\n?|\n/u))
    .map((line) => line.replace(/\s+/gu, " ").trim()).filter(Boolean);
  const allowProse = field !== "ammunition_expenses" && window.from === "00:00" && !lines.some((line) => dateOnly.test(line) || line.search(point) >= 0);
  const out: string[] = [];
  const review: string[] = [];
  let flights: number | undefined;
  let uncertain = false;
  let caption = "";
  let heading = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (operations && isPbdStripCaption(line)) {
      caption = line;
      continue;
    }
    if (operations && (crewStart.test(line) || flightResult.test(line))) {
      const crew = crewBlock(lines, i, window);
      i = crew.end;
      if (crew.review) review.push(crew.review);
      if (crew.uncertain) uncertain = true;
      if (crew.count !== undefined) flights = (flights ?? 0) + crew.count;
      if (crew.rows.length) {
        if (caption) out.push(caption);
        caption = "";
        out.push(...crew.rows);
      }
      continue;
    }

    // A following event is independent of the last crew, even if that crew
    // had no activity in this window.
    caption = "";
    if (line.search(range) < 0) heading = "";
    const projected = timedLine(line, window, allowProse);
    if (line.endsWith(":") && !dateOnly.test(line) && line.search(point) < 0 && lines[i + 1]?.search(range) >= 0) {
      heading = line;
      continue;
    }
    // A dated event can have its list of names on the following paragraphs.
    const block = [line];
    const kept = [projected];
    if (line.endsWith(":") && (dateOnly.test(line) || line.search(point) >= 0) && line.search(range) < 0) {
      while (i + 1 < lines.length && !crewStart.test(lines[i + 1]) && !isPbdStripCaption(lines[i + 1])
        && !dateOnly.test(lines[i + 1]) && lines[i + 1].search(point) < 0) {
        const name = lines[++i];
        block.push(name);
        if (name.endsWith(":") && lines[i + 1]?.search(range) >= 0) {
          const periods: string[] = [];
          while (/^[-–—•]\s*[ву] період /iu.test(lines[i + 1])) {
            const row = lines[++i];
            block.push(row);
            const clippedRow = timedLine(row, window);
            if (clippedRow === undefined || clippedRow && !projected) review.push([line, name, row].join("\n"));
            else if (clippedRow) periods.push(clippedRow);
          }
          if (periods.length) kept.push(name, ...periods);
        } else kept.push(name);
      }
    }
    if (projected === undefined) {
      if (operations && /вильот|здійснювалися \d+/iu.test(line)) uncertain = true;
      review.push(block.join("\n"));
    } else if (projected) {
      if (heading) out.push(heading);
      heading = "";
      out.push(kept.join("\n"));
    }
  }
  return { text: out.join("\n"), review, flights: uncertain ? undefined : flights };
}
