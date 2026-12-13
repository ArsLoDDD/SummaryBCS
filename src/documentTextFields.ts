import { DEFAULT_LOCALITY_COUNT, localityFields, localityListPattern, localityRows, positionExamplePattern } from "./documentPlaceFields";
import { personRecords, resizePersonRecords } from "./personRecords";
import { attendanceText, defaultHours, hoursError, validHours, type AttendanceHours } from "./attendanceHours";
import { isValidAttachedFrom } from "./structure";
import type { DirectoryName, DirectoryPerson } from "./documentDirectory";

export const textFieldNames = {
  area: "Район", locality: "Населений пункт", localities: "Населені пункти", coordinates: "Координати", unit: "Підрозділ", office: "Назва КСП",
  strip: "Смуга", vehicle: "Автомобіль", plate: "Номер авто",
  title1: "Назва 1", title2: "Назва 2", title3: "Назва 3", title4: "Назва 4",
  extra1: "Значення 1", extra2: "Значення 2", extra3: "Значення 3", extra4: "Значення 4",
} as const;
export type TextKey = keyof typeof textFieldNames;
export const textKeys = Object.keys(textFieldNames) as TextKey[];
export const documentFieldNames = {
  crew: "Екіпаж", position: "Позиція", name: "ПІБ", person: "Звання і ПІБ", rank: "Звання", job: "Посада",
  profile: "Посада, звання і ПІБ", names: "Список ПІБ", roster: "Список осіб", profiles: "Список із посадами",
  additional: "Інші особи",
  hours: "Чергування", hoursName: "Чергування за ПІБ", hoursProfile: "Чергування з посадами",
  ...textFieldNames,
} as const;
export type DocumentField = keyof typeof documentFieldNames;
export interface DocumentFill extends Partial<Record<TextKey, string>> {
  pattern: string;
  localityCount?: number;
  crew?: DirectoryName;
  position?: DirectoryName;
  people?: DirectoryPerson[];
  additional?: DirectoryPerson[];
  times?: AttendanceHours;
}
export interface FieldText { text: string; fill?: DocumentFill }
export const fieldMarker = (field: DocumentField) => "{{" + documentFieldNames[field] + "}}";
const aliases = new Map<string, DocumentField>([
  ...Object.keys(documentFieldNames).map((k): [string, DocumentField] => [documentFieldNames[k as DocumentField].toLowerCase(), k as DocumentField]),
  ["тестнп", "locality"], ["тест нп", "locality"], ["нп", "locality"], ["н.п.", "locality"],
  ["координати позиції", "coordinates"], ["координати mgrs", "coordinates"], ["mgrs", "coordinates"], ["кори", "coordinates"],
  ["тесткори", "coordinates"], ["тесткоординати", "coordinates"], ["тестmgrs", "coordinates"],
  ["тест кори", "coordinates"], ["тест координати", "coordinates"], ["тест mgrs", "coordinates"],
  ["тестрозиція", "position"], ["склад", "roster"], ["склад екіпажу", "roster"],
  ["назва екіпажу", "crew"], ["назва позиції", "position"], ["людина", "name"], ["особи", "name"], ["особа", "name"],
  ["піб осіб", "name"], ["звання та піб", "person"], ["тестекіпаж", "crew"], ["тестпозиція", "position"],
  ["тест екіпаж", "crew"], ["тест позиція", "position"], ["коротка назва екіпажу", "crew"],
  ["смуга відповідальності", "strip"], ["назва смуги", "strip"], ["сектор роботи", "strip"],
  ["тестсмуга", "strip"], ["тест смуга", "strip"],
]);
const marker = /\{\{([^{}\r\n]{1,80})\}\}|(?<![\p{L}\p{N}_])(?:ТЕСТ_?(?:ЕКІПАЖ|СМУГА|ПОЗИЦІЯ|РОЗИЦІЯ|НП|КОРИ|КООРДИНАТИ|MGRS)|КОРОТКА_НАЗВА_ЕКІПАЖУ)(?![\p{L}\p{N}_])/giu;
export const timeFields: DocumentField[] = ["hours", "hoursName", "hoursProfile"];
export const personFields: DocumentField[] = [...timeFields, "name", "person", "job", "rank", "profile", "names", "roster", "profiles"];
interface Occurrence { field: DocumentField; index?: number; token: string; start: number; end: number }
function occurrences(pattern: string): Occurrence[] {
  const matches: Occurrence[] = [];
  for (const match of pattern.matchAll(marker)) {
    const key = (match[1] ?? match[0]).trim().toLowerCase().replace(/[_\s]+/gu, " ")
      .replace(/^(назва [1-4]) · [а-яіїєґ0-9 ]{1,60}$/u, "$1");
    const numbered = /^(.+) ([1-9]\d?|100)$/u.exec(key);
    const field = aliases.get(key) ?? (numbered && aliases.get(numbered[1]));
    if (field && (aliases.has(key) || personFields.includes(field))) {
      const index = numbered && personFields.includes(field) ? Number(numbered[2]) - 1 : undefined;
      matches.push({ field, index, token: match[0], start: match.index, end: match.index + match[0].length });
    }
  }
  return matches;
}
/** Expand older position-only patterns on selection, never while restoring a saved document. */
export function withPositionCoordinates(pattern: string): string {
  pattern = positionExamplePattern(pattern);
  const fields = occurrences(pattern);
  const place = fields.find(({ field }) => field === "position");
  if (!place || fields.some(({ field }) => field === "coordinates")) return pattern;
  const end = place.end + (/^[ \t]*[»”"]/u.exec(pattern.slice(place.end))?.[0].length ?? 0);
  return pattern.slice(0, end) + " (" + fieldMarker("coordinates") + ")" + pattern.slice(end);
}

/** Keep the linked locality separate from a free list of names. */
export function withPositionFields(pattern: string): string {
  pattern = withPositionCoordinates(pattern);
  const fields = occurrences(pattern);
  const place = fields.find(({ field }) => field === "position");
  if (!place || fields.some(({ field }) => field === "locality")) return pattern;
  let end = place.end + (/^[ \t]*[»”"]/u.exec(pattern.slice(place.end))?.[0].length ?? 0);
  const coordinates = fields.find((item) => item.field === "coordinates" && item.start >= end);
  if (coordinates && /^[ \t\u00a0]*\(?[ \t]*$/u.test(pattern.slice(end, coordinates.start))) {
    end = coordinates.end + (/^[ \t]*\)/u.exec(pattern.slice(coordinates.end))?.[0].length ?? 0);
  }
  return pattern.slice(0, end) + ", н. п. " + fieldMarker("locality") + pattern.slice(end);
}

/** Translate a numbered list in a working copy, preserving its entered values.
 * Numbered fields used elsewhere in the text retain their original meaning. */
export function editablePlaceList(fill: DocumentFill): DocumentFill {
  const pattern = localityListPattern(fill.pattern);
  if (!presentFields(pattern).includes("localities")) return fill;
  const existing = localityRows(fill.localities, fill.localityCount);
  if (pattern === fill.pattern) {
    return existing.length ? fill : { ...fill, localityCount: DEFAULT_LOCALITY_COUNT };
  }
  const before = occurrences(fill.pattern);
  const after = occurrences(pattern);
  const slots = ["extra1", "extra2", "extra3", "extra4"] as const;
  const values = slots.filter((key) => before.filter((item) => item.field === key).length
    > after.filter((item) => item.field === key).length).map((key) => fill[key] ?? "");
  const rows = [...existing, ...values];
  return { ...fill, pattern, ...(rows.length ? localityFields(rows) : { localityCount: DEFAULT_LOCALITY_COUNT }) };
}

export function presentFields(pattern: string): DocumentField[] {
  return [...new Set(occurrences(pattern).map(({ field }) => field))];
}

export const nameFormats = ["name", "person", "profile"] as const;
type NameFormat = typeof nameFormats[number];
const timeFormats = { name: "hoursName", person: "hours", profile: "hoursProfile" } as const;
const listFormats = { name: "names", person: "roster", profile: "profiles" } as const;

/** Only repeated singular fields get slots. A single field, an explicit list
 * and a deliberate reference to an existing number keep their own semantics. */
export function independentPersonPattern(pattern: string, inserted?: { start: number; end: number }): string {
  const first = pattern.indexOf("{{");
  if (first < 0 || pattern.indexOf("{{", first + 2) < 0) return pattern;
  const groups = new Map<string, Occurrence[]>();
  for (const item of occurrences(pattern)) {
    const { field, token } = item;
    if (field === "name" && /^\{\{\s*(?:піб[\s_]+осіб|особи)\s*\}\}$/iu.test(token)) continue;
    const group = field === "rank" || field === "job" ? field
      : field === "name" || field === "person" || field === "profile" ? "identity" : undefined;
    if (!group) continue;
    const groupRows = groups.get(group) ?? [];
    groupRows.push(item);
    groups.set(group, groupRows);
  }
  const replacements = new Map<number, string>();
  for (const rows of groups.values()) {
    if (rows.length < 2) continue;
    if (inserted) {
      // Inserting before an already filled name must not move it to the new field.
      const added = (item: Occurrence) => Number(item.start >= inserted.start && item.end <= inserted.end);
      rows.sort((a, b) => added(a) - added(b));
    }
    const occupied = new Set(rows.map(({ index }) => index));
    let slot = 0;
    for (const { start, field, index } of rows) {
      if (index !== undefined) continue;
      while (occupied.has(slot)) slot++;
      if (slot >= 100) {
        if (inserted) throw new Error("В одному фрагменті може бути до 100 різних осіб.");
        return pattern;
      }
      replacements.set(start, "{{" + documentFieldNames[field] + " " + (++slot) + "}}");
    }
  }
  return replacements.size ? pattern.replace(marker, (token, _label, start) => replacements.get(start) ?? token) : pattern;
}

// Offer a single format selector only for uniform name fields. Leave a mixture
// of different formats or separate rank/job columns as authored.
export function currentNameFormat(keys: DocumentField[]): NameFormat | undefined {
  const names = keys.filter((key) => personFields.includes(key));
  if (!names.length) return;
  return nameFormats.find((format) => names.every((key) => key === format || key === listFormats[format] || key === timeFormats[format]));
}

export function changeNameFormat(pattern: string, format: NameFormat): string {
  const previous = currentNameFormat(presentFields(pattern));
  if (!previous || previous === format) return pattern;
  let cursor = 0, result = "";
  for (const { start, end, field, index } of occurrences(pattern)) {
    if (!personFields.includes(field)) continue;
    const label = documentFieldNames[field === previous ? format : timeFields.includes(field) ? timeFormats[format] : listFormats[format]];
    const suffix = index === undefined ? "" : " " + (index + 1);
    result += pattern.slice(cursor, start) + "{{" + label + suffix + "}}";
    cursor = end;
  }
  return result + pattern.slice(cursor);
}

/** Change one plain list into a time sheet, retaining its display format and the surrounding prose. */
export function toggleHoursPattern(pattern: string): string {
  const rows = occurrences(pattern).filter(({ field }) => personFields.includes(field));
  if (rows.length !== 1 || rows[0].index !== undefined) return pattern;
  const { field, start, end } = rows[0];
  const format = currentNameFormat([field]);
  if (!format || field === format) return pattern;
  const next = timeFields.includes(field) ? listFormats[format] : timeFormats[format];
  return pattern.slice(0, start) + fieldMarker(next) + pattern.slice(end);
}

export function personRequirements(pattern: string) {
  const fields = occurrences(pattern).filter(({ field }) => personFields.includes(field));
  const minimum = fields.reduce((count, item) => Math.max(count, (item.index ?? 0) + 1), 0);
  const indexed = !!fields.length && fields.every((item) => item.index !== undefined);
  const showRank = fields.some(({ field }) => !["name", "job", "names", "hoursName"].includes(field));
  const showJob = fields.some(({ field }) => ["job", "profile", "profiles", "hoursProfile"].includes(field));
  if (indexed && personRecords(pattern)) return { minimum: 1, indexed: false, showRank, showJob };
  return { minimum, indexed, showRank, showJob };
}
export function documentFieldCaption(pattern: string, key: DocumentField): string {
  const label = documentFieldNames[key];
  if (!key.startsWith("title")) return label;
  const marker = occurrences(pattern).find((item) => item.field === key)?.token;
  const caption = marker?.slice(2, -2).split(" · ")[1];
  return caption ? "Назва " + caption : label;
}
export function fieldSummary(pattern: string): string[] {
  const fields = presentFields(pattern);
  const labels = fields.filter((key) => !personFields.includes(key)).map((key) => documentFieldCaption(pattern, key));
  const { minimum, indexed } = personRequirements(pattern);
  if (fields.some((key) => timeFields.includes(key))) labels.push("Години");
  if (minimum) labels.push(indexed ? "Особи · " + minimum : "Особи");
  return labels;
}
export function makeSpreadsheetFill(pattern: string, unitName?: string, office?: string): DocumentFill {
  const optionalLine = (input?: string) => {
    const text = input?.replace(/[\s\u0085]+/gu, " ").trim();
    return text && singleLine(text, 250) ? text : undefined;
  };
  return { pattern, unit: optionalLine(unitName), office: optionalLine(office) };
}
/** Fill optional saved defaults only when they fit. A long source can still be shortened in the editor. */
export function startDocumentText(pattern: string, limit: number, unitName?: string, office?: string, date?: string): FieldText {
  pattern = independentPersonPattern(pattern);
  if (personRecords(pattern)) pattern = resizePersonRecords(pattern, [], []);
  if (pattern.length > limit) return { text: pattern };
  const times = date ? defaultHours(date) : undefined;
  try { return fillDocumentText(editablePlaceList({ ...makeSpreadsheetFill(pattern, unitName, office), times }), limit); }
  catch { return fillDocumentText({ pattern, times }, limit); }
}
function displayValue(fill: DocumentFill, field: DocumentField, index?: number): string {
  if (field === "localities") return localityRows(fill.localities, fill.localityCount)
    .map((value, i) => value.trim() || "{{НП " + (i + 1) + "}}").join(", ");
  if (field === "additional") return displayValue({ pattern: "", people: fill.additional }, "person");
  if (field === "crew" || field === "position") return fill[field]?.name.trim() ?? "";
  if (!personFields.includes(field)) return fill[field as TextKey]?.trim() || "";
  if (!fill.people?.length) return "";
  const people = index === undefined ? fill.people : fill.people.slice(index, index + 1);
  const values = people.map(({ name, rank, job, attachedFrom }) => {
    if (field === "rank") return rank.trim();
    if (field === "job") return job.trim();
    if (!name.trim()) return "";
    const unit = attachedFrom?.trim();
    const displayName = name.trim() + (unit ? " (" + unit + ")" : "");
    if (field === "name" || field === "names" || field === "hoursName") return displayName;
    if (!rank.trim()) return "";
    const summary = rank.trim() + " " + displayName;
    if (field === "profile" || field === "profiles" || field === "hoursProfile") return job.trim() && job.trim() + ", " + summary;
    return summary;
  });
  if (timeFields.includes(field)) return fill.times ? attendanceText(values, fill.times) : "";
  const rows = field === "roster" || field === "profiles" || field === "names";
  return values.every(Boolean) ? values.join(rows ? ";\n" : ", ") : "";
}
export function missingFields(fill: DocumentFill): string[] {
  const missing = new Set<string>();
  if (fill.times) {
    const error = hoursError(fill.times, fill.people?.length ?? 0);
    if (error) missing.add(error);
  }
  for (const { field, index } of occurrences(fill.pattern)) {
    if (field === "localities" && fill.localityCount !== undefined) {
      const rows = localityRows(fill.localities, fill.localityCount);
      const empty = rows.flatMap((row, i) => row.trim() ? [] : [i + 1]);
      if (empty.length === rows.length) missing.add("Населені пункти");
      else if (empty.length) missing.add("НП " + empty.join(", "));
      continue;
    }
    if (!displayValue(fill, field, index)) missing.add(index === undefined ? documentFieldCaption(fill.pattern, field) : "Особа " + (index + 1));
  }
  if (fill.people?.some((row) => !row.name.trim())) missing.add("ПІБ");
  if (fill.additional?.some((row) => !row.name.trim() || (row.attachedFrom !== undefined && !row.attachedFrom.trim()))) {
    missing.add("Реквізити інших осіб");
  }
  if (fill.people?.length) {
    personRecords(fill.pattern)?.records.forEach((row, i) => {
      if (!row.body.trim()) missing.add("Текст під ПІБ " + (i + 1));
    });
  }
  if (fill.people?.length) {
    fill.people.forEach(({ attachedFrom }, i) => {
      if (attachedFrom !== undefined && !attachedFrom.trim()) missing.add("Рідний підрозділ особи " + (i + 1));
    });
    const { indexed, minimum } = personRequirements(fill.pattern);
    if (indexed && fill.people.length > minimum) missing.add("Залиште осіб за кількістю полів (" + minimum + ")");
  }
  return [...missing];
}

/** One pass over the source. Labels are plain strings, never evaluated recursively. */
function render(fill: DocumentFill, max: number) {
  const { pattern } = fill;
  const ranges: Occurrence[] = [];
  let cursor = 0, text = "";
  const values = new Map<string, string>();
  for (const item of occurrences(pattern)) {
    const key = item.field + "/" + (item.index ?? "");
    if (!values.has(key)) values.set(key, displayValue(fill, item.field, item.index));
    text += pattern.slice(cursor, item.start);
    const start = text.length;
    text += values.get(key) || item.token;
    if (text.length > max) throw new Error("Після підстановки текст перевищує " + max + " символів.");
    ranges.push({ ...item, start, end: text.length });
    cursor = item.end;
  }
  text += pattern.slice(cursor);
  if (text.length > max) throw new Error("Текст перевищує " + max + " символів.");
  return { text, ranges };
}

/** Keep only the columns actually used in this fragment. */
export function fillDocumentText(input: DocumentFill, max: number): FieldText {
  return fillFields({ ...input, pattern: independentPersonPattern(input.pattern) }, max);
}

function fillFields(input: DocumentFill, max: number): FieldText {
  if (input.people?.length) {
    const current = personRecords(input.pattern);
    if (current && current.records.length !== input.people.length) {
      input = { ...input, pattern: resizePersonRecords(input.pattern, [], input.people) };
    }
  }
  if (input.pattern.length > max) throw new Error("Шаблон перевищує " + max + " символів.");
  const keys = presentFields(input.pattern);
  if (!keys.length) return { text: input.pattern };
  const fill: DocumentFill = { pattern: input.pattern };
  if (keys.includes("localities") && input.localityCount !== undefined) {
    if (!Number.isSafeInteger(input.localityCount) || input.localityCount < 1 || input.localityCount > max) {
      throw new Error("Вкажіть додатну цілу кількість населених пунктів у межах розміру тексту.");
    }
    fill.localityCount = input.localityCount;
  }
  if (keys.some((key) => timeFields.includes(key))) {
    const { date, start, end, repeats } = input.times ?? defaultHours();
    fill.times = { date, start, end, repeats };
  }
  for (const key of ["crew", "position"] as const) if (keys.includes(key) && input[key]) fill[key] = { id: input[key].id, name: input[key].name };
  for (const key of textKeys) if (keys.includes(key) && input[key]) fill[key] = input[key];
  const snapshot = ({ id, name, rank, job, attachedFrom }: DirectoryPerson) => ({
    id, name, rank, job, ...(attachedFrom === undefined ? {} : { attachedFrom }),
  });
  if (keys.some((key) => personFields.includes(key)) && input.people?.length) fill.people = input.people.map(snapshot);
  if (keys.includes("additional") && input.additional?.length) fill.additional = input.additional.map(snapshot);
  return { text: render(fill, max).text, fill };
}

/** Preserve all untouched substitutions. An edit inside one occurrence makes only that occurrence literal. */
export function patchDocumentText(previous: FieldText, start: number, end: number, replacement: string, max: number): FieldText {
  const { text, fill } = previous;
  const ranges = fill ? render(fill, max).ranges : [];
  function sourceSlice(a: number, b: number) {
    let cursor = a, result = "";
    for (const range of ranges) {
      if (range.start < a || range.end > b) continue;
      // A neighbouring edit must not expose a bare alias with word boundaries.
      const token = !range.token.startsWith("{{") && text.slice(range.start, range.end) !== range.token
        ? fieldMarker(range.field) : range.token;
      result += text.slice(cursor, range.start) + token;
      cursor = range.end;
    }
    return result + text.slice(cursor, b);
  }
  const prefix = sourceSlice(0, start);
  const pattern = prefix + replacement + sourceSlice(end, text.length);
  if (replacement.includes("{{")) {
    const inserted = fill?.people?.length ? { start: prefix.length, end: prefix.length + replacement.length } : { start: 0, end: pattern.length };
    return fillFields({ ...fill, pattern: independentPersonPattern(pattern, inserted) }, max);
  }
  return fillDocumentText({ ...fill, pattern }, max);
}

export function editDocumentText(previous: FieldText, value: string, max: number): FieldText {
  if (!previous.fill) return fillDocumentText({ pattern: value }, max);
  // Native textareas normalize CRLF even when an edit is on a different line.
  if (previous.fill.pattern.includes("\r") && !value.includes("\r")) {
    const normalized = fillDocumentText({ ...previous.fill, pattern: previous.fill.pattern.replace(/\r\n?/gu, "\n") }, max);
    return editDocumentText(normalized, value, max);
  }
  const old = previous.text;
  let start = 0, suffix = 0;
  while (start < old.length && old[start] === value[start]) start++;
  while (suffix < Math.min(value.length, old.length) - start && old[old.length - suffix - 1] === value[value.length - suffix - 1]) suffix++;
  return patchDocumentText(previous, start, old.length - suffix, value.slice(start, value.length - suffix), max);
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const singleLine = (v: unknown, limit: number) => typeof v === "string" && v.length <= limit && !/[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(v);
function validName(v: unknown, personal = false): boolean {
  return record(v) && Object.keys(v).every((key) => ["id", "name", ...(personal ? ["rank", "job", "attachedFrom"] : [])].includes(key))
    && singleLine(v.id, 1024) && !!String(v.id).trim() && singleLine(v.name, 1024) && !!String(v.name).trim()
    && (!personal || (singleLine(v.rank, 1024) && singleLine(v.job, 1024)
      && (v.attachedFrom === undefined || isValidAttachedFrom(v.attachedFrom))));
}
export function restoreDocumentFill(value: unknown, text: string, max: number): DocumentFill {
  const invalid = () => new Error("Пошкоджено поля шаблону. Дані не змінено.");
  if (!record(value) || Object.keys(value).some((k) => !["pattern", "crew", "position", "people", "additional", "times", "localityCount", ...textKeys].includes(k))
    || typeof value.pattern !== "string" || value.pattern.length > max || /[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(value.pattern.replace(/[\r\n\t]/gu, ""))
    || (value.localityCount !== undefined && (typeof value.localityCount !== "number" || !Number.isSafeInteger(value.localityCount)
      || value.localityCount < 1 || value.localityCount > max
      || (typeof value.localities === "string" && value.localities.split("\n").length > value.localityCount)))
    || (value.times !== undefined && !validHours(value.times))
    || (value.crew !== undefined && !validName(value.crew)) || (value.position !== undefined && !validName(value.position))
    || textKeys.some((key) => {
      const raw = value[key];
      if (raw === undefined) return false;
      if (key !== "localities") return !singleLine(raw, 250);
      return typeof raw !== "string" || raw.length > max || !singleLine(raw.replace(/[\r\n]/gu, ""), max);
    })
    || [value.people, value.additional].some((rows) => rows !== undefined &&
      (!Array.isArray(rows) || !rows.length || rows.length > 100 || !Array.from(rows).every((p) => validName(p, true))
        || new Set(rows.map((p) => p.id)).size !== rows.length))) throw invalid();
  // An earlier version could repeat the same unnumbered person at several
  // locations. Reopen the historical snapshot exactly as the author saved it.
  const restored = fillFields(value as unknown as DocumentFill, max);
  if (!restored.fill || restored.text !== text || Object.keys(restored.fill).length !== Object.keys(value).length) throw invalid();
  return restored.fill;
}
