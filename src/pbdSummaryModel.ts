import { displayCrewDate, validCrewDate } from "./crewRegister";
import { recoverSummaryImportNotes } from "./pbdImportNotes";
import { mergeSummaryFilePaths } from "./summaryFiles";
import { parsePbdSource, type ImportedPbdText, type PbdSummarySource } from "./pbdSummaryParse";
import { mergeExpenses, mergeIssues } from "./pbdSummaryLists";
import { cleanExpenseNames, expenseWeightRanges } from "./pbdExpenseCheck";
import { normalizePbdPosition, operationRows } from "./pbdStripCaptions";
import { dateChecks, expenseChecks, summaryRowChecks, type SummaryIssue } from "./pbdSummaryChecks";
import { periodReview } from "./pbdSummaryPeriods";
import { totalFormLines } from "./pbdSummaryTotals";
import { clean, equipmentNotes, isSharedCaption, mergeByCaption, mergeComposition, noChange, sharedText, type MergedSection } from "./pbdSummarySections";
import { mergeSummaryTable } from "./pbdSummaryTable";
import { paragraphs, sliceParagraph, validFormat, type Paragraph, type TextFormat } from "./pbdSummaryFormatting";

export const SUMMARY_PARTS = [
  ["1", "Висновки", "ВИСНОВКИ З ОЦІНКИ ПРОТИВНИКА"],
  ["2", "Склад підрозділів", "ПОЛОЖЕННЯ ТА СТАН ПІДРОЗДІЛІВ НАШИХ ВІЙСЬК"],
  ["2.1", "Зміни в складі", "Зміни в складі та положенні:"],
  ["2.2", "Положення підрозділів", "Положення військових частин (підрозділів):"],
  ["3", "Виконання завдань", "ХІД ВЕДЕННЯ БОЙОВИХ ДІЙ ТА ВИКОНАННЯ СПЛАНОВАНИХ ЗАВДАНЬ"],
  ["3.1", "За противника", "За противника"],
  ["3.2", "За свої війська", "За свої війська"],
  ["3.3", "Хід виконання", "Хід виконання спланованих завдань."],
  ["3.4", "Робота комісій", "Робота комісій, робочих та інспекційних груп."],
  ["3.5", "Додатковий пункт", "Хід фортифікаційного обладнання оборонного рубежу (за добу)."],
  ["4", "АС «Дзвін»", "СИСТЕМА АС ЦОК ЗС УКРАЇНИ (АС “ДЗВІН”)"],
  ["5", "Наступна доба", "ОСНОВНІ ЗАВДАННЯ, ЯКІ ПЛАНУЮТЬСЯ НА НАСТУПНУ ДОБУ."],
  ["6", "Втрати", "ВТРАТИ"],
  ["6.1", "Особовий склад", "ВІДОМОСТІ ПРО БЕЗПОВОРОТНІ ТА САНІТАРНІ ВТРАТИ ОСОБОВОГО СКЛАДУ"],
  ["6.2", "ОВТ", "ВТРАТИ ОВТ"],
  ["7", "Витрати", "ВІДОМОСТІ ЩОДО ВИТРАТ АВІАЦІЙНИХ ЗАСОБІВ УРАЖЕННЯ ПС, АА, ША, ППО, РВіА"],
  ["8", "Проблемні питання", "ПРОБЛЕМНІ ПИТАННЯ"],
  ["9", "Інші питання", "ІНШІ ПИТАННЯ."],
  ["10", "Співвідношення", "ЗАГАЛЬНЕ КІЛЬКІСНО–ЯКІСНЕ СПІВВІДНОШЕННЯ СИЛ І ЗАСОБІВ СТОРІН"],
] as const;

