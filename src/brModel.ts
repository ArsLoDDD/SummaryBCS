import { restoreJournalSheets, type JournalSheet } from "./journalSheet";
import { restoreJournal, type JournalEntry } from "./documentJournalModel";
import { suggestedBrTitle } from "./brNaming";
import { BR_ACKNOWLEDGEMENTS_MARKER, BR_FORM_MARKERS, BR_FORM_SECTION_MARKERS, BR_SECTION_THREE_LEAD_KEY, composeBrSectionThree, formatBrAcknowledgements, isBrFormTemplate, restoreBrAcknowledgements, type BrAcknowledgement } from "./brFormModel";
import { formatBrSectionThree, restoreBrSectionThree, type BrSectionThreeBlock } from "./brSectionThree";

/** Manual, user-authored document data. No report or task is derived from other modules. */
export interface ManualDocumentParagraph { id: string; text: string }
export interface ImportedManualDocument { fileName: string; bytes: number[]; paragraphs: ManualDocumentParagraph[] }
export interface BrTemplate { fileName: string; contentBase64: string; paragraphs: ManualDocumentParagraph[] }
export interface BrLiteralInsertion { id: string; paragraphId: string; text: string }
export interface BrDocument {
  id: string; title: string; createdAt: string; updatedAt: string; template: BrTemplate;
  autoTitle?: boolean; shortDescription?: string;
  fieldValues: Record<string, string>; paragraphEdits: Record<string, string>;
  /** Literal user-selected text, appended only after all template substitution. */
  literalInsertions?: BrLiteralInsertion[];
  acknowledgements?: BrAcknowledgement[];
  sectionThreeBlocks?: BrSectionThreeBlock[];
}
export interface BrWorkspaceState { version: 1; selectedId: string | null; documents: BrDocument[]; journal?: JournalEntry[]; journalSheets?: Record<string, JournalSheet>; journalFolder?: string; initialized?: boolean }
export interface ManualParagraphEdit { id: string; text: string }
export const BR_MAX_DRAFT_BYTES = 20 * 1024 * 1024;
export const BR_MAX_TEMPLATE_BYTES = 4 * 1024 * 1024;
export const BR_MAX_TEXT_BYTES = 32_768;
const MAX_EDIT_BYTES = 1024 * 1024;
const MAX_LITERAL_INSERTIONS = 500;
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const unsafeKey = (key: string) => ["__proto__", "constructor", "prototype"].includes(key);
const byteLength = (value: string) => new TextEncoder().encode(value).byteLength;
const truncateUtf8 = (value: string, limit: number): string => {
  let result = ""; let size = 0;
  for (const character of value) {
    size += byteLength(character);
    if (size > limit) break;
    result += character;
  }
  return result;
};
const validCharacter = (character: string): boolean => {
  const point = character.codePointAt(0)!;
  return (point >= 32 || point === 9 || point === 10 || point === 13) && !(point >= 0xd800 && point <= 0xdfff) && point !== 0xfffe && point !== 0xffff;
};
const safeText = (value: unknown, limit = BR_MAX_TEXT_BYTES): value is string => typeof value === "string" && byteLength(value) <= limit && Array.from(value).every(validCharacter);
const timestamp = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
function fail(detail = ""): never { throw new Error(`Чернетка БР має невідомий або пошкоджений формат.${detail ? ` ${detail}` : ""} Попередні дані не змінено.`); }

