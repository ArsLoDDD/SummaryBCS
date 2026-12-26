import { rankGroup } from "./bcsRanks";
import type { PbdDay } from "./pbdModel";
import { includedPbdMembers } from "./pbdStructured";
import { isPbdStripCaption, normalizePbdPosition } from "./pbdStripCaptions";
import type { PbdSummarySource } from "./pbdSummaryParse";

export interface CrewOverviewRow {
  unit: string;
  crew: string;
  position: string;
  members: string[];
}

const compact = (s: string) => s.replace(/[\u00ad\u200b\ufeff]/gu, "").replace(/\s+/gu, " ").trim();
const key = (s: string) => compact(s).toLocaleLowerCase("uk-UA").replace(/[’ʼ]/gu, "'");
const field = (s = "") => /не вказано$|^не заповнено$/iu.test(s) ? "" : s.trim();
const positionLabel = /(?:^|\s)позиці[їяю](?: старту)?\s*[:–—-]?\s*(?:(?:БпАК|БпЛА) "[^"]+"\s*[-–—]\s*)?"([^"]*)"/iu;
const crewLabel = /(?:^|\s)екіпаж(?:ем|у|а)?(?=[\s:"])\s*:?\s*([^"():;]{0,120}?)\s*"([^"]*)"/iu;
const unitAfterName = /^\s*((?:\d+\s*(?:РУБАК|РУБпАК|рота|взвод|ББпС)\s*)+|ПІДР-ТЕСТ-\d+)(?=$|[\s,.(;:])/iu;
const composition = /(?:^|\s)(?:[ув] )?склад(?:і)?\s*:\s*/iu;

// Callers normalize typographic quotation marks before reading these labels.
export function pbdPlaceLabels(line: string) {
  const match = crewLabel.exec(line);
  const unit = match && (match[1].trim() || unitAfterName.exec(line.slice(match.index + match[0].length))?.[1]);
  return { unit: field(unit || ""), crew: field(match?.[2]), position: field(positionLabel.exec(line)?.[1]),
    hasCrew: !!match, list: composition.exec(line) };
}

function memberName(line: string) {
  const text = line.replace(/^(?:[-–—•]|\d+[.)])\s*/u, "")
    .split(/(?:\s*[-–—,]\s*|\s+)(?=(?:із|з|період|[ву] період)\s)/iu, 1)[0]
    .replace(/\s*\([^()]+\)[.,;]?$/u, "").replace(/[.,;]$/u, "").trim();
  if (!text || text.length > 350) return;
  const words = text.split(" ");
  let rank = 0;
  for (let i = Math.min(words.length - 1, 7); i > 0; i--) {
    if (rankGroup(words.slice(0, i).join(" ")) !== "unknown") { rank = i; break; }
  }
  const names = words.slice(rank);
  if (names.length < 2 || names.length > 4 || !names.every((word) => /^\p{Lu}[\p{L}\p{M}0-9’'ʼ.\-‐‑]+$/u.test(word))) return;
  return text;
}

// Each declaration starts a new row. Repeated personal periods belong only
// to this declaration, even when the next crew has an identical name.
export function readPbdCrews(text: string, defaultUnit = ""): CrewOverviewRow[] {
  const rows: CrewOverviewRow[] = [];
  let current: CrewOverviewRow | undefined;
  let previousPosition = "";
  let awaitingList = false;
  const seen = new Set<string>();
  for (const raw of normalizePbdPosition(text).split(/[\r\n]+/u)) {
    let line = compact(raw).replace(/[«»“”„]/gu, '"');
    if (!line) continue;
    const wrappedPosition = /^екіпажем /iu.test(line) ? previousPosition : "";
    previousPosition = "";
    if (isPbdStripCaption(line)) { current = undefined; continue; }
    const { hasCrew: crew, position, list, unit, crew: name } = pbdPlaceLabels(line);
    if (position && !crew && /^(?:зі?|із) (?:стартової )?позиції /iu.test(line) && !/[.;]$/u.test(line)) {
      previousPosition = position;
      current = undefined;
      continue;
    }
    if (crew && (position || list || /^[-–—•\s]*екіпаж/iu.test(line))) {
      current = { unit: unit || defaultUnit, crew: name, position: position || wrappedPosition, members: [] };
      rows.push(current);
      seen.clear();
      awaitingList = !list;
    }
    if (!current) continue;
    if (list && (crew || list.index === 0 && awaitingList)) {
      awaitingList = false;
      line = line.slice(list.index + list[0].length);
      if (!line) continue;
    } else if (crew) continue;
    for (const item of line.split(";").map(compact).filter(Boolean)) {
      const name = memberName(item);
      if (!name) {
        // Skip an unfinished person card without losing the following people.
        if (/[-–—] (?:із|з|період) /iu.test(item)) continue;
        current = undefined;
        break;
      }
      if (!seen.has(key(name))) current.members.push(name);
      seen.add(key(name));
    }
  }
  return rows;
}

export function editorCrewOverview(day: PbdDay, operations: string): CrewOverviewRow[] {
  const unit = day.values.unit_short_name?.trim() ?? "";
  if (day.structured?.modes.flight_operations !== "structured") {
    return readPbdCrews(operations, unit);
  }
  return day.structured.strips.flatMap((strip) => strip.crews.map((crew) => ({
    unit: crew.unitName.trim() || unit,
    crew: crew.crewName.trim(),
    position: crew.positionName.trim(),
    members: includedPbdMembers(crew.members).filter(({ person }) => person.fullName.trim())
      .map(({ person }) => compact(person.rank + " " + person.fullName)),
  })));
}

type Source = Pick<PbdSummarySource, "unit" | "sections">;

export function sourceCrewOverview(source: Source) {
  return readPbdCrews(source.sections["3.3"] ?? "", source.unit);
}

export function summaryCrewOverview(text: string, sources: readonly Source[]) {
  const rows = readPbdCrews(text);
  if (!rows.some((row) => !row.unit)) return rows;
  // Use the document label only for an unambiguous match. Never bring
  // deleted people or positions back from a source after manual edits.
  const signature = (row: CrewOverviewRow) => JSON.stringify([row.crew, row.position, ...row.members].map(key));
  const owners = new Map<string, string>();
  for (const source of sources) {
    for (const row of sourceCrewOverview(source)) {
      const id = signature(row);
      const unit = row.unit;
      owners.set(id, owners.has(id) && owners.get(id) !== unit ? "" : unit);
    }
  }
  for (const row of rows) if (!row.unit) row.unit = owners.get(signature(row)) ?? "";
  return rows;
}

export function filterCrewOverview(rows: CrewOverviewRow[], query: string) {
  if (!query.trim()) return rows;
  const terms = key(query).split(" ");
  return rows.filter((row) => {
    const text = key([row.unit, row.crew, row.position, ...row.members].join(" "));
    return terms.every((word) => text.includes(word));
  });
}