export const SUMMARY_FIELDS = {
  recipient: "Адресат у давальному відмінку, з номером АК",
  number: "Номер донесення",
  shortName: "Коротка назва батальйону",
  battalion: "Назва батальйону в родовому відмінку",
  regiment: "Коротка назва полку",
  locality: "Населений пункт КСП",
  commanderRole: "Посада командира",
  commanderRank: "Звання командира",
  commanderName: "Ім’я та прізвище командира",
  chiefRole: "Посада начальника штабу",
  chiefRank: "Звання начальника штабу",
  chiefName: "Ім’я та прізвище начальника штабу",
  fileNumber: "Номер справи",
  reference: "Підстава для обліку примірника",
  workstation: "Номер АРМ",
  author: "Виконав і надрукував",
};
export type SummaryHeader = Record<keyof typeof SUMMARY_FIELDS, string>;
export const BATTALION_FIELDS = {
  units: ["2", "Підрозділи у складі батальйону", "За замовчуванням — із завантажених ПБД"],
  completeness: ["2.2", "Укомплектованість батальйону", "Вкажіть загальні показники батальйону"],
  command: ["2.2", "Управління батальйоном", "Перед даними підрозділів"],
  intro: ["3.3", "Вступ до пункту 3.3", "Загальний текст перед відомостями підрозділів"],
  duty: ["3.3", "Чергування на КСП батальйону", "Після смуг, перед чергуваннями підрозділів"],
} as const;
export type BattalionKey = keyof typeof BATTALION_FIELDS;
export interface SummarySource extends PbdSummarySource {
  path: string;
  confirmedPeriod?: Partial<Record<"6.1" | "6.2", boolean>>;
}
export interface PbdSummaryState {
  version: 1;
  header: SummaryHeader;
  sources: SummarySource[];
  heldDate?: string;
  battalionData?: Partial<Record<BattalionKey, string>>;
  zeroAbsent?: Partial<Record<string, boolean>>;
  introductions: Record<"7" | "8", string>;
  additions: Record<string, string>;
  overrides: Record<string, string>;
  formats?: Partial<Record<"additions" | "overrides", Record<string, TextFormat>>>;
  review: string[];
}

const imprintReference = "Пункт 1.1 Переліку відомостей ЗСУ, що становлять службову інформацію (ПСІ-2026)";
const previousReference = imprintReference.replace("ПСІ-2026", "ПСІ-2025");

/** Carry the battalion's editable fields separately from the previous day's source reports and corrections. */
export function newPbdSummary(previous?: Pick<PbdSummaryState, "header" | "battalionData">): PbdSummaryState {
  const fields = Object.fromEntries(Object.keys(SUMMARY_FIELDS).map((key) => [key, ""])) as SummaryHeader;
  fields.reference = imprintReference;
  return {
    version: 1, header: { ...fields, ...previous?.header, number: "" }, sources: [], additions: {}, overrides: {}, review: [],
    ...(previous?.battalionData && { battalionData: { ...previous.battalionData } }),
    introductions: {
      "7": "Відомості щодо витрат боєприпасів, інженерних та авіаційних засобів ураження:",
      "8": "",
    },
  };
}

export const unitKey = (value: string) => value.replaceAll("№", "").normalize("NFKC").toLocaleLowerCase("uk-UA").replace(/[\s.№]+/gu, "");
const sectionKeys = new Set<string>(SUMMARY_PARTS.map(([id]) => id));
const maxDraftBytes = 19 * 1024 * 1024;
const maxSources = 64;
const validText = (v: unknown, length = 2_000_000): v is string => typeof v === "string" && v.length <= length
  && !/[^\P{Cc}\t\n\r]/u.test(v);
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isParts = (v: unknown) => isMap(v) && Object.entries(v).every(([k, t]) => sectionKeys.has(k) && validText(t));
const flagsValid = (v: unknown, keys: string[]) => v === undefined || (isMap(v)
  && Object.entries(v).every(([k, value]) => keys.includes(k) && typeof value === "boolean"));
