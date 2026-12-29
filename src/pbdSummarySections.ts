import { displayCrewDate, validCrewDate } from "./crewRegister";
import { shiftReportDate } from "./documentDate";
import { isPbdStripCaption, normalizePbdPosition, stripCaption, stripTitle, type StripCaption } from "./pbdStripCaptions";
import { activityCaption, companyActivity, dailyRange, type ActivityReview, type BattalionActivity } from "./pbdCompanyActivity";
export { activityResultStart } from "./pbdCompanyActivity";

/** Presentation rules for the report. Only headings written in the sources
 * partition the text. Never assign an unlabelled paragraph to a guessed group. */
const compact = (s: string) => s.replace(/[\u00ad\u200b\ufeff]/gu, "").trim().replace(/\s+/gu, " ");
const key = (s: string) => compact(s).toLocaleLowerCase("uk-UA");
const body = (lines: string[]) => lines.join("\n").replace(/^\n+|\n+$/gu, "");
const together = (blocks: string[]) => blocks.filter((b) => b.trim()).join("\n");
export const noChange = /^(?:[-–—]\s*)?(?:без змін|змін не відбулося|зміни не відбувалися|відсутн[іяє]|немає|згідно (?:з )?розвідувальни(?:х даних|ми даними))[.;\s]*$/iu;
export const clean = (s: string) => body(s.split(/\r\n?|\n/u).filter((line) =>
  !/^\s*[-–—]?\s*(?:не заповнено|події ще не внесено)[.;\s]*$/iu.test(line)));

function distinct(blocks: string[]) {
  const entries = new Map<string, string>();
  for (const block of blocks) {
    const id = block.split("\n").map(compact).join("\n");
    if (id.trim() && !entries.has(id)) entries.set(id, block);
  }
  return [...entries.values()];
}

// Compare whole answers. Repeated lines inside different answers may belong
// to different records, including lists with the same number or name.
export function sharedText(blocks: string[], section = "") {
  // These are the company form's default answers. The consolidated form
  // leaves 3.4 empty and omits 3.5 unless something has been reported.
  const values = distinct(blocks.filter((block) => {
    if (section === "3.4") return !/^[ВУ] поточному періоді не працювали[.;]?$/iu.test(compact(block));
    if (section === "3.5") return !/^Заходи з фортифікаційного обладнання не велис[ья][.;]?$/iu.test(compact(block));
    return true;
  }));
  const detailed = values.filter((s) => !noChange.test(s.trim()));
  return detailed.length ? together(detailed) : values[0] ?? "";
}

export interface DateMismatch { unit: string; line: string; lineNumber: number; message: string }
export interface MergedSection { text: string; warning?: string; details?: DateMismatch[]; reviewRows?: ActivityReview[] }

const compositionCaptions = [
  "Склад та бойовий порядок:", "Укомплектованість",
  "Управління підрозділами здійснюється:", "Положення підрозділів:",
];
const compositionHeadings = [
  /^склад (?:та|і) бойовий порядок$/iu, /^укомплектованість$/iu,
  /^управління підрозділами(?: здійснюється)?$/iu, /^положення підрозділів$/iu,
];

function compositionParts(text: string) {
  const blocks: string[][] = [[], [], [], []];
  let index = 0;
  const seen = new Set<number>();
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":");
    const title = compact(colon < 0 ? line : line.slice(0, colon)).replace(/\.$/u, "");
    const match = compositionHeadings.findIndex((p) => p.test(title));
    if (match === -1) blocks[index].push(line);
    else {
      index = match;
      seen.add(index);
      if (colon >= 0 && line.slice(colon + 1).trim()) blocks[index].push(line.slice(colon + 1).trimStart());
    }
  }
  return { values: blocks.map(body), seen };
}

