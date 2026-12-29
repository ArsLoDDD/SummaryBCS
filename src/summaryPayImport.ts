import { invoke } from "@tauri-apps/api/core";
import { readPaymentTable, validatePaymentTable } from "./paymentTable";
import { parseSharedTable } from "./summaryPayTransfer";
import type { MonthlyPayTable } from "./summaryPayTable";
import { parsePayBcs } from "./summaryPayBcs";
import { parsePayPbd } from "./summaryPayPbd";
import { paySourceKey } from "./summaryPayStorage";
import type { PayFile, SummaryPayState } from "./summaryPayTypes";

export interface PayImportItem {
  fileName: string;
  file?: PayFile;
  error?: string;
  duplicate?: boolean;
  replaces?: string;
}
export function fileLabel(file: PayFile) { return file.kind === "bcs" ? "БЧС" : "ПБД"; }
export function payFileCount(file: PayFile) {
  return file.kind === "bcs" ? `Осіб · ${file.people.length}` : `Записів · ${file.facts.length}`;
}
function signature(file: PayFile) {
  // Field insertion order can differ between a fresh import and a restored draft.
  const rows = file.kind === "bcs"
    ? file.people.map((p) => [p.fullName, p.rank, p.position, p.unit, p.section, p.location])
    : file.facts.map((f) => [f.fullName, f.date, f.status, f.reason]);
  return JSON.stringify([rows, file.warnings]);
}

export interface PayTableSource { fileName: string; table: MonthlyPayTable }
type ReadResult = PayFile | { kind: "table"; table: MonthlyPayTable };
type Workbook = { kind: "bcs"; workspace: Record<string, unknown> } | { kind: "table"; table: unknown };
interface PayBatch { items: PayImportItem[]; tables: PayTableSource[] }

export async function readPayFile(path: string, tablesOnly = false): Promise<ReadResult> {
  const fileName = path.split(/[\\/]/u).at(-1)!;
  if (fileName.startsWith("~$")) throw new Error("Тимчасовий файл Office.");
  if (/\.json$/iu.test(path)) {
    const payload = await invoke<string>("payments_read_summary", { path });
    return { kind: "table", table: parseSharedTable(payload) };
  }
  if (tablesOnly) return { kind: "table", table: await readPaymentTable(path) };
  if (/\.xlsx$/iu.test(path)) {
    const result = await invoke<Workbook>("payments_read_xlsx", { path });
    if (result?.kind === "bcs") return parsePayBcs(result.workspace, fileName);
    if (result?.kind !== "table") throw new Error("Не вдалося розпізнати таблицю XLSX.");
    validatePaymentTable(result.table);
    return { kind: "table", table: result.table };
  }
  if (/\.docx?$/iu.test(path)) return parsePayPbd(await invoke("pbd_summary_import", { path }));
  throw new Error("Оберіть таблицю виплат JSON або XLSX, зведений БЧС у XLSX чи ПБД у DOC або DOCX.");
}

// Only BCS and PBD are eligible for automatic staging. Monthly transfers are
// reviewed separately after the day's source versions have been resolved.
export async function readPayBatch(paths: string[], saved: PayFile[], progress: (done: number) => void,
  signal: AbortSignal, read: (path: string) => Promise<ReadResult> = readPayFile): Promise<PayBatch> {
  const stored = new Map(saved.map((file) => [paySourceKey(file), file]));
  const seen = new Map<string, PayFile[]>();
  const items: PayImportItem[] = [];
  const tables: PayTableSource[] = [];
  for (const path of paths) {
    if (signal.aborted) return { items: [], tables: [] };
    const fileName = path.split(/[\\/]/u).at(-1) ?? path;
    try {
      const file = await read(path);
      if (file.kind === "table") {
        tables.push({ fileName, table: file.table });
        continue;
      }
      const key = paySourceKey(file);
      const prior = stored.get(key);
      const alternatives = seen.get(key) ?? [];
      const current = prior || alternatives.length ? signature(file) : "";
      const duplicate = prior && signature(prior) === current || alternatives.some((item) => signature(item) === current);
      items.push({ file, fileName, duplicate, replaces: prior?.fileName });
      if (!duplicate) { alternatives.push(file); seen.set(key, alternatives); }
    } catch (error) {
      items.push({ fileName, error: error instanceof Error ? error.message : String(error) });
    } finally {
      progress(items.length + tables.length);
    }
  }
  return signal.aborted ? { items: [], tables: [] } : { items, tables };
}

export function initialSelection(items: PayImportItem[]) {
  const counts = new Map<string, number>();
  for (const { file, duplicate } of items) {
    if (!file || duplicate) continue;
    const key = paySourceKey(file);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const selection = new Set<number>();
  items.forEach(({ file, duplicate, replaces }, i) => {
    if (file && !duplicate && !replaces && counts.get(paySourceKey(file)) === 1) selection.add(i);
  });
  return selection;
}

export function applyPayBatch(state: SummaryPayState, items: PayImportItem[], selection: Set<number>) {
  const byDate = new Map(state.files.map((file) => [paySourceKey(file), file]));
  const keys = new Set<string>();
  const months = new Map<string, number>();
  for (const i of selection) {
    const item = items[i];
    if (!item?.file || item.duplicate) throw new Error("Перевірте вибрані файли.");
    const file = item.file;
    const key = paySourceKey(file);
    if (keys.has(key)) throw new Error("Залиште одну версію документа за день.");
    keys.add(key);
    byDate.set(key, file);
    const month = file.date.slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + 1);
  }
  if (!keys.size) throw new Error("Виберіть хоча б один файл.");
  const month = months.has(state.month) ? state.month : [...months].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0][0];
  const next = { ...state, month, files: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind)) };
  if (state.review) {
    const remaining = state.review.filter((file) => !keys.has(paySourceKey(file)));
    if (remaining.length) next.review = remaining;
    else delete next.review;
  }
  return next;
}

export function payReviewItems(state: SummaryPayState): PayImportItem[] {
  const existing = new Map(state.files.map((file) => [paySourceKey(file), file.fileName]));
  return (state.review ?? []).map((file) => ({ file, fileName: file.fileName, replaces: existing.get(paySourceKey(file)) }));
}

/** Commit new dates immediately. Keep every unresolved alternative in the
 * same encrypted snapshot, outside the source index, until explicitly chosen. */
export function stagePayBatch(state: SummaryPayState, items: PayImportItem[]) {
  const selection = initialSelection(items);
  const waiting = new Map<string, PayFile[]>();
  for (const file of state.review ?? []) {
    const key = paySourceKey(file);
    const versions = waiting.get(key) ?? [];
    versions.push(file);
    waiting.set(key, versions);
  }
  const errors: PayImportItem[] = [];
  const alternatives: PayFile[] = [];
  let duplicates = 0;
  items.forEach((item, index) => {
    const file = item.file;
    if (!file) { errors.push(item); return; }
    if (item.duplicate) { duplicates++; return; }
    const pending = waiting.get(paySourceKey(file));
    if (pending) {
      selection.delete(index);
      const incoming = signature(file);
      if (pending.some((p) => signature(p) === incoming)) { duplicates++; return; }
    }
    if (!selection.has(index)) alternatives.push(file);
  });
  const applied = selection.size ? applyPayBatch(state, items, selection) : state;
  const next = alternatives.length ? { ...applied, review: [...state.review ?? [], ...alternatives] } : applied;
  return { next, added: selection.size, duplicates, errors, conflicts: alternatives.length };
}
