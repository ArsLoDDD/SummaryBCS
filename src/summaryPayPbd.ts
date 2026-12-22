import { rankGroup } from "./bcsRanks";
import { displayCrewDate, validCrewDate } from "./crewRegister";
import { pbdPeriodBounds } from "./pbdStructured";
import { pbdHeadingNumber, type ImportedPbdText } from "./pbdSummaryParse";
import { rosterNameKey } from "./rosterIdentity";
import type { PayPbdFact, PayPbdFile } from "./summaryPayTypes";

type Period = { start: string; end: string };
type Member = { fullName: string; period: Period };
type Zone = boolean | undefined;
type Crew = { guard: boolean; zone: Zone; members: Member[] };

const clean = (text: string) => text.replace(/[\u00ad\u200b\ufeff]/gu, "").replace(/\s+/gu, " ").trim();
const iso = (value: string) => value.split(".").reverse().join("-");
const time = /^([01]\d|2[0-3]):[0-5]\d$/u;
const during = (stamp: string, period: Period) => stamp >= period.start && stamp <= period.end;
const range = /^(?:із|з) (\d{2}:\d{2}) (?:год\.? )?(\d{2}\.\d{2}\.\d{4})(?: року)? (?:по|до) (\d{2}:\d{2}) (?:год\.? )?(\d{2}\.\d{2}\.\d{4})(?: року)?(?=$|[.; ])/iu;

function readPeriod(text: string, bounds: Period) {
  const match = range.exec(text);
  if (!match || !time.test(match[1]) || !time.test(match[3])) return;
  const start = iso(match[2]) + "T" + match[1];
  const end = iso(match[4]) + "T" + match[3];
  if (start > end || !during(start, bounds) || !during(end, bounds)
    || !validCrewDate(iso(match[2])) || !validCrewDate(iso(match[4]))) return;
  return { start, end, tail: text.slice(match[0].length).trim().replace(/[.;]+$/u, "").trim() };
}

// A total in the introduction to 3.3 can never confirm an individual's flight.
// Accept only a complete list in the result immediately following this crew.
function readFlights(text: string, bounds: Period): string[] | undefined {
  const row = readPeriod(text.replace(/^[ВУ] період /iu, ""), bounds);
  if (!row) return;
  if (/^вильоти не здійснювалися$/iu.test(row.tail)) return [];
  const result = /^здійснено вильоти [ув] кількості (\d+)\s*:\s*(.+)$/iu.exec(row.tail);
  if (!result) return;
  const entries = result[2].split(/[,;]\s*/u);
  if (Number(result[1]) !== entries.length) return;
  const flights: string[] = [];
  for (const entry of entries) {
    const item = /^(\d{2}\.\d{2}\.\d{4}) о (\d{2}:\d{2})(?: год\.?)?$/iu.exec(entry);
    if (!item || !time.test(item[2]) || !validCrewDate(iso(item[1]))) return;
    const stamp = iso(item[1]) + "T" + item[2];
    if (!during(stamp, row)) return;
    flights.push(stamp);
  }
  return flights;
}

function nameFrom(text: string) {
  const parts = text.trim().replace(/^[-–—•]\s*/u, "").split(" ");
  for (let n = Math.min(parts.length - 1, 7); n > 0; n--) {
    if (rankGroup(parts.slice(0, n).join(" ")) === "unknown") continue;
    parts.splice(0, n);
    break;
  }
  const name = parts.join(" ");
  if (parts.length < 2 || parts.length > 4 || name.length > 250
    || !parts.every((p) => /^\p{Lu}[\p{L}\p{M}0-9’'ʼ\-‐‑]+$/u.test(p))) return;
  return name;
}

// The editor's inBro flag is not always printed. Never derive it from a
// locality, coordinates, a generic strip caption, or the preceding crew.
function zone(text: string): Zone {
  const outside = /(?:^|[ (,])(?:поза|за межами|не [ув](?: межах)?) БРО(?=$|[ ,:).])/iu.test(text);
  const inside = /^[ув] межах смуги оборони .+? \(БРО [^()]+\):$/iu.test(text)
    || /(?:^БРО |(?:^|[ (,])(?<!не )[ув](?: межах)? БРО(?=$|[ ,:).]))/iu.test(text);
  if (outside !== inside) return inside;
}

function section(input: ImportedPbdText) {
  if (!input.fileName || !/\.docx?$/iu.test(input.fileName) || !Array.isArray(input.paragraphs)
    || input.paragraphs.some((line) => typeof line !== "string")) throw new Error("Оберіть зведений ПБД у форматі DOC або DOCX.");
  const lines = input.paragraphs.flatMap((p) => p.split(/\r\n?|\n/u)).map(clean).filter(Boolean);
  // Legacy Word may break the header across paragraphs. Do not take a date
  // from a duty period or a signature if the header itself is undated.
  const title = /^ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ(?: |$)/iu;
  const headings = lines.flatMap((line, i) => title.test(line) ? [i] : []);
  if (headings.length !== 1) throw new Error("Потрібен один заголовок «Підсумкове бойове донесення».");
  const first = headings[0];
  const header = [lines[first]];
  const timestamp = /(?<!\d)18[:.]00 (?:год\.? )?\d{2}\.\d{2}\.\d{4}(?!\d)/giu;
  for (let i = first + 1; i < Math.min(lines.length, first + 5); i++) {
    if (header.join(" ").match(timestamp) || /^(?:Карта |[1-9]\.\d?[.) ]|[1-9]\) )/iu.test(lines[i])
      || /(?:період|(?:із|з|по|до) \d\d:\d\d)/iu.test(lines[i]) || pbdHeadingNumber(lines[i])) break;
    header.push(lines[i]);
  }
  const stamps = header.join(" ").match(timestamp);
  if (stamps?.length !== 1) throw new Error("У заголовку ПБД потрібна одна звітна дата станом на 18:00.");
  const date = iso(stamps[0].slice(-10));
  if (!validCrewDate(date)) throw new Error("Некоректна звітна дата ПБД.");
  const starts = lines.flatMap((line, i) => /^(?:3\.3[.)]?\s*)?Хід /iu.test(line)
    && pbdHeadingNumber(line) === "3.3" ? [i] : []);
  const start = starts[0];
  const end = lines.findIndex((line, i) => i > start && (/^(?:3\.[45][.)]?|(?:[4-9]|10)[.)])\s*\p{L}/u.test(line)
    || ["3.4", "3.5", "4", "5", "6", "6.1", "7", "8", "9", "10"].includes(pbdHeadingNumber(line) ?? "")));
  if (starts.length !== 1 || start <= first || end < 0) {
    throw new Error("Не знайдено однозначних меж пункту 3.3 ПБД. Перевірте заголовки розділів у документі Word.");
  }
  return { date, lines: lines.slice(start + 1, end) };
}