function sourceValid(source: unknown): source is SummarySource {
  return isMap(source) && validText(source.fileName, 1000) && validText(source.path, 32768) && source.path.length > 0
    && validText(source.unit, 500) && !!unitKey(source.unit) && validText(source.date, 10) && validCrewDate(source.date)
    && validText(source.fingerprint, 128) && !!source.fingerprint && isParts(source.sections)
    && [source.kspName, source.signerName, source.signerRank, source.author].every((s) => s === undefined || validText(s, 1000))
    && flagsValid(source.confirmedPeriod, ["6.1", "6.2"])
    && Array.isArray(source.warnings) && source.warnings.every((warning) => validText(warning, 4000));
}

export function encodePbdSummary(state: PbdSummaryState): string {
  validateState(state);
  const payload = JSON.stringify(state);
  if (new TextEncoder().encode(payload).length > maxDraftBytes) throw new Error("Чернетка перевищує 19 МБ. Зменште кількість файлів або обсяг тексту.");
  return payload;
}
function validFormats(value: unknown, state: Record<string, unknown>) {
  if (value === undefined) return true;
  return isMap(value) && Object.entries(value).every(([field, values]) => {
    const texts = state[field];
    return (field === "overrides" || field === "additions") && isMap(values) && isMap(texts)
      && Object.entries(values).every(([k, format]) => sectionKeys.has(k) && typeof texts[k] === "string" && validFormat(texts[k], format));
  });
}
function validateState(v: unknown): asserts v is PbdSummaryState {
  if (!isMap(v) || v.version !== 1 || !isMap(v.header)
    || !Object.keys(SUMMARY_FIELDS).every((k) => validText((v.header as Record<string, unknown>)[k], 1000))
    || !isMap(v.introductions) || !validText(v.introductions["7"], 500) || !validText(v.introductions["8"], 500)
    || (v.battalionData !== undefined && (!isMap(v.battalionData)
      || !Object.entries(v.battalionData).every(([k, value]) => Object.hasOwn(BATTALION_FIELDS, k) && validText(value, 200000))))
    || !flagsValid(v.zeroAbsent, ["1", "6.1", "6.2"])
    || !isParts(v.additions) || !isParts(v.overrides) || !validFormats(v.formats, v) || !Array.isArray(v.review)
    || !v.review.every((key) => sectionKeys.has(key) && Object.hasOwn(v.overrides as object, key))
    || !Array.isArray(v.sources) || v.sources.length > maxSources || !v.sources.every(sourceValid)
    || (v.heldDate !== undefined && (v.sources.length > 0 || !validText(v.heldDate, 10) || !validCrewDate(v.heldDate)))
    || new Set(v.sources.map((s) => s.date)).size > 1
    || new Set(v.sources.map((s) => s.fingerprint)).size !== v.sources.length
    || new Set(v.sources.map((s) => unitKey(s.unit))).size !== v.sources.length) {
    throw new Error("Не вдалося відновити зведений ПБД. Початкову чернетку збережено без змін.");
  }
}
export function restorePbdSummary(payload: string): PbdSummaryState {
  const state: unknown = JSON.parse(payload);
  validateState(state);
  state.sources.forEach(recoverSummaryImportNotes);
  // Older text-only drafts may have Windows or classic Mac line breaks.
  for (const field of ["overrides", "additions"] as const) {
    for (const [id, text] of Object.entries(state[field])) {
      if (!state.formats?.[field]?.[id]) state[field][id] = text.replace(/\r\n?/gu, "\n");
    }
  }
  return state;
}