// Repeated nested headings from the editor share a heading, but the entries
// below it stay intact and in the order chosen on the sources tab.
function positionParagraphs(values: string[]) {
  const common: string[] = [];
  const groups = new Map<string, TextGroup>();
  for (const value of values) {
    let current: string[] = [];
    const intro = current;
    for (const line of value.split("\n")) {
      const title = compact(line);
      if (/^Для виконання .* виставлено\s*:$/iu.test(title)) {
        current = group(groups, title);
      } else current.push(line);
    }
    common.push(body(intro));
  }
  const intro = sharedText(common);
  return together([groups.size && noChange.test(intro.trim()) ? "" : intro,
    ...Array.from(groups.values(), (g) => together([g.title, body(g.paragraphs)]))]);
}

// Percentages do not include denominators. Preserve the common fields of the
// editor's form and leave each disputed field open for a verified value.
function completeness(values: string[]): MergedSection {
  const original = sharedText(values);
  if (!values.some((v) => v.includes("%"))) return { text: original };
  if (distinct(values).length === 1 && values.every((v) => v.trim())) {
    return /[–—-]\s*%/u.test(original)
      ? { text: original, warning: "Укомплектованість заповнено частково. Звірте поля з прочерками." }
      : { text: original };
  }
  const warning = "Звірте укомплектованість з оригіналами. Відсотки без чисельності не усереднено.";
  const form = /^о\/с\s*[–-]\s*([\d.,]+|—)%; ОВТ: АТ\s*[–-]\s*([\d.,]+|—)%, БпАК \((.+)\) [–-] ([\d.,]+|—)%, ЗББР [–-] ([\d.,]+|—)%, ПММ [–-] ([\d.,]+|—)%\.?$/iu;
  const rows = values.map((value) => form.exec(compact(value)));
  if (rows.some((row) => !row)) return { text: original, warning };
  const field = (index: number, group = rows) => {
    const entries = new Set(group.map((row) => row![index]));
    return entries.size === 1 ? group[0]![index] : "—";
  };
  const types = new Set(rows.map((row) => row![3]));
  const byType = Array.from(types, (type) =>
    "БпАК (" + type + ") – " + field(4, rows.filter((r) => r![3] === type)) + "%");
  return {
    text: "о/с–" + field(1) + "%; ОВТ: АТ–" + field(2) + "%, " + byType.join(", ")
      + ", ЗББР – " + field(5) + "%, ПММ – " + field(6) + "%.",
    warning,
  };
}

interface BattalionComposition { completeness?: string; command?: string }

function stripUnitLabel(text: string, unit: string) {
  const colon = text.indexOf(":");
  return colon >= 0 && key(text.slice(0, colon)) === key(unit) ? text.slice(colon + 1).trimStart() : text;
}

export function mergeComposition(values: string[], units: string[], battalion?: BattalionComposition): MergedSection {
  const parts = values.map(compositionParts);
  const result: string[] = [];
  const warnings: string[] = [];
  for (const [index, caption] of compositionCaptions.entries()) {
    const texts = parts.map((p) => p.values[index]);
    const supplied = (index === 1 ? battalion?.completeness : index === 2 ? battalion?.command : "")?.trim();
    if (!supplied && !texts.some(Boolean) && !parts.some((p) => p.seen.has(index))) continue;
    result.push(caption);
    if (index === 0) {
      texts.forEach((text, i) => {
        if (!text.trim()) return;
        result.push(units[i] + ":", stripUnitLabel(text, units[i]));
      });
    } else if (index === 1) {
      // Even matching company percentages cannot establish a battalion
      // percentage. A separate command staff can change the denominator.
      if (battalion) {
        result.push(supplied || "—");
        if (!supplied) warnings.push("Вкажіть укомплектованість батальйону. За відсотками підрозділів її визначити неможливо.");
        continue;
      }
      const merged = completeness(texts);
      result.push(merged.text);
      if (merged.warning) warnings.push(merged.warning);
    } else {
      result.push(index === 3 ? positionParagraphs(texts) : sharedText([supplied ?? "", ...texts]));
    }
  }
  if (parts.some((part, i) => values[i] && !part.seen.size)) {
    warnings.push("У пункті 2.2 не розпізнано підзаголовки. Перевірте розподіл тексту.");
  }
  return { text: together(result), warning: warnings.join(" ") };
}

