import { BR_REFERENCE_FIELDS, buildCatalogParts, type BrTextOption, type ManualTextWorkbook } from "./brTextCatalog";

/** Only the native workspace writer decides where/how this local data is encrypted. */
export interface BrLocalCatalog { version: 1; fileName: string; entries: BrTextOption[]; reportEntries?: BrTextOption[] }
export type BrPatternColumn = "text" | "pbdText" | "jbdText";
export interface BrLocalCatalogStore {
  read: () => Promise<string | null>;
  write: (payload: string) => Promise<void>;
  /** The native adapter returns null only for an absent, explicitly named default file. */
  loadDefault: () => Promise<ManualTextWorkbook | null>;
}
export const BR_LOCAL_CATALOG_MAX_BYTES = 20 * 1024 * 1024;
const MAX_ENTRIES = 5000;
const MAX_CELL_BYTES = 128 * 1024;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const ENTRY_KEYS = new Set(["id", "fileName", "sheet", "row", "label", "text", "labelAddress", "textAddress", ...BR_REFERENCE_FIELDS.map(({ key }) => key)]);
const byteLength = (value: string) => new TextEncoder().encode(value).byteLength;
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const safeText = (value: unknown, maxBytes: number): value is string => typeof value === "string" && byteLength(value) <= maxBytes && Array.from(value).every((character) => {
  const point = character.codePointAt(0)!;
  return (point >= 32 || point === 9 || point === 10 || point === 13) && !(point >= 0xd800 && point <= 0xdfff) && point !== 0xfffe && point !== 0xffff;
});
function fail(detail = ""): never { throw new Error(`Локальний довідник текстів має невідомий або пошкоджений формат.${detail ? ` ${detail}` : ""} Попередній довідник не змінено.`); }
function reference(value: unknown): { column: number; row: number } | null {
  if (typeof value !== "string") return null;
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/u.exec(value);
  if (!match) return null;
  let column = 0;
  for (const letter of match[1]) column = column * 26 + letter.charCodeAt(0) - 64;
  const row = Number(match[2]);
  return column <= 16_384 && row <= 1_048_576 ? { column, row } : null;
}

/** Strict read: never discard invalid records or fall back over a saved bad catalog. */
export function restoreBrLocalCatalog(value: unknown): BrLocalCatalog {
  if (!object(value) || value.version !== 1 || !safeText(value.fileName, 512) || !value.fileName.trim()
    || Object.keys(value).some((key) => !["version", "fileName", "entries", "reportEntries"].includes(key))
    || !Array.isArray(value.entries) || (Object.hasOwn(value, "reportEntries") && !Array.isArray(value.reportEntries))) return fail();
  const reports = Array.isArray(value.reportEntries) ? value.reportEntries : [];
  const count = value.entries.length + reports.length;
  if (!count || count > MAX_ENTRIES) return fail();
  const fileName = value.fileName;
  const rows = new Set<string>(); const columns = new Map<string, string>();
  let totalText = 0;
  function restoreEntry(raw: unknown, reportOnly: boolean): BrTextOption {
    if (!object(raw) || Object.keys(raw).some((key) => !ENTRY_KEYS.has(key))
      || !safeText(raw.id, 4096) || raw.fileName !== fileName
      || !safeText(raw.sheet, 512) || !raw.sheet.trim() || !Number.isInteger(raw.row) || Number(raw.row) < 2
      || !safeText(raw.label, MAX_CELL_BYTES) || !raw.label.trim() || !safeText(raw.text, MAX_CELL_BYTES) || (reportOnly ? raw.text !== "" : !raw.text.trim())) return fail("Некоректний запис довідника.");
    const identity = [fileName, raw.sheet, raw.labelAddress, raw.textAddress];
    if (reportOnly) identity.push("report");
    const label = reference(raw.labelAddress); const text = reference(raw.textAddress);
    if (!label || !text || label.row !== raw.row || text.row !== raw.row || label.column === text.column
      || raw.id !== JSON.stringify(identity)) return fail("Адреси назви й тексту не відповідають одному рядку.");
    const pair = `${label.column}:${text.column}`;
    if (columns.has(raw.sheet) && columns.get(raw.sheet) !== pair) return fail("На аркуші вказано різні пари колонок.");
    const sourceRow = JSON.stringify([raw.sheet, raw.row]);
    if (rows.has(sourceRow)) return fail("Рядок довідника повторюється.");
    columns.set(raw.sheet, pair); rows.add(sourceRow);
    totalText += byteLength(raw.label) + byteLength(raw.text);
    const entry: BrTextOption = { id: raw.id, fileName, sheet: raw.sheet, row: raw.row as number,
      label: raw.label, text: raw.text, labelAddress: raw.labelAddress as string, textAddress: raw.textAddress as string };
    for (const { key } of BR_REFERENCE_FIELDS) {
      if (!Object.hasOwn(raw, key)) continue;
      const content = raw[key];
      if (!safeText(content, MAX_CELL_BYTES) || !content.trim()) return fail("Некоректний додатковий текст довідника.");
      totalText += byteLength(content);
      entry[key] = content;
    }
    if (reportOnly && !entry.pbdText && !entry.jbdText) return fail("Рядок не містить текстів ПБД або ЖБД.");
    if (totalText > MAX_TEXT_BYTES) return fail("Обсяг тексту перевищує 4 МБ.");
    return entry;
  }
  const entries = Array.from(value.entries, (entry) => restoreEntry(entry, false));
  const reportEntries = Array.from(reports, (entry) => restoreEntry(entry, true));
  const result: BrLocalCatalog = { version: 1, fileName, entries };
  if (reportEntries.length) result.reportEntries = reportEntries;
  if (byteLength(JSON.stringify(result)) > BR_LOCAL_CATALOG_MAX_BYTES) return fail("Обсяг довідника перевищує 20 МБ.");
  return result;
}

