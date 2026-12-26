import { pbdPlaceLabels } from "./pbdCrewOverview";
import { PBD_SECTIONS, buildPbdDocument, pbdDisplayDate, pbdEventPreview, type PbdDay, type PbdDocument } from "./pbdModel";
import { readPbdOverviewBasis, structuredPbdBasis, type OverviewBasis } from "./pbdOverviewBasis";
import { overviewNames } from "./pbdOverviewNames";
import { isPbdStripCaption, normalizePbdPosition } from "./pbdStripCaptions";
import { formatPbdPeriod, includedPbdMembers } from "./pbdStructured";
import type { SummaryHeader } from "./pbdSummaryModel";
import type { PbdSummarySource } from "./pbdSummaryParse";
import { rosterNameKey } from "./rosterIdentity";

export interface PersonnelRow {
  category: string;
  unit: string;
  crew: string;
  position: string;
  area?: string;
  section: string;
  rank: string;
  fullName: string;
  personId?: string;
  periods: string[];
  basis: Omit<OverviewBasis, "fullName">[];
}

type Person = Pick<PersonnelRow, "rank" | "fullName"> & { id?: string };
type Assignment = Pick<PersonnelRow, "category" | "unit" | "crew" | "position" | "section" | "area">;
type Context = { date: string; unit: string; kspName?: string; sources?: readonly PbdSummarySource[] };
const crewLabel = "Екіпажі";
const command = "Управління боєм КСП";
const guard = "Охорона КСП";
const mention = "Інші згадки";
const events = "Учасники подій";
const eventRoles = {
  kspCommand: command, kspGuard: guard, arrival: "Прибуття на позицію", departure: "Вибуття з позиції",
  arrangement: "Облаштування позиції", recon: "Рекогностування",
};
const sectionRoles: Record<string, string> = {
  "3.4": "Робота комісій", "3.5": "Фортифікаційне обладнання", "5": "Плани на наступну добу", "6.1": "Втрати особового складу",
};
const compact = (value = "") => value.replace(/[\u00ad\u200b\ufeff]/gu, "").replace(/\s+/gu, " ").trim();
const label = (s = "") => /не вказано$|^не заповнено$/iu.test(s) ? "" : compact(s);
const isDuty = (category: string) => category === guard || category === command;
const periodPattern = /(?:із|з) \d\d?:\d\d (?:год\.? )?\d\d\.\d\d\.\d{4}(?: року)? (?:по|до) \d\d?:\d\d (?:год\.? )?\d\d\.\d\d\.\d{4}(?: року)?/giu;
const periodsOf = (line: string): string[] => line.match(periodPattern) ?? [];
const eventStamp = /^[-–—]?\s*((?:\d\d?:\d\d (?:год\.? )?)?\d\d\.\d\d\.\d{4})/u;
const areaLabel = /[ву] смузі "([^"]+)"/iu;
const taskPlace = /позиці[їяю](?: старту)? (?:БпЛА |БпАК )?"([^"]+)"/iu;
const kspPlace = /КСП\s*[:–—-]?\s*"([^"]+)"(?:\s+([^()]+?)\s*\()?/iu;

function role(line: string) {
  if (/управлінн[яю] боєм/iu.test(line)) return command;
  if (/охорон(?:а|и|у|ою) (?:(?:та|й|і) оборон(?:а|и|у|ою) )?(?:на )?КСП/iu.test(line)) return guard;
  if (/рекогностуван/iu.test(line)) return eventRoles.recon;
  if (/облаштуван/iu.test(line)) return eventRoles.arrangement;
  if (/(?:вибу[вл]|завершил[аи]? бойове чергування|завершив бойове чергування)/iu.test(line)) return eventRoles.departure;
  if (/(?:прибу[вл]|приступи[вл].*до бойового чергування)/iu.test(line)) return eventRoles.arrival;
  return "";
}

