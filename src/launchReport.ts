import { flightMatcher } from "./anonFlights";
import { validCrewDate } from "./crewRegister";
import { bkMarker, checkExpenses, readBkItems } from "./pbdExpenseCheck";
import { pbdHeadingNumber, type ImportedPbdText } from "./pbdSummaryParse";
import { stripCaption } from "./pbdStripCaptions";
import { pbdPeriodBounds } from "./pbdStructured";
import { summaryDocument, summaryFileName, type PbdSummaryState } from "./pbdSummaryModel";

export interface LaunchEntry {
  unit: string; date: string; time: string; name: string; serial: string; ammunition: string;
  line: number; excluded: boolean;
}
export interface LaunchReport {
  fileName: string; fingerprint: string; date: string; number: string; entries: LaunchEntry[];
  warnings: string[]; reviewed: boolean;
}

const clean = (s: string) => s.replace(/[\u00ad\u200b\ufeff]/gu, "").replace(/\s+/gu, " ").trim();
const iso = (date: string) => date.split(".").reverse().join("-");
const unitPattern = /(?:^|[ (])(\d+\s*(?:РУБАК|РУБпАК|рота|взвод)|ПІДР-ТЕСТ-\d+)(?=$|[ ,:.«)])/iu;
const record = /^(?:\d{1,4}[.)]\s*)?((?:[01]?\d|2[0-3]):[0-5]\d)(?:\s*год\.?)?(?:\s*\(?(\d{2}\.\d{2}\.\d{4})\)?)?[\s,–—-]+/iu;
const serial = /(?:[sсc]\s*[./\\-]?\s*[nн](?!\p{L})|(?:заводський|серійний)\s*(?:номер)?|серійник|зав\.|сер\.)\s*[:№#= -]*[«"“]?([\p{L}\d][\p{L}\d./_‐‑–—-]*)/iu;

function headerInfo(lines: string[]) {
  const starts = lines.flatMap((line, index) => /^ПІДСУМКОВЕ (?:БОЙОВЕ )?ДОНЕСЕННЯ(?: |$)/iu.test(line) ? [index] : []);
  if (starts.length !== 1) throw new Error("Потрібне одне підсумкове донесення в кожному файлі.");
  const first = starts[0];
  let header = lines[first];
  for (let i = first + 1; i < Math.min(lines.length, first + 5); i++) {
    if (pbdHeadingNumber(lines[i]) || /^\d{1,2}[.)]\s/u.test(lines[i]) || /18[:.]00 (?:год\.? )?\d\d\.\d\d\.\d{4}/u.test(header)) break;
    header += " " + lines[i];
  }
  const date = iso(/18[:.]00 (?:год\.? )?(\d\d\.\d\d\.\d{4})/u.exec(header)?.[1]
    ?? /(?<!\d)\d{2}\.\d{2}\.\d{4}(?!\d)/u.exec(header)?.[0] ?? "");
  if (!validCrewDate(date)) throw new Error("Перевірте звітну дату в заголовку ПБД.");
  const id = /ДОНЕСЕННЯ\s*(?:ДСК\s*)?(?:№\s*)?([\p{L}\d]+(?:(?:[._]|\s*[-/]\s*)[\p{L}\d]+)*(?:\s+ДСК)?)(?=[\s.,;]|$)/iu.exec(header)?.[1] ?? "";
  const number = /\d/u.test(id) && !/^\d{2}\.\d{2}\.\d{4}$/u.test(id) ? id : "";
  const titleUnit = /командира\s+([^,]+?)(?=,| КСП | \d{1,2}[:.]\d{2}|$)/iu.exec(header)?.[1] ?? "";
  return { date, number, titleUnit, first };
}

function reportSections(lines: string[]) {
  const captions = lines.map((line) => pbdHeadingNumber(line));
  const start = captions.indexOf("3.3");
  if (start < 0 || start !== captions.lastIndexOf("3.3")) throw new Error("Не знайдено однозначного початку пункту 3.3.");
  const end = captions.findIndex((id, i) => i > start && (Number(id) > 3.3 || /^3\.[45][.)]?\s+\p{L}/u.test(lines[i])));
  const ledger = captions.indexOf("7", start);
  const after = captions.findIndex((id, i) => i > ledger && !!id && Number(id) >= 8);
  return { start, end: end < 0 ? lines.length : end, ledger, after: after < 0 ? lines.length : after };
}