export function serializeBrLocalCatalog(catalog: BrLocalCatalog): string { return JSON.stringify(restoreBrLocalCatalog(catalog)); }
export function catalogFromWorkbook(workbook: ManualTextWorkbook): BrLocalCatalog {
  const { entries, reportEntries } = buildCatalogParts(workbook);
  if (!entries.length && !reportEntries.length) throw new Error("У файлі не знайдено однозначних пар «коротка назва — текст БР» або рядків звітів. Попередній довідник не змінено.");
  return restoreBrLocalCatalog({ version: 1, fileName: workbook.fileName, entries, reportEntries });
}

/** Callers replace their visible state only after this confirmed native write. */
export async function replaceBrLocalCatalog(workbook: ManualTextWorkbook, write: BrLocalCatalogStore["write"]): Promise<BrLocalCatalog> {
  const catalog = catalogFromWorkbook(workbook);
  const payload = serializeBrLocalCatalog(catalog);
  await write(payload);
  return catalog;
}

/** A valid saved catalog always wins. Missing default data is not a save action. */
export async function loadBrLocalCatalog(store: BrLocalCatalogStore): Promise<BrLocalCatalog | null> {
  const payload = await store.read();
  if (payload !== null) {
    if (typeof payload !== "string" || byteLength(payload) > BR_LOCAL_CATALOG_MAX_BYTES) return fail("Файл довідника завеликий.");
    let value: unknown;
    try { value = JSON.parse(payload); } catch { return fail("Не вдалося прочитати JSON."); }
    return restoreBrLocalCatalog(value);
  }
  const workbook = await store.loadDefault();
  return workbook === null ? null : replaceBrLocalCatalog(workbook, store.write);
}

/** Change one existing local cell. A missing catalog must not trigger an Excel import. */
export async function saveBrLocalPattern(
  catalog: BrLocalCatalog, id: string, column: BrPatternColumn, original: string, pattern: string,
  store: Pick<BrLocalCatalogStore, "read" | "write">,
): Promise<BrLocalCatalog> {
  if (column !== "text" && column !== "pbdText" && column !== "jbdText") throw new Error("Невідома колонка довідника.");
  const stale = () => new Error("Рядок довідника змінився або відсутній. Відкрийте його повторно.");
  const findRow = (value: BrLocalCatalog) => value.entries.find((entry) => entry.id === id)
    ?? (column === "text" ? undefined : value.reportEntries?.find((entry) => entry.id === id));
  const source = findRow(catalog);
  if (!source || typeof original !== "string" || source[column] !== original) throw stale();
  if (!safeText(pattern, MAX_CELL_BYTES) || !pattern.trim()) {
    throw new Error("Вкажіть непорожній текст до 128 КБ без недопустимих символів.");
  }
  // Use the latest saved rows to avoid overwriting unrelated edits from another window.
  const expected = { ...source };
  const fields = Object.keys(expected) as (keyof BrTextOption)[];
  const saved = await loadBrLocalCatalog({ ...store, loadDefault: async () => null });
  const entry = saved && findRow(saved);
  if (!saved || !entry || Object.keys(entry).length !== fields.length || fields.some((key) => entry[key] !== expected[key])) throw stale();
  if (original !== pattern) {
    entry[column] = pattern;
    await store.write(serializeBrLocalCatalog(saved));
  }
  return saved;
}