export function changeSources(state: PbdSummaryState, sources: SummarySource[]): PbdSummaryState {
  const changed = Object.keys(state.overrides).filter((id) => {
    const from = (all: SummarySource[]) => all.map((s) => [s.unit, s.date, s.sections[id]]);
    return JSON.stringify(from(state.sources)) !== JSON.stringify(from(sources));
  });
  // Keep edits tied to their day even if the last source was removed before a replacement.
  const heldDate = sources.length ? undefined : state.sources[0]?.date ?? state.heldDate;
  // A confirmation for missing counters applies only to this exact set of reports.
  const changedSet = state.sources.length !== sources.length
    || state.sources.some((s) => !sources.some((item) => s.fingerprint === item.fingerprint));
  return { ...state, ...(changedSet && state.zeroAbsent && { zeroAbsent: {} }), heldDate, sources, review: [...new Set([...state.review, ...changed])] };
}
function withFormat(state: PbdSummaryState, field: "additions" | "overrides", id: string, format?: TextFormat) {
  if (!format && !state.formats?.[field]?.[id]) return state;
  const formats = { ...state.formats };
  const sections = { ...formats[field] };
  if (format) sections[id] = format;
  else delete sections[id];
  if (Object.keys(sections).length) formats[field] = sections;
  else delete formats[field];
  return { ...state, formats: Object.keys(formats).length ? formats : undefined };
}

export function editAddition(state: PbdSummaryState, id: string, text: string, format?: TextFormat): PbdSummaryState {
  return { ...withFormat(state, "additions", id, format), additions: { ...state.additions, [id]: text } };
}

export function editSection(state: PbdSummaryState, id: string, text: string | undefined, format?: TextFormat): PbdSummaryState {
  const overrides = { ...state.overrides };
  if (text === undefined) delete overrides[id];
  else overrides[id] = text;
  return { ...withFormat(state, "overrides", id, text === undefined ? undefined : format), overrides, review: text === undefined ? state.review.filter((key) => key !== id) : state.review };
}
export function renameSource(state: PbdSummaryState, index: number, unit: string): PbdSummaryState {
  const name = unit.trim();
  if (!unitKey(name) || !validText(name, 500)) throw new Error("Вкажіть назву підрозділу.");
  if (state.sources.some((s, i) => i !== index && unitKey(s.unit) === unitKey(name))) throw new Error("Цей підрозділ уже враховано.");
  return changeSources(state, state.sources.map((s, i) => i === index ? { ...s, unit: name } : s));
}

export async function importPbdBatch(
  state: PbdSummaryState, paths: string[], read: (path: string) => Promise<ImportedPbdText>, replaceIndex?: number,
) {
  const incoming = mergeSummaryFilePaths([], paths);
  if (!incoming.length) return state;
  if (replaceIndex !== undefined && (incoming.length !== 1 || !state.sources[replaceIndex])) throw new Error("Для заміни виберіть один файл.");
  const next = [...state.sources];
  if (next.length + incoming.length - Number(replaceIndex !== undefined) > maxSources) throw new Error("В одному зведенні може бути до 64 донесень.");
  for (const path of incoming) {
    const name = path.split(/[\\/]/u).pop() ?? "";
    if (!/\.docx?$/iu.test(name) || name.startsWith("~$")) throw new Error("Оберіть збережений документ Word (.doc або .docx).");
    let source: SummarySource;
    try { source = { ...parsePbdSource(await read(path)), path }; }
    catch (error) { throw new Error(name + " — " + (error instanceof Error ? error.message : String(error))); }
    if (!sourceValid(source)) throw new Error(name + " — перевірте реквізити та розмір ПБД.");
    const expected = next[0]?.date ?? state.heldDate;
    if (expected && source.date !== expected) throw new Error(
      `${name} за ${displayCrewDate(source.date)}. Додавайте донесення за ${displayCrewDate(expected)} або почніть нове зведення.`);
    if (next.some((s, i) => i !== replaceIndex && (s.fingerprint === source.fingerprint || mergeSummaryFilePaths([s.path], [path]).length === 1)))
      throw new Error(name + " — цей файл уже додано. Для оновлення скористайтеся заміною.");
    if (next.some((s, i) => i !== replaceIndex && unitKey(s.unit) === unitKey(source.unit)))
      throw new Error(`Підрозділ «${source.unit}» уже враховано. Замініть його ПБД або уточніть назву.`);
    if (replaceIndex === undefined) next.push(source);
    else next[replaceIndex] = source;
    // Limit the whole batch before reading any more files. A failed batch changes nothing.
    encodePbdSummary({ ...state, heldDate: undefined, sources: next });
  }
  const compare = (a: SummarySource, b: SummarySource) => a.unit.localeCompare(b.unit, "uk", { numeric: true });
  // Separate imports should match a single batch. Preserve manual ordering and replacement slots.
  if (replaceIndex === undefined && state.sources.every((s, i) => !i || compare(state.sources[i - 1], s) <= 0)) {
    next.sort(compare);
  }
  return changeSources(state, next);
}