function row(place: Assignment, person: Person, periods: string[] = [], facts: OverviewBasis[] = []): PersonnelRow {
  return { ...place, ...(person.id && { personId: person.id }), fullName: compact(person.fullName), rank: compact(person.rank), periods,
    basis: facts.map(({ status, date, reason }) => ({ status, date, reason })) };
}

const emptyPerson = { fullName: "", rank: "" };
const assigned = (category: string, unit: string, section = "3.3", position = "", crew = ""): Assignment =>
  ({ category, unit, section, position, crew });

function signature(unit: string, name = "", rank = "", author = "") {
  return [row(assigned("Підписанти", unit, "Підпис"), { rank: label(rank), fullName: label(name) }),
    row(assigned("Виконавці документа", unit, "Підпис"), { rank: "", fullName: label(author) })]
    .filter((entry) => entry.fullName);
}

function postName(line: string) {
  const quoted = kspPlace.exec(line);
  if (quoted) return label(quoted[1]);
  // Accept delimited headings and shorthand such as "КСП МАКЕТ Петров".
  const plain = /КСП\s+([\p{Lu}\d][\p{L}\d’'ʼ-]*)(?=\s*(?:[:–—]|\s+-\s+)|\s+\p{Lu}\p{Ll}+)/u.exec(line)?.[1];
  return plain && !/^(?:БРО|РУБАК|\d+)$/iu.test(plain) ? plain : "";
}

// Repetitions of one assignment are common for split shifts. Keep distinct
// duties and calendar dates, including conflicting indications for one day.
function consolidate(entries: PersonnelRow[]) {
  const rows = new Map<string, PersonnelRow>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.section, entry.category, entry.unit, entry.crew, entry.position, entry.area ?? "", entry.rank, entry.fullName, entry.personId ?? ""].map(rosterNameKey));
    const current = rows.get(key) ?? { ...entry, periods: [], basis: [] };
    rows.set(key, current);
    current.periods = [...new Set([...current.periods, ...entry.periods])];
    for (const fact of entry.basis) {
      if (!current.basis.some((f) => f.date === fact.date && f.status === fact.status && f.reason === fact.reason)) current.basis.push(fact);
    }
  }
  for (const entry of rows.values()) {
    // A second shift without a flight is not an additional rate for a day
    // already confirmed in the same assignment. Preserve unresolved records.
    const confirmed = new Set(entry.basis.filter((f) => f.status === "БР").map((f) => f.date));
    entry.basis = entry.basis.filter((f) => f.status !== "БР30" || !confirmed.has(f.date))
      .sort((a, b) => a.date.localeCompare(b.date));
  }
  return [...rows.values()];
}

