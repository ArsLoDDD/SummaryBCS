/** Already-authored literal text cells returned by the read-only XLSX reader. */
export interface ManualTextCell { sheet: string; address: string; text: string }
export interface ManualTextWorkbook { fileName: string; cells: readonly ManualTextCell[] }
export interface BrTextOption {
  id: string; fileName: string; sheet: string; row: number;
  label: string; text: string; labelAddress: string; textAddress: string;
  /** Optional, verbatim references from the same row. */
  pbdText?: string;
  jbdText?: string;
  note?: string;
}

const normalizeHeader = (value: string): string => value.replace(/[\s\u0085]+/gu, " ").trim().toLocaleLowerCase("uk-UA");
const LABEL_HEADERS = new Set(["На що пишемо", "Коротка назва", "Назва задачі"].map(normalizeHeader));
const TEXT_HEADERS = new Set(["Як записано в БР командира роти", "Як заисано в БР командира роти", "Текст", "Текст БР"].map(normalizeHeader));
export const BR_REFERENCE_FIELDS = [
  { key: "pbdText", headers: new Set(["Як записано в підсумковому", "Текст ПБД"].map(normalizeHeader)) },
  { key: "jbdText", headers: new Set(["Як записано ЖБД", "Як записано в ЖБД", "Текст ЖБД"].map(normalizeHeader)) },
  { key: "note", headers: new Set(["Примітки", "Примітка"].map(normalizeHeader)) },
] as const;
interface IndexedCell { source: ManualTextCell; address: string; column: number; row: number }

function indexCell(source: ManualTextCell): IndexedCell | null {
  if (!source || typeof source.sheet !== "string" || !source.sheet.trim() || typeof source.address !== "string" || typeof source.text !== "string") return null;
  const match = /^([A-Za-z]{1,3})([1-9]\d{0,6})$/u.exec(source.address);
  if (!match) return null;
  const letters = match[1].toUpperCase();
  let column = 0;
  for (const letter of letters) column = column * 26 + letter.charCodeAt(0) - 64;
  const row = Number(match[2]);
  if (column > 16_384 || row > 1_048_576) return null;
  return { source, address: `${letters}${row}`, column, row };
}

interface CatalogParts { entries: BrTextOption[]; reportEntries: BrTextOption[] }
interface Header { row: number; label: IndexedCell; text: IndexedCell }
const addressAt = (cell: IndexedCell, row: number) => cell.address.replace(/\d+$/u, String(row));

/** Pair only explicitly identified columns on one header row. There is no
 * content inference, cross-row carry-forward, substitution or generated text.
 * A sheet with multiple/ambiguous header pairs is deliberately not guessed.
 */
export function buildCatalogParts(workbook: ManualTextWorkbook): CatalogParts {
  const result: CatalogParts = { entries: [], reportEntries: [] };
  if (!workbook || typeof workbook.fileName !== "string" || !Array.isArray(workbook.cells)) return result;
  const sheets = new Map<string, Map<number, IndexedCell[]>>();
  for (const source of workbook.cells) {
    const cell = indexCell(source);
    if (!cell) continue;
    const rows = sheets.get(source.sheet) ?? new Map<number, IndexedCell[]>();
    const cells = rows.get(cell.row) ?? [];
    cells.push(cell); rows.set(cell.row, cells); sheets.set(source.sheet, rows);
  }
  for (const [sheet, rows] of sheets) {
    const pairs: Header[] = [];
    const dated: Header[] = [];
    let ambiguous = false;
    for (const [row, cells] of rows) {
      const labels = cells.filter((cell) => LABEL_HEADERS.has(normalizeHeader(cell.source.text)));
      const texts = cells.filter((cell) => TEXT_HEADERS.has(normalizeHeader(cell.source.text)));
      if (!texts.length) continue;
      const names = labels.length ? labels : cells.filter((cell) => normalizeHeader(cell.source.text) === "дата");
      if (!names.length) continue;
      if (names.length !== 1 || texts.length !== 1
        || cells.filter((cell) => cell.address === names[0].address).length !== 1
        || cells.filter((cell) => cell.address === texts[0].address).length !== 1) {
        if (labels.length) { ambiguous = true; break; }
        continue;
      }
      (labels.length ? pairs : dated).push({ row, label: names[0], text: texts[0] });
    }
    if (ambiguous || pairs.length > 1 || (!pairs.length && dated.length !== 1)) continue;
    const example = !pairs.length;
    const header = pairs[0] ?? dated[0];
    const headerCells = rows.get(header.row)!;
    // A repeated optional heading or address cannot identify a reference.
    // Keep the primary label/text pair usable, omit only the ambiguous field.
    const referenceColumns = BR_REFERENCE_FIELDS.flatMap(({ key, headers }) => {
      const matches = headerCells.filter((cell) => headers.has(normalizeHeader(cell.source.text)));
      if (matches.length !== 1 || headerCells.filter((cell) => cell.column === matches[0].column).length !== 1) return [];
      return [{ key, column: matches[0].column }];
    });
    for (const [row, cells] of [...rows].sort(([left], [right]) => left - right)) {
      if (row <= header.row) continue;
      const labels = cells.filter((cell) => cell.column === header.label.column);
      const texts = cells.filter((cell) => cell.column === header.text.column);
      if (labels.length > 1 || texts.length > 1) continue;
      const label = labels[0]?.source.text ?? "";
      const text = texts[0]?.source.text ?? "";
      const paired = !example && !!label.trim() && !!text.trim();
      if (!paired && !referenceColumns.length) continue;
      // Use the header columns for the stable row identity, even if one cell is empty.
      const labelAddress = addressAt(header.label, row);
      const textAddress = addressAt(header.text, row);
      const identity = [workbook.fileName, sheet, labelAddress, textAddress];
      if (!paired) identity.push("report");
      const fallback = (example ? "Приклад · " : "") + sheet + " · рядок " + row;
      const option: BrTextOption = {
        id: JSON.stringify(identity), fileName: workbook.fileName, sheet, row, labelAddress, textAddress,
        label: example || !label.trim() ? fallback : label, text: paired ? text : "",
      };
      for (const { key, column } of referenceColumns) {
        const matches = cells.filter((cell) => cell.column === column);
        if (matches.length === 1 && matches[0].source.text.trim()) option[key] = matches[0].source.text;
      }
      if (paired) result.entries.push(option);
      else if (option.pbdText || option.jbdText) result.reportEntries.push(option);
    }
  }
  return result;
}

/** Only named, complete primary pairs can appear in this picker. */
export function buildBrTextCatalog(workbook: ManualTextWorkbook): BrTextOption[] {
  return buildCatalogParts(workbook).entries;
}

/** Missing primary cells and dated examples belong only to the report pickers. */
export function buildReportExtras(workbook: ManualTextWorkbook): BrTextOption[] {
  return buildCatalogParts(workbook).reportEntries;
}