export interface PartResult {
  id: string; label: string; title: string; auto: string; text: string; warning: string; summed: boolean;
  absentRows?: number;
  details?: SummaryIssue[];
  expenseStatus?: string;
  periods: { index: number; unit: string; original: string; expected: string; confirmed: boolean }[];
}
function mergeSection(id: string, state: PbdSummaryState, values: string[], summed: boolean): MergedSection {
  const { sources, battalionData = {}, header } = state;
  const units = sources.map((s) => s.unit);
  const parts = values.map(clean);
  switch (id) {
    case "2.1": {
      const details = parts.filter((part) => part && !noChange.test(part.trim()));
      return { text: details.length ? details.join("\n") : parts.some(Boolean) ? "Без змін." : "" };
    }
    case "2.2": return mergeComposition(parts, units, battalionData);
    case "3.2": return mergeSummaryTable(parts);
    case "3.3": return mergeByCaption(parts, sources[0]?.date ?? "", {
      units, sourceLines: values, battalion: header.shortName.trim(), regiment: header.regiment.trim(), intro: battalionData.intro, duty: battalionData.duty,
    });
    case "3.4":
    case "3.5":
    case "4":
    case "5": return { text: sharedText(parts, id) };
    case "7": return mergeExpenses(parts);
    case "8": return mergeIssues(parts);
    case "9": return { text: parts.map((part, index) =>
      !part || /^[-–—]?\s*відсутні[.;]?$/iu.test(part.trim()) ? "" : units[index] + ":\n" + part).filter(Boolean).join("\n\n") };
    case "10": return { text: sharedText(parts) || "Згідно розвідувальних даних." };
    case "6.2":
      if (summed) {
        const notes = equipmentNotes(parts);
        return { text: /^Втрати ОВТ за період [^\n]+:\n[-–—]?\s*відсутні[.;]?$/iu.test(notes) ? "" : notes };
      }
      // Never collapse two unmatched numeric records just because their contents coincide.
      return { text: parts.some((p) => /\d/u.test(p)) ? parts.filter(Boolean).join("\n\n") : sharedText(parts) };
  }
  if (parts.length && noChange.test(parts[0]) && parts.every((s) => s === parts[0])) return { text: parts[0] };
  return { text: parts.map((text, i) => text ? sources[i].unit + ":\n" + text : "").filter(Boolean).join("\n\n") };
}
export function generateParts(state: PbdSummaryState): PartResult[] {
  const { sources, header } = state;
  const parts: PartResult[] = SUMMARY_PARTS.map(([id, label, title]) => {
    const raw = sources.map((s) => s.sections[id] ?? "");
    const counts = ["1", "6.1", "6.2"].includes(id) && sources.length > 0;
    const periods: PartResult["periods"] = [];
    const inputs = raw.map((value, index) => {
      if (id !== "6.1" && id !== "6.2") return value;
      const source = sources[index];
      const period = periodReview(id, value, source.date);
      if (!period) return value;
      const confirmed = !!source.confirmedPeriod?.[id];
      periods.push({ index, unit: source.unit, original: period.original, expected: period.expected, confirmed });
      return confirmed ? period.corrected : value;
    });
    const pending = periods.filter((period) => !period.confirmed);
    const total = counts && !pending.length ? totalFormLines(id, inputs, sources[0].date, {
      battalion: true, zeroAbsent: state.zeroAbsent?.[id],
    }) : null;
    const merged = mergeSection(id, state, total?.extra ?? inputs, !!total);
    let auto = numberRecords(id, [total?.text, merged.text].filter(Boolean).join("\n"));
    if (id === "3.3" || id === "7") auto = cleanExpenseNames(auto);
    let warning = "";
    if (id === "2" && sources.length) {
      const units = state.battalionData?.units?.trim().replace(/[.;]+$/u, "") || sources.map((s) => s.unit).join(", ");
      auto = [`У складі ${header.battalion.trim() || header.shortName.trim() || "батальйону"}: ${units}.`, auto].filter(Boolean).join("\n");
    }
    if (pending.length) warning = "Інший звітний період у " + pending.map((p) => p.unit + " (" + p.original + ")").join(", ")
      + ". Підрахунок призупинено. Перевірте дати в цьому розділі.";
    else if (counts && !total) warning = "Форми різняться або бракує даних. Збережено вихідний текст без підсумовування.";
    else if (total?.incomplete) warning = "Є незаповнені числа. Для цих полів залишено прочерк.";
    else if (raw.some((s) => /не заповнено/iu.test(s))) warning = "У вихідних ПБД є незаповнені поля. Перевірте текст.";
    warning = [merged.warning, warning, total?.inconsistent && "У вихідному ПБД загальна кількість ОВТ не дорівнює сумі складових."].filter(Boolean).join(" ");
    const text = [state.overrides[id] ?? auto, state.additions[id]].filter((t) => t?.trim()).join("\n");
    const manual = state.overrides[id] !== undefined && state.overrides[id] !== auto;
    const details: SummaryIssue[] = [];
    if (id === "3.3") {
      details.push(...dateChecks(text, sources[0]?.date ?? state.heldDate ?? "", merged.details ?? [], manual));
      if (manual) warning = "";
      if (details.length && !warning.includes("Звірте дати")) warning = ["Звірте дати в пункті 3.3.", warning].filter(Boolean).join(" ");
    }
    if (!manual) for (const p of pending) {
      const rows = inputs[p.index].split("\n");
      const first = rows.findIndex((line) => p.original.split(", ").some((pair) =>
        pair.split("–").every((day) => line.replace(/\s/gu, "").includes(day))));
      if (first >= 0) details.push({ section: id, unit: p.unit, line: rows[first], lineNumber: first + 1,
        message: "Вказано " + p.original + ". Звітний період " + p.expected + "." });
    }
    if (!manual && warning) details.push(...summaryRowChecks(id, text, merged.reviewRows, details, !!total?.inconsistent));
    return { id, label, title, auto, text, warning, summed: !!total, absentRows: total?.absentRows, periods, details };
  });
  const activity = parts.find((p) => p.id === "3.3")!;
  const ledger = parts.find((p) => p.id === "7")!;
  if (sources.length || activity.text || ledger.text) {
    const checked = expenseChecks(sources, activity, ledger);
    const edited = state.overrides["7"] !== undefined && state.overrides["7"] !== ledger.auto;
    ledger.warning = [!edited && ledger.warning, checked.warning].filter(Boolean).join(" ");
    ledger.details = [...checked.details, ...(ledger.details ?? [])];
    ledger.expenseStatus = checked.summary;
  }
  return parts;
}