// Only remove the repeated unit slot of a validated form. Free text that
// happens to mention a source name is never rewritten.
export function equipmentNotes(values: string[]) {
  let heading = "";
  const notes = values.map((value) => {
    const rows = value.split("\n");
    const remaining = rows.filter((line) => {
      const match = /^Втрати ОВТ .+? (за період 18:01 год \d{2}\.\d{2}\.\d{4} по 18:00 год \d{2}\.\d{2}\.\d{4}:)$/iu.exec(compact(line));
      if (!match) return true;
      heading = "Втрати ОВТ " + match[1];
      return false;
    });
    return body(remaining);
  });
  const records = notes.filter((text) => text.trim() && !noChange.test(text.trim()));
  const details = records.length ? together(records) : sharedText(notes);
  return details ? together([heading, details]) : "";
}

interface Caption { title: string; child?: string }
const dutyHeading = /^На КСП .+ залучен[іо]\s*[:.]$/iu;
const dutySubheadings = [
  /^(?:Позмінне )?управління боєм здійснюють(?: [ву] період з .+ [ву] складі)?\s*[:.]$/iu,
  /^Позмінна охорона та оборона КСП(?: .+)? [ву] складі\s*[:.]$/iu,
  /^Позмінну охорону та оборону КСП .+ здійснювали\s*[:.]$/iu,
];
const dutyCaption = (line: string) => dutyHeading.test(line) || dutySubheadings.some((pattern) => pattern.test(line));
const eventsCaption = /^([ВУ]\s+період\s+з\s+.+?\s+було\s+проведено\s*:)\s*(.*)$/iu;
export function isSharedCaption(text: string) {
  const line = compact(text);
  return isPbdStripCaption(line) || dutyCaption(line)
    || activityCaption.test(line) || eventsCaption.exec(line)?.[2] === "";
}

const periodLine = /^(Розвідка противника та виконання спланованих завдань) .+? (за період з 18:01 год \d{2}\.\d{2}\.\d{4} по 18:00 год \d{2}\.\d{2}\.\d{4})\s*(.*)$/iu;
const negativeLine = /^Штурмові дії .+ по противнику не проводились\.$/iu;

// Split out only a verified source label after the dates. Leave the
// remainder of the caption (including any parent unit) intact.
function eventGroup(title: string, unit?: string, battalion?: string): Caption {
  const range = dailyRange.exec(title);
  if (!range || !unit?.trim() || !/^[ВУ] $/iu.test(title.slice(0, range.index))) return { title };
  const tail = title.slice(range.index + range[0].length).replace(/ було проведено\s*:$/iu, "").trim();
  const label = compact(unit);
  if (!(key(tail) + " ").startsWith(key(label) + " ")) return { title };
  const time = /з 18 ?: ?00 /u.test(range[0]) ? "18:00" : "18:01";
  const prefix = "В період з " + time + " год " + range[1].replaceAll(" ", "") + " по 18:00 год " + range[2].replaceAll(" ", "");
  const parent = tail.slice(label.length).trim() || battalion?.trim();
  return {
    title: [prefix, parent, "було проведено:"].filter(Boolean).join(" "),
    child: label + ":",
  };
}

