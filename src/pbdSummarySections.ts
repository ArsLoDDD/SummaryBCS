import { displayCrewDate } from "./crewRegister";
import { shiftReportDate } from "./documentDate";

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
export function sharedText(blocks: string[]) {
  const values = distinct(blocks);
  const detailed = values.filter((s) => !noChange.test(s.trim()));
  return detailed.length ? together(detailed) : values[0] ?? "";
}

export interface MergedSection { text: string; warning?: string }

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

export function mergeComposition(values: string[], units: string[]): MergedSection {
  const parts = values.map(compositionParts);
  const result: string[] = [];
  const warnings: string[] = [];
  for (const [index, caption] of compositionCaptions.entries()) {
    const texts = parts.map((p) => p.values[index]);
    if (!texts.some(Boolean) && !parts.some((p) => p.seen.has(index))) continue;
    result.push(caption);
    if (index === 0) {
      texts.forEach((text, i) => {
        if (!text.trim()) return;
        const label = units[i] + ":";
        result.push(key(text).startsWith(key(label)) ? text : label + "\n" + text);
      });
    } else if (index === 1) {
      const merged = completeness(texts);
      result.push(merged.text);
      if (merged.warning) warnings.push(merged.warning);
    } else {
      result.push(index === 3 ? positionParagraphs(texts) : sharedText(texts));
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
function stripCaption(line: string): Caption | undefined {
  const text = compact(line);
  if (text.length > 600) return;
  // Match only stand-alone captions. Text that merely contains the same
  // wording in a sentence must not move any following paragraphs.
  const bro = /^[УВ] межах БРО (.+?) смуги оборони (.+?)\s*:$/iu.exec(text);
  if (bro) return { title: "У межах смуги оборони " + bro[2] + ":", child: "БРО " + bro[1] + ":" };
  const regular = /^(?:[УВ] межах смуги(?: оборони)? |[Сс]муга(?: оборони)?\s*(?:[:–—-]\s*| ))(.+?)\s*:$/iu.exec(text)
    ?? /^Смуга(?: оборони)?\s*[:–—-]\s*(.+)$/iu.exec(text)
    ?? /^Смуга(?: оборони)? (№?\s*\d+|[«“"][^»”"]+[»”"]|\p{L})$/iu.exec(text);
  if (regular) {
    const nested = /^(.+?)\s*\((БРО .+?)\)$/iu.exec(regular[1]);
    return { title: "У межах смуги оборони " + (nested?.[1] ?? regular[1]) + ":", child: nested ? nested[2] + ":" : undefined };
  }
  if (/^[УВ] межах БРО .+:$/iu.test(text)) return { title: text };
}

const dutyCaption = /^(?:На КСП .+ залучені|Позмінне управління боєм здійснюють|Управління боєм здійснюють|Позмінна охорона та оборона КСП у складі)\s*[:.]$/iu;
const eventsCaption = /^([ВУ]\s+період\s+з\s+.+?\s+було\s+проведено\s*:)\s*(.*)$/iu;
const childCaption = /^БРО .+:$/iu;
export function isSharedCaption(text: string) {
  const line = compact(text);
  return !!stripCaption(line) || childCaption.test(line) || dutyCaption.test(line) || eventsCaption.exec(line)?.[2] === "";
}

const periodLine = /^(Розвідка противника та виконання спланованих завдань) .+? (за період з 18:01 год \d{2}\.\d{2}\.\d{4} по 18:00 год \d{2}\.\d{2}\.\d{4})\s*(.*)$/iu;
const negativeLine = /^Штурмові дії .+ по противнику не проводились\.$/iu;
function combinePeriod(matches: RegExpExecArray[], complete: boolean, date: string): MergedSection {
  if (!matches.length) return { text: "" };
  const [, prefix, period] = matches[0];
  const values = matches.map((m) => m[3]);
  const counts = values.map((s) => {
    if (/^не здійснювалися\.?$/iu.test(s)) return 0;
    const number = /^(?:здійснювалися )?(\d+)(?: раз(?:и|ів)?)?\.?$/iu.exec(s)?.[1];
    return number === undefined ? NaN : Number(number);
  });
  const sum = counts.reduce((a, b) => a + b, 0);
  const expected = date === "2000-01-01" ? "" : "за період з 18:01 год " + displayCrewDate(shiftReportDate(date, -1)) + " по 18:00 год " + displayCrewDate(date);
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
function group(groups: Map<string, TextGroup>, title: string) {
  const id = key(title);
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

export function mergeByCaption(values: string[], date: string): MergedSection {
  const strips: SectionGroups = new Map();
  const duties: SectionGroups = new Map();
  const events = new Map<string, TextGroup>();
  const leads: string[] = [];
  const unlabelled: string[] = [];
  const periods: RegExpExecArray[] = [];
  let complete = true;
  let allNegative = values.length > 0;
  for (const value of values) {
    const before: string[] = [];
    const afterPeriod: string[] = [];
    let dutyTitle = "";
    let stripTitle = "";
    let current = before;
    let periodCount = 0;
    let hadNegative = false;
    for (const line of value.split("\n")) {
      const text = compact(line);
      const period = periodLine.exec(text);
      const caption = stripCaption(text);
      const event = eventsCaption.exec(line.trim());
      if (period) {
        stripTitle = "";
        periods.push(period);
        periodCount++;
        current = afterPeriod;
      } else if (caption) {
        stripTitle = caption.title;
        current = subgroup(strips, stripTitle, caption.child);
      } else if (stripTitle && childCaption.test(text)) {
        current = subgroup(strips, stripTitle, text);
      } else if (event) {
        stripTitle = "";
        current = group(events, compact(event[1]));
        if (event[2]) current.push(event[2]);
      } else if (dutyCaption.test(text)) {
        stripTitle = "";
        const parent = /^На КСП /iu.test(text);
        if (parent) dutyTitle = text;
        current = subgroup(duties, dutyTitle, parent ? "" : text);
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
  const period = combinePeriod(periods, complete, date);
  const intro = allNegative ? leads.map((s) => s.split("\n").map((line) =>
    negativeLine.test(compact(line)) ? "Штурмові дії по противнику не проводились." : line).join("\n")) : leads;
  const result = [sharedText(intro), period.text, sharedText(unlabelled)];
  for (const section of [...strips.values(), ...duties.values()]) {
    result.push(section.title);
    // Entries with no subheading go first so they cannot be attributed to
    // the previous source's last subheading.
    const plain = section.entries.get("");
    if (plain) result.push(body(plain.paragraphs));
    for (const entry of section.entries.values()) {
      if (entry.title) result.push(entry.title, body(entry.paragraphs));
    }
  }
  for (const entry of events.values()) result.push(entry.title, body(entry.paragraphs));
  const warning = [period.warning, unlabelled.length && strips.size ? "Записи без заголовка смуги залишено перед смугами. Перевірте їх розташування." : ""].filter(Boolean).join(" ");
  return { text: together(result), warning };
}