export function summaryNumber(value: string): string {
  return value.trim().replace(/^(?:№\s*)+/u, "");
}

export const roleTitle = (h: SummaryHeader, who: "commander" | "chief") =>
  h[who + "Role" as "commanderRole" | "chiefRole"].trim() ||
    [who === "commander" ? "Командир" : "Начальник штабу", h.battalion.trim(), h.regiment.trim()].filter(Boolean).join(" ");

export type SummaryLine = Paragraph & { kind: "mark" | "recipient" | "title" | "heading" | "subheading" | "body" | "lead" | "unit" | "row" | "position" | "signature" | "date" | "imprint" | "note" };
// These are labels in the form. User-entered prose keeps the body style.
const formCaptions = new Set([
  "Орієнтовні втрати противника протягом доби", "Склад та бойовий порядок:",
  "Укомплектованість", "Управління підрозділами здійснюється:", "Управління підрозділами здійснюється.", "Положення підрозділів:",
  "Противником нанесено:",
]);
export interface SummaryDoc { lines: SummaryLine[] }

export function paragraphKind(id: string, line: string, index: number, labels: Set<string>) {
  const caption = formCaptions.has(line.trim())
    || (index === 0 && id === "1" && line === "Згідно розвідувальних даних.")
    || (index === 0 && id === "2" && line.startsWith("У складі ") && line.includes(":"));
  return labels.has(line) || line.trim() === "ВИСНОВКИ" || (id === "3.3" && isSharedCaption(line)) ? "unit"
    : line.split("\t").length === 6 ? "row" : caption ? "lead" : "body";
}