function combinePeriod(matches: RegExpExecArray[], complete: boolean, start: string, end: string): MergedSection {
  if (!matches.length) return { text: "" };
  const [, prefix, period] = matches[0];
  const values = matches.map((m) => m[3]);
  const counts = values.map((s) => {
    if (/^не здійснювалися\.?$/iu.test(s)) return 0;
    const number = /^(?:здійснювалися )?(\d+)(?: раз(?:и|ів)?)?\.?$/iu.exec(s)?.[1];
    return number === undefined ? NaN : Number(number);
  });
  const sum = counts.reduce((a, b) => a + b, 0);
  const expected = "за період з 18:01 год " + start + " по 18:00 год " + end;
  const samePeriod = matches.every((m) => key(m[2]) === key(expected));
  if (samePeriod && values.every((value) => /^(?:не заповнено\.?|[-—–])?$/iu.test(value))) {
    return { text: prefix + " " + period + " —.", warning: "Звірте незаповнене значення за період у пункті 3.3." };
  }
  if (!complete || !samePeriod || !Number.isSafeInteger(sum)) {
    // Custom remarks, incomplete values or different periods cannot be totalled.
    return { text: together(matches.map((m) => m[0])), warning: "Перевірте підсумок за період у пункті 3.3. Залишено вихідні формулювання." };
  }
  const noun = sum % 10 === 1 && sum % 100 !== 11 ? "раз" :
    [2, 3, 4].includes(sum % 10) && ![12, 13, 14].includes(sum % 100) ? "рази" : "разів";
  return { text: prefix + " " + period + (sum === 0 ? " не здійснювалися." : " здійснювалися " + sum + " " + noun + ".") };
}

interface TextGroup { title: string; paragraphs: string[] }
function group(groups: Map<string, TextGroup>, title: string, id = key(title)) {
  let entry = groups.get(id);
  if (!entry) {
    entry = { title, paragraphs: [] };
    groups.set(id, entry);
  } else {
    // The editor pads the end of the last group before the next heading.
    // Avoid inserting that padding between records from different sources.
    while (entry.paragraphs.length && !entry.paragraphs.at(-1)!.trim()) entry.paragraphs.pop();
  }
  return entry.paragraphs;
}

type SectionGroups = Map<string, { title: string; entries: Map<string, TextGroup> }>;
function subgroup(groups: SectionGroups, title: string, child = "") {
  const id = key(title);
  let parent = groups.get(id);
  if (!parent) {
    parent = { title, entries: new Map() };
    groups.set(id, parent);
  }
  return group(parent.entries, child);
}

function renderGroups(groups: SectionGroups) {
  const result: string[] = [];
  for (const section of groups.values()) {
    result.push(section.title);
    // Entries with no subheading go first so they cannot be attributed to
    // the previous source's last subheading.
    const plain = section.entries.get("");
    if (plain) result.push(body(plain.paragraphs));
    for (const entry of section.entries.values()) {
      if (entry.title) result.push(entry.title, body(entry.paragraphs));
    }
  }
  return together(result);
}

// Preserve the visible order of strip/BRO combinations from the first report.
// A repeated BRO name in a different strip intentionally has a different key.
function stripGroup(groups: Map<string, TextGroup>, caption: StripCaption) {
  const id = JSON.stringify([key(caption.strip), key(caption.unit)]);
  return group(groups, caption.title, id);
}

const periodStart = (date: string) => validCrewDate(date) && date !== "2000-01-01"
  ? displayCrewDate(shiftReportDate(date, -1)) : "";

export function dateMismatches(text: string, date: string, unit: string, counts?: Map<string, number>): DateMismatch[] {
  const start = periodStart(date);
  if (!start) return [];
  const end = displayCrewDate(date);
  const details: DateMismatch[] = [];
  for (const [i, line] of text.split(/\r\n?|\n/u).entries()) {
    const range = dailyRange.exec(compact(line));
    if (!range) continue;
    const from = range[1].replaceAll(" ", "");
    const to = range[2].replaceAll(" ", "");
    if (from === start && to === end) continue;
    const actual = from + "–" + to;
    const record = [unit, actual].filter(Boolean).join(" ");
    counts?.set(record, (counts.get(record) ?? 0) + 1);
    details.push({ unit, line, lineNumber: i + 1, message: "Вказано " + actual + ". Звітний період " + start + "–" + end + "." });
  }
  return details;
}