export function parsePayPbd(input: ImportedPbdText): PayPbdFile {
  const { date, lines } = section(input);
  const { startDate, startTime, endTime } = pbdPeriodBounds(date);
  const bounds = { start: startDate + "T" + startTime, end: date + "T" + endTime };
  const warnings = new Set<string>();
  const facts = new Map<string, PayPbdFact>();
  const names = new Map<string, Period[]>();
  const fileName = input.fileName.split(/[\\/]/u).at(-1) ?? input.fileName;
  const fileDate = /^(\d\d)_(\d\d)_(\d\d)_/u.exec(fileName);
  if (fileDate && fileDate.slice(1).join(".") !== [date.slice(8), date.slice(5, 7), date.slice(2, 4)].join(".")) {
    warnings.add("Дата в назві файла відрізняється від заголовка. Використано дату ПБД.");
  }

  // Each personal period covers at most two calendar dates. Retain an
  // unresolved reason separately even when another entry confirms a rate.
  function add(member: Member, label: string, status: PayPbdFact["status"], flights: string[] = []) {
    const { fullName, period } = member;
    const name = rosterNameKey(fullName);
    const prior = names.get(name) ?? [];
    if (prior.some((p) => p.start <= period.end && p.end >= period.start)) {
      warnings.add(fullName + " — періоди участі в ПБД перетинаються. Перевірте записи за день.");
    }
    prior.push(period);
    names.set(name, prior);
    for (const day of [startDate, date]) {
      if (day < period.start.slice(0, 10) || day > period.end.slice(0, 10)) continue;
      const flight = flights.find((stamp) => stamp.startsWith(day) && during(stamp, period));
      const rate = flight ? "БР" : status;
      const reason = flight ? "Підтверджений виліт о " + flight.slice(11) + " під час особистої участі" : label;
      const key = JSON.stringify([name, day, rate === null]);
      const previous = facts.get(key);
      if (!previous || previous.status === "БР30" && rate === "БР") {
        facts.set(key, { fullName, date: day, status: rate, reason: "ПБД за " + displayCrewDate(date) + ", п. 3.3. " + reason + "." });
      }
    }
  }

  function addDuty(member: Member, label: string, inBro: Zone, flights?: string[]) {
    const context = inBro === undefined ? "потрібно уточнити БРО" : inBro ? "у БРО" : "поза БРО";
    add(member, label + ", " + context, inBro === undefined ? null : inBro ? "БР" : "БР30", flights);
  }

  let crew: Crew | undefined;
  let crewZone: Zone;
  let kspZone: Zone;
  let duty = "";
  let event: { label: string; zone: Zone; start: string; end: string; person?: string } | undefined;
  function finishCrew(result?: string) {
    if (!crew) return;
    const flights = result ? readFlights(result, bounds) : undefined;
    if (!crew.members.length) warnings.add("Для екіпажу у п. 3.3 немає розпізнаних поіменних періодів.");
    if (!flights && (!crew.guard || result)) warnings.add("У п. 3.3 відсутнє підтвердження вильотів або перелік неповний. Перевірте час і кількість.");
    for (const member of crew.members) {
      if (crew.guard) addDuty(member, "Охорона майна", crew.zone, flights);
      else add(member, "Присутність на позиції без підтвердженого особистого вильоту за день", "БР30", flights);
    }
    crew = undefined;
  }

  for (const [index, line] of lines.entries()) {
    const review = () => warnings.add("Пункт 3.3, рядок " + (index + 1) + " — перевірте ПІБ, підставу та період участі.");
    if (crew) {
      const member = /^(.{1,350}?)\s+[-–—]\s+((?:із|з|період) .+)$/iu.exec(line);
      if (member) {
        const fullName = nameFrom(member[1]);
        const period = readPeriod(member[2], bounds);
        if (!fullName || !period || period.tail) review();
        else crew.members.push({ fullName, period });
        continue;
      }
      if (/^[ВУ] період з /iu.test(line) && /вил[ьі]/iu.test(line)) {
        finishCrew(line);
        continue;
      }
      finishCrew();
    }
    if (/^(?:[Іі]з|[Зз]і?) (?:стартової позиції|позиції старту) /u.test(line)
      && /екіпажем /iu.test(line) && /(?<!не )виконується бойове чергування/iu.test(line) && /[ув] складі:$/iu.test(line)) {
      const localZone = zone(line);
      const conflict = localZone !== undefined && crewZone !== undefined && localZone !== crewZone;
      if (conflict) review();
      crew = { members: [], guard: /охорон[аи] майна/iu.test(line), zone: conflict ? undefined : localZone ?? crewZone };
      kspZone = undefined;
      event = undefined;
      duty = "";
      continue;
    }
    if (/^(?:[ув] межах (?:смуги|БРО)|БРО|поза БРО|за межами БРО|смуга)(?: .*)?:$/iu.test(line)) {
      crewZone = zone(line);
      kspZone = undefined;
      event = undefined;
      duty = "";
      continue;
    }
    crewZone = undefined;
    if (/^На КСП .+ залучені:$/iu.test(line)) {
      kspZone = zone(line);
      event = undefined;
      duty = "";
      continue;
    }
    if (/^(?:(?:Позмінне )?управління боєм здійснюють|Позмінна охорона та оборона КСП у складі)[:.]$/iu.test(line)) {
      duty = /охорона/iu.test(line) ? "Охорона КСП" : "Управління боєм";
      event = undefined;
      continue;
    }
    const shift = duty && /^[-–—]?(.+?) [ву] період(?:и)? ((?:із|з) .+)$/iu.exec(line);
    if (shift) {
      const [identity, place] = shift[1].split(/ на КСП /iu);
      const fullName = nameFrom(identity);
      if (!fullName) { review(); continue; }
      for (const part of shift[2].replace(/;$/u, "").split(/;\s*/u)) {
        const period = readPeriod(part, bounds);
        if (period && !period.tail) addDuty({ fullName, period }, duty, place ? zone(place) : kspZone);
        else review();
      }
      continue;
    }
    duty = "";
    kspZone = undefined;
    const action = /^[-–—]?(\d\d:\d\d) год\.? (\d\d\.\d\d\.\d{4}) (?:на виконання БОЙОВОГО РОЗПОРЯДЖЕННЯ КОМАНДИРА .+? )?(?<!не )(приступили до|завершили|продовжують) (рекогностування|дооблаштування) .+ військовослужбовці:$/iu.exec(line);
    if (action) {
      const at = iso(action[2]) + "T" + action[1];
      if (!validCrewDate(iso(action[2])) || !time.test(action[1]) || !during(at, bounds)) {
        event = undefined;
        review();
      } else event = { label: /рекогностування/iu.test(action[4]) ? "Рекогностування" : "Облаштування",
        zone: zone(line), start: /приступили/iu.test(action[3]) ? at : bounds.start, end: /завершили/iu.test(action[3]) ? at : bounds.end };
      continue;
    }
    if (event && line.endsWith(":")) {
      event.person = nameFrom(line.slice(0, -1));
      if (!event.person) { event = undefined; review(); }
      continue;
    }
    if (event?.person && /^[-–—]?[ву] період /iu.test(line)) {
      const period = readPeriod(line.replace(/^[-–—]?[ву] період /iu, ""), event);
      const activity = event.label === "Рекогностування" ? "рекогностування" : "дооблаштування позиції";
      if (period && [`здійснював ${activity}`, "здійснював охорону та оборону, прикриття військовослужбовців, залучених до даного завдання"].includes(period.tail.toLocaleLowerCase("uk"))) {
        addDuty({ fullName: event.person, period }, event.label, event.zone);
      } else review();
      continue;
    }
    event = undefined;
    // The company totals at the start of 3.3 are not individual participation records.
    if (/^(?:Розвідка противника|Вогневе ураження (?:по противнику|противника)) та виконання спланованих завдань /iu.test(line)
      || /^В період .+ було проведено:$/iu.test(line)) continue;
    if (/(?:вильот|виліт|період|заступи[вл]|складі:|(?:із|з) \d\d:\d\d)/iu.test(line)) review();
  }
  finishCrew();
  if (!facts.size) warnings.add("Пункт 3.3 не містить розпізнаних фактичних періодів участі. Перевірте донесення вручну.");
  return { kind: "pbd", date, fileName, facts: [...facts.values()], warnings: [...warnings] };
}