// Word list numbers live outside w:t. Rebuild only recognizable automatic
// lists in the output, never edit the source text or re-number manual prose.
function numberRecords(id: string, text: string) {
  if (id !== "3.3" && id !== "7") return text;
  const record = id === "3.3"
    ? /^\d{1,2}:\d{2}\s*\(\d{2}\.\d{2}\.\d{4}\)\s*,/u
    : /\d\s*шт\.?\s*[.;]?$/iu;
  let counter = 0;
  return text.split("\n").map((line) => {
    const ordinal = /^\s*(\d{1,3})[.)]\s+/u.exec(line);
    if (ordinal) {
      counter = Number(ordinal[1]);
      return line;
    }
    if (!record.test(line.trim()) || line.includes("\t")) {
      if (id === "3.3" && line.trim()) counter = 0;
      return line;
    }
    return ++counter + (id === "3.3" ? ") " : ". ") + line.trimStart();
  }).join("\n");
}

// Manual additions can still contain the original suffix. Strip only the
// identified weight at publication and keep the formatting on either side.
function publishParagraph(p: Paragraph): Paragraph {
  const ranges = expenseWeightRanges(p.text);
  if (!ranges.length) return p;
  const pieces: Paragraph[] = [];
  let pos = 0;
  for (const range of ranges) {
    if (range.from > pos) pieces.push(sliceParagraph(p, pos, range.from));
    pos = range.to;
  }
  if (pos < p.text.length) pieces.push(sliceParagraph(p, pos));
  const out: Paragraph = { text: pieces.map((piece) => piece.text).join("") };
  if (p.align) out.align = p.align;
  if (pieces.some((piece) => piece.runs)) out.runs = pieces.flatMap((piece) => piece.runs ?? [{ text: piece.text }]);
  return out;
}