export function mergeByCaption(values: string[], date: string, options: BattalionActivity & { sourceLines?: string[] } = {}): MergedSection {
  const strips = new Map<string, TextGroup>();
  const expanded = new Set<string>();
  const duties: SectionGroups = new Map();
  const events: SectionGroups = new Map();
  const leads: string[] = [];
  const unlabelled: string[] = [];
  const periods: RegExpExecArray[] = [];
  const mismatches = new Map<string, number>();
  const details: DateMismatch[] = [];
  const start = periodStart(date);
  const end = start && displayCrewDate(date);
  // In mixed reports the two opening statements describe different kinds
  // of activity. Preserve both with their original unit and reporting times.
  const separateLeads = !!options.units?.length || values.some((value) => /^[ \t]*Вогневе\s+ураження\s+по\s+противнику\s+та\s+виконання\s+спланованих\s+завдань\s/imu.test(value));
  let complete = true;
  let allNegative = values.length > 0 && !separateLeads;
  for (const [index, value] of values.entries()) {
    const unit = options.units?.[index];
    const before: string[] = [];
    const afterPeriod: string[] = [];
    let dutyTitle = "";
    let currentStrip = "";
    let current = before;
    let periodCount = 0;
    let hadNegative = false;
    const errors = dateMismatches(options.sourceLines?.[index] ?? value, date, unit ?? "", mismatches);
    for (const error of errors) details.push(error);
    for (const line of normalizePbdPosition(value).split(/\r\n?|\n/u)) {
      const text = compact(line);
      const period = !separateLeads && (current === before || current === afterPeriod) && periodLine.exec(text);
      const caption = stripCaption(text, currentStrip);
      const event = eventsCaption.exec(text);
      if (period) {
        currentStrip = "";
        periods.push(period);
        periodCount++;
        current = afterPeriod;
      } else if (caption) {
        if (!caption.legacy) currentStrip = caption.unit ? "" : caption.strip;
        if (caption.unit && caption.strip) expanded.add(key(stripTitle(caption.strip).title));
        current = stripGroup(strips, caption);
      } else if (event) {
        currentStrip = "";
        const entry = eventGroup(compact(event[1]), unit, options.battalion);
        current = subgroup(events, entry.title, entry.child);
        if (event[2]) current.push(event[2]);
      } else if (dutyCaption(text)) {
        currentStrip = "";
        const parent = dutyHeading.test(text);
        const title = text.replace(/\s*[:.]$/u, ":");
        if (parent) dutyTitle = title;
        current = subgroup(duties, dutyTitle, parent ? "" : title);
      } else {
        if (current === before && negativeLine.test(text)) hadNegative = true;
        current.push(line);
      }
    }
    allNegative &&= hadNegative;
    complete &&= periodCount === 1;
    leads.push(body(before));
    if (afterPeriod.some((s) => s.trim())) unlabelled.push(body(afterPeriod));
  }
  const opening = options.units?.length ? companyActivity(leads, options, start, end) : undefined;
  const period = combinePeriod(periods, complete, start, end);
  const intro = allNegative ? leads.map((s) => s.split("\n").map((line) =>
    negativeLine.test(compact(line)) ? "Штурмові дії по противнику не проводились." : line).join("\n")) : leads;
  const result = [
    opening?.text ?? together([options.intro?.trim() ?? "", sharedText(intro)]), period.text, sharedText(unlabelled),
    ...Array.from(strips.values(), (entry) => {
      const content = body(entry.paragraphs);
      return !content.trim() && expanded.has(key(entry.title)) ? "" : together([entry.title, content]);
    }),
    options.duty?.trim() ?? "", renderGroups(duties), renderGroups(events),
  ];
  const issues = Array.from(mismatches, ([record, count]) => count > 1 ? record + " (×" + count + ")" : record);
  const warning = [
    opening?.warning, period.warning,
    issues.length ? "Звірте дати в пункті 3.3. Інший звітний період у " + issues.join(", ") + "." : "",
    unlabelled.length && strips.size ? "Записи без заголовка смуги залишено перед смугами. Перевірте їх розташування." : "",
  ].filter(Boolean).join(" ");
  return { text: together(result), warning, ...(details.length && { details }), ...(opening?.reviewRows?.length && { reviewRows: opening.reviewRows }) };
}