function readSection(text: string, section: string, context: Context, initialRole = ""): PersonnelRow[] {
  if (!text || !label(text)) return [];
  const active = section === "3.3";
  const facts = active ? readPbdOverviewBasis(text, context.date) : new Map<number, OverviewBasis[]>();
  const rows: PersonnelRow[] = [];
  const base = assigned(initialRole || sectionRoles[section] || mention, context.unit, section);
  let place = base;
  let kspUnit = context.unit;
  let ksp = context.kspName ?? "";
  let eventUnit = context.unit;
  let pendingCrew: Assignment | undefined;
  let wrappedPosition = "";
  let previousPerson: PersonnelRow | undefined;
  let stamp = "";
  let inList = false;
  function finishCrew() {
    if (pendingCrew) rows.push(row(pendingCrew, emptyPerson));
    pendingCrew = undefined;
  }

  for (const [index, raw] of normalizePbdPosition(text).split(/\r\n?|\n/u).entries()) {
    const line = compact(raw).replace(/[«»“”„]/gu, '"');
    if (!line) continue;
    if (previousPerson && /^[-–—]?\s*[ву] період /iu.test(line) && /здійснюва/iu.test(line)) {
      previousPerson.periods.push(...periodsOf(line));
      if (/охорону та оборону, прикриття/iu.test(line)) previousPerson.category = "Охорона під час виконання завдання";
      continue;
    }
    previousPerson = undefined;
    const labels = pbdPlaceLabels(line);
    const priorPosition = wrappedPosition;
    wrappedPosition = "";
    const post = kspPlace.exec(line);
    const namedPost = postName(line);
    const title = /^На КСП(?: (.*?))?(?: в районі .+)? залучен[іо][:.]$/iu.exec(line);
    const action = role(line);
    const area = label(areaLabel.exec(line)?.[1]);
    const start = eventStamp.exec(line)?.[1];
    const child = line.endsWith(":") && context.sources?.find((s) => rosterNameKey(s.unit) === rosterNameKey(line.slice(0, -1)));
    let identity = line;
    let personalPlace: Assignment | undefined;
    if (active && title) {
      finishCrew();
      kspUnit = label(title[1]?.replace(/"[^"]*"|\([^()]*\)/gu, "").replace(/(?:^| )(?:у|в|поза) БРО.*$/iu, "")) || context.unit;
      ksp = namedPost || context.sources?.find((s) => rosterNameKey(s.unit) === rosterNameKey(kspUnit))?.kspName
        || (kspUnit === context.unit ? context.kspName : "") || "";
      place = assigned("Чергування на КСП", kspUnit, section, ksp);
      stamp = "";
      inList = true;
      continue;
    }
    if (active && (child || isPbdStripCaption(line) || /^[ву] період з .+ було проведено:/iu.test(line))) {
      finishCrew();
      eventUnit = child ? child.unit : context.unit;
      place = assigned(child || /було проведено/iu.test(line) ? events : base.category, eventUnit);
      inList = false;
      stamp = "";
      identity = line.replace(/^.*було проведено:\s*/iu, "");
      if (!identity || identity === line) continue;
    } else if (active && start) {
      finishCrew();
      stamp = start;
      place = assigned(action || events, label(post?.[2]) || labels.unit || eventUnit, section,
        namedPost || labels.position || label(taskPlace.exec(line)?.[1]) || (isDuty(action) ? context.kspName : ""), labels.crew);
      if (area && !place.position) place.area = area;
      inList = /військовослужбов|склад[іу]?\s*:/iu.test(line);
      identity = line.replace(/^.*?військовослужбов(?:ці|ець)\s*[:–—-]?\s*/iu, "");
    } else if (active && labels.hasCrew && (labels.position || labels.list || /^[-–—•\s]*екіпаж/iu.test(line))) {
      finishCrew();
      place = assigned(crewLabel, labels.unit || context.unit, section, labels.position || priorPosition, labels.crew);
      pendingCrew = place;
      stamp = "";
      inList = true;
      identity = labels.list ? line.slice(labels.list.index + labels.list[0].length) : "";
    } else if (active && labels.position && /^(?:зі?|із) (?:стартової )?позиції /iu.test(line)) {
      finishCrew();
      wrappedPosition = labels.position;
      place = base;
      inList = false;
      continue;
    } else if ((active || section === "2.2" || section === "9") && action) {
      finishCrew();
      const duty = isDuty(action);
      place = assigned(action, duty ? kspUnit : eventUnit, section,
        namedPost || labels.position || label(taskPlace.exec(line)?.[1]) || (duty ? ksp : ""), labels.crew);
      inList = true;
      stamp = "";
      if (area && !place.position) place.area = area;
      if (duty && namedPost && !post) identity = line.slice(line.indexOf(namedPost, line.indexOf("КСП")) + namedPost.length);
      if (line.endsWith(":") && /складі|здійсню|військовослужбовці/iu.test(line)) continue;
    } else if (active && /^(?:Залучений особовий склад|[ву] складі|Склад)\s*:$/iu.test(line)) {
      inList = true;
      if (place === base) place = assigned(events, eventUnit);
      continue;
    } else if (active && /^[ву] період з .+вил[іь]/iu.test(line)) {
      finishCrew();
      stamp = "";
      place = base;
      inList = false;
      continue;
    } else if (active && isDuty(place.category) && post) {
      personalPlace = { ...place, unit: label(post[2]) || place.unit, position: namedPost };
      identity = line.split(/ на КСП /iu)[0];
    }
    if (!identity) continue;
    const lineFacts = facts.get(index) ?? [];
    const names = overviewNames(identity, inList || /^[-–—•]/u.test(identity));
    if (!names.length && active && place.category === crewLabel && !/період|особу не вказано/iu.test(line)) {
      finishCrew();
      place = base;
      inList = false;
    }
    for (const person of names) {
      const own = lineFacts.filter((fact) => rosterNameKey(fact.fullName) === rosterNameKey(person.fullName));
      const periods = names.length === 1 ? periodsOf(line) : [];
      if (!periods.length && stamp && !line.endsWith(":")) periods.push(stamp);
      previousPerson = row(personalPlace ?? place, person, periods, own);
      if (place.category === crewLabel) pendingCrew = undefined;
      rows.push(previousPerson);
    }
  }
  finishCrew();
  return rows;
}

// Use only the active representation of each block. Dormant cards may refer
// to people removed in the manual version of the same day.
export function editorPersonnelOverview(day: PbdDay, document: PbdDocument = buildPbdDocument(day)) {
  const { structured, date } = day;
  const { values } = document;
  const unit = label(values.unit_short_name);
  const kspName = label(values.ksp_name);
  const context = { unit, kspName, date };
  const rows: PersonnelRow[] = [];
  if (structured?.modes.flight_operations === "structured") {
    for (const strip of structured.strips) for (const crew of strip.crews) {
      const place = assigned(crewLabel, label(crew.unitName) || unit, "3.3", label(crew.positionName), label(crew.crewName));
      const members = includedPbdMembers(crew.members).filter((m) => m.person.fullName.trim());
      if (!members.length) rows.push(row(place, emptyPerson));
      for (const member of members) {
        rows.push(row(place, member.person, member.periods.map(formatPbdPeriod), structuredPbdBasis(date, crew, member)));
      }
    }
  } else rows.push(...readSection(values.flight_operations, "3.3", context));

  for (const [kind, key, category, heading] of [
    ["command", "command_duties", command, "Позмінне управління боєм здійснюють:"],
    ["guard", "guard_duties", guard, "Позмінна охорона та оборона КСП у складі:"],
  ] as const) {
    if (structured?.modes[key] === "structured") {
      for (const duty of structured.duties) {
        if (duty.kind !== kind || !duty.person?.fullName.trim()) continue;
        const place = assigned(category, label(duty.unitName) || unit, "3.3", label(duty.kspName) || kspName);
        rows.push(row(place, duty.person, duty.periods.map(formatPbdPeriod), structuredPbdBasis(date, duty)));
      }
    } else rows.push(...readSection(heading + "\n" + values[key], "3.3", context));
  }

  for (const event of structured?.events ?? []) {
    if (!event.included) continue;
    if (event.overrideText !== null) {
      rows.push(...readSection(event.overrideText, "3.3", context, events));
      continue;
    }
    const category = eventRoles[event.kind];
    const move = event.kind === "arrival" || event.kind === "departure";
    const area = !isDuty(category) && !move && event.locationKind === "area";
    const position = area ? "" : label(event.positionName) || (isDuty(category) ? kspName : "");
    for (const member of includedPbdMembers(event.members)) {
      if (!member.person.fullName.trim()) continue;
      const duty = !move && !isDuty(category) && member.role === "guard" ? "Охорона під час виконання завдання" : category;
      const place = assigned(duty, label(event.unitName) || unit, "3.3", position, move ? event.crewName : "");
      if (area && event.workStrip.trim()) place.area = event.workStrip.trim();
      const periods = move ? [] : member.periods.map(formatPbdPeriod);
      if (!periods.length) periods.push(compact(event.time + " " + pbdDisplayDate(event.date)));
      rows.push(row(place, member.person, periods, structuredPbdBasis(date, event, member)));
    }
  }
  for (const event of day.events) {
    if (!event.included) continue;
    const line = compact(event.text).replace(/[«»“”„]/gu, '"');
    const category = role(line) || events;
    const labels = pbdPlaceLabels(line);
    const place = assigned(category, labels.unit || unit, "3.3", postName(line) || labels.position ||
      (isDuty(category) ? kspName : ""), labels.crew);
    const entries = readSection(pbdEventPreview({ ...event, participants: [] }), "3.3", context, category);
    const participants = new Set(event.participants.map((p) => rosterNameKey(p.fullName)));
    rows.push(...entries.filter((item) => item.basis.length || !participants.has(rosterNameKey(item.fullName))));
    for (const person of event.participants) if (person.fullName.trim() &&
      !entries.some((item) => item.basis.length && rosterNameKey(item.fullName) === rosterNameKey(person.fullName))) {
      rows.push(row(place, person, [compact(event.time + " " + pbdDisplayDate(event.date))]));
    }
  }
  for (const section of PBD_SECTIONS) {
    let id = section.title.split(". ")[0];
    for (const field of section.fields) {
      id = /^(\d+\.\d+)\./u.exec(field.label)?.[1] ?? id;
      if (field.numeric || ["flight_operations", "command_duties", "guard_duties"].includes(field.key)) continue;
      rows.push(...readSection(values[field.key], id, context));
    }
  }
  for (const item of document.shellingRows) rows.push(...readSection(Object.values(item).join("\n"), "3.2", context));
  rows.push(...readSection(values.recipient, "Шапка", context));
  const signer = [label(values.signer_given_name), label(values.signer_surname)].filter(Boolean).join(" ");
  rows.push(...signature(unit, signer, values.signer_rank));
  return consolidate(rows);
}

export function sourcePersonnelOverview(source: PbdSummarySource) {
  const sections = Object.entries(source.sections).sort(([a], [b]) => Number(a) - Number(b));
  const rows = sections.flatMap(([id, text]) => readSection(text, id, source));
  return consolidate([...rows, ...signature(source.unit, source.signerName, source.signerRank, source.author)]);
}

export function summaryPersonnelOverview(parts: readonly { id: string; text: string }[], sources: readonly PbdSummarySource[],
  date = sources[0]?.date ?? "", header?: SummaryHeader, introductions?: Record<"7" | "8", string>) {
  const context = { unit: "", date, sources };
  const rows = parts.flatMap(({ id, text }) => readSection(text, id, context));
  if (introductions) for (const id of ["7", "8"] as const) {
    rows.push(...readSection(introductions[id], id, context));
  }
  // Resolve missing labels only for unambiguous matches. Never copy people,
  // periods or pay signals from a source into a manually corrected report.
  if (rows.some((item) => !item.unit)) {
    const key = (item: PersonnelRow) => JSON.stringify([item.category, item.section, item.crew, item.position, item.area ?? "", item.fullName].map(rosterNameKey));
    const owners = new Map<string, string>();
    for (const source of sources) for (const item of sourcePersonnelOverview(source)) {
      const id = key(item);
      owners.set(id, owners.has(id) && owners.get(id) !== item.unit ? "" : item.unit);
    }
    for (const item of rows) if (!item.unit) item.unit = owners.get(key(item)) ?? "";
  }
  if (header) {
    const unit = header.shortName || header.battalion;
    rows.push(...readSection(header.recipient, "Шапка", { ...context, unit }));
    rows.push(...signature(unit, header.commanderName, header.commanderRank, header.author),
      ...signature(unit, header.chiefName, header.chiefRank));
  }
  return consolidate(rows);
}