// Only timed, individual entries are candidates. A serial on a crew roster,
// a total, or a list of duty hours is never a basis for retiring an asset.
function readRecord(text: string, unit: string, line: number): LaunchEntry | undefined {
  const stamp = record.exec(text);
  if (!stamp) return;
  const hits = flightMatcher()(text);
  const found = hits.find((h) => h.kind === "aircraft");
  const names = hits.filter((h) => h.kind === "serial").map((h) => text.slice(h.start, h.end));
  const tail = text.slice(stamp[0].length);
  const fallback = serial.exec(tail);
  if (/^(?:\d{1,2}:\d{2}|чергування|позмінн|облік|зміна|перевірка|інвентаризація)/iu.test(tail)) return;
  if (!found && !bkMarker.test(tail) && !/(?:БпЛА|БпАК|FPV|дрон|безпілотн)/iu.test(tail)) return;
  const name = found ? text.slice(found.start, found.end)
    : /^(?:(?:БпЛА|дрон)\s*)?[«“"]([^»”"]+)[»”"]/iu.exec(tail)?.[1] ?? "";
  const rawSerial = names.length ? names.join(", ") : fallback?.[1] ?? "";
  const value = /^(?:б\/н|н\/д|немає|відсутній|невідомий)\.?$/iu.test(rawSerial) ? "" : rawSerial.replace(/\.$/u, "");
  let unresolved = false;
  const items = readBkItems(text, false, () => { unresolved = true; }).map((p) =>
    text.slice(p.start, p.end) + (p.count === 1 ? "" : " — " + (p.count ?? "?") + " шт."));
  if (unresolved) items.push("?");
  const ammunition = items.join("; ");
  const date = iso(stamp[2] ?? "");
  return { unit, date: validCrewDate(date) ? date : "", time: stamp[1].padStart(5, "0"), name,
    serial: value, ammunition: ammunition || (bkMarker.test(text) && !/відсутн|немає|не було/iu.test(text) ? "?" : ""),
    line, excluded: /багаторазов/iu.test(tail.split(/[;«"]/u, 1)[0]) };
}

function findUnit(text: string, units: string[]) {
  const normalized = text.toLocaleLowerCase("uk-UA").replace(/[,:;«»()]/gu, " ").replace(/\s+/gu, " ");
  const fromList = units.filter((unit) => (" " + normalized + " ").includes(" " + unit.toLocaleLowerCase("uk-UA") + " "));
  const matches = [...new Set([...text.matchAll(new RegExp(unitPattern.source, "giu"))].map((m) => m[1]))];
  if (fromList.length > 1 || matches.length > 1 && !fromList.length) return "";
  if (fromList.length === 1) return fromList[0];
  return matches.length === 1 ? matches[0] : "";
}

export function parseLaunchReport(input: ImportedPbdText, knownUnits: string[] = []): LaunchReport {
  const rows = input.paragraphs.flatMap((p) => p.split(/\r\n?|\n/u));
  const lines = rows.map(clean);
  const { date, number, titleUnit, first } = headerInfo(lines);
  const { start, end, ledger, after } = reportSections(lines);
  const units = new Set(knownUnits.map(clean));
  const composition = lines.findIndex((line) => /^Склад та бойовий порядок[.:]?$/iu.test(line));
  if (composition >= 0 && composition < start) for (const line of lines.slice(composition + 1, start)) {
    if (/^(?:Укомплектованість|Управління підрозділами|Положення підрозділів|3[.)])/iu.test(line)) break;
    const label = /^([^:]{1,80}):/u.exec(line)?.[1];
    if (label && !/^\d+$/u.test(label)) units.add(label.trim());
  }
  const candidates = [...units].filter(Boolean);
  const summary = candidates.length > 1 || lines.slice(0, first).some((line) => /5\.18\s*\/\s*КЦ/iu.test(line))
    || lines.slice(0, start).some((line) => /^У складі .+:/iu.test(line));
  const defaultUnit = summary ? "" : findUnit(titleUnit, candidates) || candidates[0] || titleUnit;
  const entries = readEntries(lines, start, end, candidates, defaultUnit);
  const warnings: string[] = [];
  if (entries.length) {
    if (ledger < 0) warnings.push("Немає пункту 7. Перевірте витрати вручну.");
    else {
      for (const issue of checkExpenses(rows.slice(start + 1, end).join("\n"), rows.slice(ledger, after).join("\n"))) {
        warnings.push(issue.message);
      }
    }
    const period = pbdPeriodBounds(date);
    for (const e of entries) {
      const stamp = e.date + e.time;
      if (e.date && (stamp < period.startDate + period.startTime || stamp > period.endDate + period.endTime)) {
        warnings.push("Рядок " + e.line + ". Час пуску поза звітним періодом. Перевірте дату і час.");
      }
    }
  }
  return { fileName: input.fileName, fingerprint: input.fingerprint, date, number, entries, warnings, reviewed: false };
}

function readEntries(lines: string[], start: number, end: number, candidates: string[], defaultUnit: string) {
  let parent = defaultUnit, unit = defaultUnit;
  const entries: LaunchEntry[] = [];
  for (let i = start + 1; i < end; i++) {
    let text = lines[i];
    if (!text) continue;
    if (stripCaption(text)) { parent = unit = defaultUnit; continue; }
    if (!record.test(text)) {
      const caption = /^([^:]{1,80}):$/u.exec(text)?.[1];
      if (caption && (candidates.includes(caption) || unitPattern.exec(caption)?.[1] === caption)) parent = unit = caption;
      const crew = /(?:^|\s)екіпаж(?:ем|у|а)?\s+(.+)/iu.exec(text);
      if (crew) {
        const owner = findUnit(crew[1], candidates);
        unit = owner || (unitPattern.test(crew[1]) ? "" : parent);
      }
      continue;
    }
    const line = i + 1;
    while (i + 1 < end && i - line < 10 && !record.test(lines[i + 1])) {
      const next = lines[i + 1];
      const followsLabel = /(?:[sсc]\s*[./\\]?\s*[nн]|серійний номер|заводський номер)\s*[:№]$/iu.test(text)
        && /^[\p{L}\d._/‐‑–—-]+(?:[;,.]|$)/u.test(next);
      if (!followsLabel && !/^(?:[;,]?\s*(?:[sсc]\s*[./\\]?\s*[nн]\s*[:№]|серійний|заводський|б\s*[/\\]?\s*к\s*:)|[зі]\s+.{0,90}камер)/iu.test(next)) break;
      text += " " + lines[++i];
    }
    for (const fragment of text.split(/(?<=;)\s*(?=(?:\d+[.)]\s*)?\d\d?:\d\d\s*\(\d\d\.\d\d\.\d{4}\))/u)) {
      const entry = readRecord(fragment, unit, line);
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

// The current summary also has access to the original companies. Recover
// missing group labels only for an unambiguous match with an original row.
export function currentLaunchReport(draft: PbdSummaryState) {
  if (!draft.sources.length) throw new Error("Немає вихідних донесень.");
  const report = parseLaunchReport({ fileName: summaryFileName(draft), fingerprint: "current:" + draft.sources[0].date,
    paragraphs: summaryDocument(draft).lines.map((p) => p.text) }, draft.sources.map((s) => s.unit));
  const key = (row: LaunchEntry) => JSON.stringify([row.date, row.time, row.serial.toUpperCase()]);
  const owners = new Map<string, string>();
  for (const source of draft.sources) {
    const lines = (source.sections["3.3"] ?? "").split(/\r\n?|\n/u).map(clean);
    for (const row of readEntries(lines, -1, lines.length, [], source.unit)) {
      if (!row.serial || !row.date) continue;
      const id = key(row);
      owners.set(id, owners.has(id) ? "" : source.unit);
    }
  }
  for (const row of report.entries) {
    const source = owners.get(key(row));
    if (!row.unit && source) row.unit = source;
    if (source && row.unit.toUpperCase() !== source.toUpperCase()) {
      report.warnings.push("Рядок " + row.line + ". У зведенні та вихідному ПБД різні підрозділи. Перевірте «" + row.unit + "» і «" + source + "».");
    }
  }
  if (draft.review.some((section) => section === "3.3" || section === "7")) report.warnings.push("У зведеному ПБД змінилися джерела. Звірте ручні правки у п. 3.3 і 7.");
  return report;
}