export function summaryDocument(state: PbdSummaryState, parts = generateParts(state)): SummaryDoc {
  const { header: h, sources } = state;
  const date = displayCrewDate(sources[0]?.date ?? state.heldDate ?? "");
  const lines: SummaryLine[] = [];
  const add = (kind: SummaryLine["kind"], text: string) => { lines.push({ kind, text }); };
  add("mark", "Для службового користування\nПрим. № 1\nФорма №5.18/КЦ");
  add("recipient", h.recipient.trim().toLocaleUpperCase("uk-UA") || "КОМАНДИРУ ________________");
  const number = summaryNumber(h.number);
  const sender = [h.battalion.trim() || "________", h.regiment.trim() || "________"].join(" ");
  add("title", `ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ №${number || "____"} КОМАНДИРА ${sender}, КСП – ${h.locality.trim() || "________"}, 18:00 ${date}. Карта 1:100 000.`);
  const labels = new Set(sources.map((s) => s.unit + ":"));
  for (const part of parts) {
    if (part.id === "3.5" && !part.text.trim()) continue;
    const suffix = part.id === "2.1" ? " " : ". ";
    add(part.id.includes(".") ? "subheading" : "heading", part.id + suffix + part.title);
    const blocks = (["overrides", "additions"] as const).flatMap((field) => {
      const text = state[field][part.id] ?? (field === "overrides" ? part.auto : "");
      if (!text.trim()) return [];
      const manual = state[field][part.id] !== undefined;
      const normalized = part.id === "3.3" && manual ? normalizePbdPosition(text) : text;
      const rows = paragraphs(part.id, { text: normalized, format: state.formats?.[field]?.[part.id] });
      if (manual && part.id === "3.3") {
        return operationRows(normalized).map(({ text, index }) => {
          const row = rows[index];
          return text === row.text ? publishParagraph(row) : { text, ...(row.align && { align: row.align }) };
        });
      }
      return manual && part.id === "7" ? rows.map(publishParagraph) : rows;
    });
    if (part.id === "7" || part.id === "8") {
      const intro = state.introductions[part.id].trim();
      if (intro && part.id === "7" && part.text.trim() === "Відсутні") {
        const line = blocks.find((p) => p.text.trim())!;
        const at = line.text.indexOf("Відсутні");
        lines.push({ kind: "body", ...sliceParagraph(line, at, at + "Відсутні".length, intro + " ") });
        continue;
      }
      if (intro && !part.text.trimStart().startsWith(intro)) add(part.id === "8" ? "lead" : "body", intro);
    }
    for (const [index, block] of blocks.entries()) {
      const line = block.text;
      if (!line.trim()) {
        // Keep intentional gaps within a section without adding a blank
        // paragraph for an entirely empty section.
        if (index > 0 && index < blocks.length - 1 && blocks[index - 1].text.trim()) add("body", "");
        continue;
      }
      if (part.id === "2.2") {
        const prefix = line.slice(0, line.indexOf(":") + 1);
        if (labels.has(prefix) && line.slice(prefix.length).trim()) {
          lines.push({ kind: "unit", ...sliceParagraph(block, 0, prefix.length) });
          lines.push({ kind: "body", ...sliceParagraph(block, line.length - line.slice(prefix.length).trimStart().length) });
          continue;
        }
      }
      lines.push({ kind: paragraphKind(part.id, line, index, labels), ...block });
    }
  }
  for (const who of ["commander", "chief"] as const) {
    add("position", roleTitle(h, who));
    add("signature", h[`${who}Rank`].trim() + "\t" + h[`${who}Name`].trim());
    add("date", date + (who === "chief" ? "." : ""));
  }
  const workstation = summaryNumber(h.workstation);
  const reference = h.reference.trim();
  const useCurrent = !reference || (reference === previousReference && date.endsWith(".2026"));
  add("imprint", ["Надруковано один примірник.", `Прим. № _____ – до справи №${summaryNumber(h.fileNumber) || "________"}`,
    useCurrent ? imprintReference : reference, "АРМ №" + (workstation ? " " + workstation : "____________________________"),
    "Виконав і надрукував " + (h.author.trim() || "____________________________"), date].join("\n"));
  return { lines };
}

export function summaryFileName(state: PbdSummaryState): string {
  if (!state.sources.length) return "Підсумкове_донесення_командира_батальйону.docx";
  const [year, month, day] = state.sources[0].date.split("-");
  const unit = state.header.shortName.trim().replace(/[<>:"/\\|?*]|\p{Cc}/gu, "_").replace(/[ .]+$/u, "").slice(0, 96);
  return `${day}_${month}_${year.slice(-2)}_Підсумкове_донесення_командира_${unit || "батальйону"}.docx`;
}