export function createBrWorkspace(): BrWorkspaceState { return { version: 1, selectedId: null, documents: [] }; }
export function encodeManualDocumentBytes(bytes: readonly number[]): string {
  if (bytes.length < 4 || bytes.length > BR_MAX_TEMPLATE_BYTES || bytes.some((value) => !Number.isInteger(value) || value < 0 || value > 255)
    || bytes[0] !== 80 || bytes[1] !== 75 || bytes[2] !== 3 || bytes[3] !== 4) fail("Некоректний файл Word.");
  const chunks: string[] = [];
  for (let index = 0; index < bytes.length; index += 32_768) chunks.push(String.fromCharCode(...bytes.slice(index, index + 32_768)));
  return btoa(chunks.join(""));
}
function validateTemplateBase64(value: string): void {
  // Repeating a four-character group can exhaust the regexp stack on valid 4 MiB templates.
  if (typeof value !== "string" || value.length < 8 || value.length > Math.ceil(BR_MAX_TEMPLATE_BYTES / 3) * 4
    || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) return fail("Некоректний файл шаблону.");
  // Only the last quartet can have non-canonical padding bits. Inspect it and
  // the ZIP signature without decoding entire documents during draft restore.
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const tail = value.slice(-4);
  if (value.length / 4 * 3 - padding > BR_MAX_TEMPLATE_BYTES || !atob(value.slice(0, 8)).startsWith("PK\x03\x04")
    || (padding && btoa(atob(tail)) !== tail)) return fail("Некоректний файл Word.");
}
export function decodeManualDocumentBytes(template: BrTemplate): number[] {
  const value = template.contentBase64;
  validateTemplateBase64(value);
  let binary: string;
  try { binary = atob(value); } catch { return fail("Не вдалося прочитати шаблон."); }
  const bytes = new Array<number>(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function restoreParagraphs(value: unknown): ManualDocumentParagraph[] {
  if (!Array.isArray(value) || value.length > 5000 || value.length === 0) return fail("У шаблоні немає доступних абзаців.");
  const seen = new Set<string>();
  return value.map((raw) => {
    if (!object(raw) || typeof raw.id !== "string" || !/^p:(?:0|[1-9]\d{0,4})$/u.test(raw.id) || seen.has(raw.id) || !safeText(raw.text)) return fail("Некоректний абзац шаблону.");
    seen.add(raw.id); return { id: raw.id, text: raw.text };
  });
}
function restoreValues(value: unknown, paragraphs?: ReadonlySet<string>): Record<string, string> {
  if (value === undefined) return {};
  if (!object(value) || Object.keys(value).length > 5000) return fail();
  const entries = Object.entries(value);
  if (entries.some(([, text]) => typeof text === "string" && byteLength(text) > BR_MAX_TEXT_BYTES)) return fail("Значення поля перевищує 32 КБ.");
  if (entries.some(([key, text]) => unsafeKey(key) || !safeText(key, 512) || !key || !safeText(text) || paragraphs && !paragraphs.has(key))) return fail("Некоректні зміни документа.");
  return Object.fromEntries(entries) as Record<string, string>;
}
function restoreLiteralInsertions(value: unknown, paragraphs: ReadonlySet<string>): BrLiteralInsertion[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_LITERAL_INSERTIONS) return fail("У документі можна додати не більше 500 текстових фрагментів.");
  const seen = new Set<string>();
  return value.map((raw) => {
    if (!object(raw) || !safeText(raw.id, 128) || !raw.id.trim() || unsafeKey(raw.id) || seen.has(raw.id)
      || typeof raw.paragraphId !== "string" || !paragraphs.has(raw.paragraphId) || !safeText(raw.text)) return fail("Некоректний текстовий фрагмент або абзац призначення.");
    seen.add(raw.id); return { id: raw.id, paragraphId: raw.paragraphId, text: raw.text };
  });
}
/** Creates no association: the caller explicitly chooses the target paragraph. */
export function createBrLiteralInsertion(paragraphId: string, text: string): BrLiteralInsertion {
  if (!/^p:(?:0|[1-9]\d{0,4})$/u.test(paragraphId) || !safeText(text)) return fail("Текстовий фрагмент перевищує 32 КБ, містить недопустимі символи або має некоректний абзац.");
  return { id: globalThis.crypto.randomUUID(), paragraphId, text };
}
export function createBrDocument(imported: ImportedManualDocument, now = new Date()): BrDocument {
  if (!safeText(imported.fileName, 512) || !imported.fileName.trim() || !/\.docx$/iu.test(imported.fileName)) return fail("Оберіть файл .docx.");
  const date = now.toISOString();
  return { id: globalThis.crypto.randomUUID(), title: imported.fileName.replace(/\.docx$/iu, ""), createdAt: date, updatedAt: date,
    template: { fileName: imported.fileName, contentBase64: encodeManualDocumentBytes(imported.bytes), paragraphs: restoreParagraphs(imported.paragraphs) }, fieldValues: {}, paragraphEdits: {} };
}
export function refreshBrTitle(document: BrDocument): BrDocument {
  return document.autoTitle ? { ...document, title: suggestedBrTitle(document) } : document;
}

function restoreTitleOptions(raw: {autoTitle?: unknown; shortDescription?: unknown}) {
  if (raw.autoTitle !== undefined && typeof raw.autoTitle !== "boolean") return fail("Невідомий режим назви.");
  if (raw.shortDescription !== undefined && (!safeText(raw.shortDescription, 400) || raw.shortDescription.length > 100)) return fail("Перевірте короткий опис.");
  return {
    ...(raw.autoTitle === undefined ? {} : { autoTitle: raw.autoTitle }),
    ...(raw.shortDescription === undefined ? {} : { shortDescription: raw.shortDescription }),
  };
}

export function duplicateBrDocument(document: BrDocument, now = new Date()): BrDocument {
  const date = now.toISOString();
  const suffix = " — новий";
  const copy = { ...document, id: globalThis.crypto.randomUUID(), title: truncateUtf8(document.title, 512 - byteLength(suffix)) + suffix, createdAt: date, updatedAt: date, fieldValues: {}, paragraphEdits: {}, ...(document.literalInsertions === undefined ? {} : { literalInsertions: [] }), ...(document.acknowledgements === undefined ? {} : { acknowledgements: [] }), ...(document.sectionThreeBlocks === undefined ? {} : { sectionThreeBlocks: [] }) };
  delete copy.shortDescription;
  return refreshBrTitle(copy);
}
export function brSectionThreeTarget(paragraphs: readonly ManualDocumentParagraph[]): string | undefined {
  return isBrFormTemplate(paragraphs) ? paragraphs.find(({ text }) => text.trim() === BR_FORM_SECTION_MARKERS[2])?.id : undefined;
}
/** Only markers actually present in the supplied template/edit text are offered. */
export function brDocumentMarkers(document: BrDocument): string[] {
  const markers = new Set<string>();
  for (const paragraph of document.template.paragraphs) {
    const text = document.paragraphEdits[paragraph.id] ?? paragraph.text;
    for (const match of text.matchAll(/\{\{[^{}\r\n]{1,128}\}\}|(?<![\p{L}\p{N}_])(?:ПОВНА НАЗВА ПІДРОЗДІЛУ|[\p{Lu}\d]+(?:_[\p{Lu}\d]+)+|НАЗВА[\p{Lu}\d_]+|АКТУАЛЬНИЙРІК)(?![\p{L}\p{N}_])|(?<=\()[\p{Lu}\d_]+(?: [\p{Lu}\d_]+){1,8}(?=\))/gu)) markers.add(match[0]);
  }
  return [...markers];
}
export function brMarkerLabel(marker: string): string {
  const value = marker.replace(/^\{\{\s*|\s*\}\}$/gu, "").replaceAll("_", " ").trim().toLocaleLowerCase("uk");
  return value ? value[0].toLocaleUpperCase("uk") + value.slice(1) : marker;
}
export function buildBrParagraphEdits(document: BrDocument): ManualParagraphEdit[] {
  const form = isBrFormTemplate(document.template.paragraphs);
  const acknowledgements = restoreBrAcknowledgements(document.acknowledgements);
  const acknowledgementText = form ? formatBrAcknowledgements(acknowledgements ?? []) : "";
  const numberedText = formatBrSectionThree(restoreBrSectionThree(document.sectionThreeBlocks) ?? []);
  const lead = form ? document.fieldValues[BR_SECTION_THREE_LEAD_KEY] ?? "" : "";
  const hasSectionThreeContent = numberedText || lead.trim();
  const sectionThreeId = hasSectionThreeContent ? brSectionThreeTarget(document.template.paragraphs) : undefined;
  if (hasSectionThreeContent && !sectionThreeId) return fail("У шаблоні немає окремого абзацу розділу 3.");
  const insertions = restoreLiteralInsertions(document.literalInsertions, new Set(document.template.paragraphs.map((paragraph) => paragraph.id))) ?? [];
  const literalByParagraph = new Map<string, string[]>();
  for (const insertion of insertions) {
    if (!insertion.text.length) continue;
    const current = literalByParagraph.get(insertion.paragraphId) ?? [];
    current.push(insertion.text); literalByParagraph.set(insertion.paragraphId, current);
  }
  const markers = brDocumentMarkers(document).sort((left, right) => right.length - left.length);
  const pattern = markers.length ? new RegExp(markers.map((marker) => marker.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|"), "gu") : null;
  let total = 0;
  return document.template.paragraphs.flatMap((paragraph) => {
    let text = document.paragraphEdits[paragraph.id] ?? paragraph.text;
    if (form) text = text.replace(/^(\{\{Звання підписанта\}\})[ \t]+(\{\{Підписант\}\})[ \t]*$/u, "$1\t$2");
    // One replacement pass: a user's value containing another marker remains literal.
    if (pattern) text = text.replace(pattern, (marker: string, offset: number, input: string) => {
      if (form && marker === BR_ACKNOWLEDGEMENTS_MARKER) return acknowledgementText;
      const value = Object.hasOwn(document.fieldValues, marker) ? document.fieldValues[marker] : "";
      if (form && marker === "{{Номер БР}}" && /№\s*$/u.test(input.slice(0, offset))) return value.replace(/^\s*№+\s*/u, "");
      if (form && (marker === "{{Чия БР}}" || marker === "{{Повна назва підрозділу}}")) return value.toLocaleUpperCase("uk");
      return form && BR_FORM_MARKERS.has(marker) ? value : value || marker;
    });
    // Fragments are data, not templates. Never interpret their braces, marker
    // names, XML-like text or dollar signs as additional substitutions.
    const fragments = literalByParagraph.get(paragraph.id);
    if (fragments?.length) text = [...(text.length ? [text] : []), ...fragments].join("\n");
    if (sectionThreeId === paragraph.id) text = composeBrSectionThree(text, lead, numberedText);
    if (text === paragraph.text) return [];
    if (!safeText(text)) return fail("Абзац перевищує 32 КБ або містить недопустимі символи.");
    total += byteLength(text);
    if (total > MAX_EDIT_BYTES) return fail("Обсяг зміненого тексту перевищує 1 МБ.");
    return [{ id: paragraph.id, text }];
  });
}
export function brFileName(document: BrDocument): string {
  const title = Array.from(refreshBrTitle(document).title.replace(/\.docx$/iu, "")).map((character) => character.codePointAt(0)! < 32 ? " " : character).join("").replace(/[<>:"/\\|?*]/gu, " ").replace(/\s+/gu, " ").replace(/^[. ]+|[. ]+$/gu, "").trim();
  const suffix = document.autoTitle !== undefined ? ".docx" : "_заповнений.docx";
  const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(title);
  return `${truncateUtf8(reserved ? "_" + title : title || "БР", 250 - byteLength(suffix))}${suffix}`;
}
/** Strict loader: no invalid paragraph or duplicate record is silently discarded. */
function journalFolder(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || !safeText(value, 4096) || /[\r\n\t]/u.test(value)) {
    return fail("Некоректний шлях до папки ЖБД.");
  }
  return value;
}

export function restoreBrWorkspace(value: unknown): BrWorkspaceState {
  if (!object(value) || value.version !== 1 || !Array.isArray(value.documents) || value.documents.length > 100
    || value.initialized !== undefined && typeof value.initialized !== "boolean") return fail();
  const seen = new Set<string>();
  const validatedTemplates = new Set<string>();
  const documents = value.documents.map((raw): BrDocument => {
    if (!object(raw) || !safeText(raw.id, 128) || !raw.id.trim() || unsafeKey(raw.id) || seen.has(raw.id) || !safeText(raw.title, 512)
      || !timestamp(raw.createdAt) || !timestamp(raw.updatedAt) || raw.updatedAt < raw.createdAt || !object(raw.template)
      || !safeText(raw.template.fileName, 512) || !raw.template.fileName.trim() || !/\.docx$/iu.test(raw.template.fileName) || typeof raw.template.contentBase64 !== "string") return fail();
    seen.add(raw.id);
    const paragraphs = restoreParagraphs(raw.template.paragraphs);
    const template: BrTemplate = { fileName: raw.template.fileName, contentBase64: raw.template.contentBase64, paragraphs };
    if (!validatedTemplates.has(template.contentBase64)) {
      validateTemplateBase64(template.contentBase64);
      validatedTemplates.add(template.contentBase64);
    }
    const document = { ...restoreTitleOptions(raw), id: raw.id, title: raw.title, createdAt: raw.createdAt, updatedAt: raw.updatedAt, template,
      fieldValues: restoreValues(raw.fieldValues), paragraphEdits: restoreValues(raw.paragraphEdits, new Set(paragraphs.map((paragraph) => paragraph.id))),
      ...(raw.literalInsertions === undefined ? {} : { literalInsertions: restoreLiteralInsertions(raw.literalInsertions, new Set(paragraphs.map((paragraph) => paragraph.id))) }),
      ...(raw.acknowledgements === undefined ? {} : { acknowledgements: restoreBrAcknowledgements(raw.acknowledgements) }),
      ...(raw.sectionThreeBlocks === undefined ? {} : { sectionThreeBlocks: restoreBrSectionThree(raw.sectionThreeBlocks) }) };
    buildBrParagraphEdits(document); return refreshBrTitle(document);
  });
  const selectedId = value.selectedId === undefined ? documents[0]?.id ?? null : value.selectedId;
  if (selectedId !== null && (typeof selectedId !== "string" || !seen.has(selectedId)) || documents.length && selectedId === null) return fail("Не знайдено вибраний документ.");
  const result: BrWorkspaceState = { version: 1, selectedId: selectedId as string | null, documents, ...(value.journalSheets === undefined ? {} : { journalSheets: restoreJournalSheets(value.journalSheets) }),
    ...(value.journalFolder === undefined ? {} : { journalFolder: journalFolder(value.journalFolder) }),
    ...(value.journal === undefined ? {} : { journal: restoreJournal(value.journal) }), ...(value.initialized === undefined ? {} : { initialized: value.initialized }) };
  if (byteLength(JSON.stringify(result)) > BR_MAX_DRAFT_BYTES) return fail("Обсяг чернетки перевищує 20 МБ.");
  return result;
}
export function validateBrDraftPayload(payload: string): string {
  if (typeof payload !== "string" || byteLength(payload) > BR_MAX_DRAFT_BYTES) return fail("Обсяг чернетки перевищує 20 МБ.");
  let value: unknown;
  try { value = JSON.parse(payload); } catch { return fail("Не вдалося прочитати JSON."); }
  restoreBrWorkspace(value); return payload;
}
/** Used before committing UI edits, so a size error never erases the last valid state. */
export function serializeBrWorkspace(workspace: BrWorkspaceState): string {
  if (workspace.initialized !== undefined && typeof workspace.initialized !== "boolean") return fail();
  if (workspace.documents.length > 100) throw new Error("У БР можна зберігати не більше 100 чернеток. Експортуйте або видаліть непотрібну чернетку.");
  if (workspace.documents.length && !workspace.documents.some((document) => document.id === workspace.selectedId)) return fail("Не знайдено вибраний документ.");
  restoreJournal(workspace.journal);
  restoreJournalSheets(workspace.journalSheets);
  if (workspace.journalFolder !== undefined) journalFolder(workspace.journalFolder);
  for (const document of workspace.documents) {
    restoreTitleOptions(document);
    if (!safeText(document.title, 512)) return fail("Назва файла завелика або містить недопустимі символи.");
    restoreValues(document.fieldValues);
    restoreValues(document.paragraphEdits, new Set(document.template.paragraphs.map((paragraph) => paragraph.id)));
    buildBrParagraphEdits(document);
  }
  const payload = JSON.stringify(workspace);
  if (byteLength(payload) > BR_MAX_DRAFT_BYTES) return fail("Обсяг чернетки перевищує 20 МБ.");
  return payload;
}
