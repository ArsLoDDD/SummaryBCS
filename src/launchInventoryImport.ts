import { assetIssue, assetKey, emptyAsset, type Asset, type LaunchState } from "./launchActs";
import { bkKey } from "./pbdExpenseCheck";

export type InventoryKind = "aircraft" | "ammo";
export type ListMode = "auto" | "dash" | "names";
type Column = keyof Asset | "skip";
const titles = { name: "Назва", serial: "Серійний номер", code: "Код номенклатури", price: "Ціна" };
const layouts: Record<InventoryKind, (keyof Asset)[]> = {
  aircraft: ["name", "serial", "code", "price"],
  ammo: ["name", "code", "price"],
};
export const inventoryHeaders = (kind: InventoryKind) => layouts[kind].map((key) => titles[key]);

export interface InventoryLine {
  line: number; raw: string; asset: Asset; issue: string;
}

function heading(value: string): Column | undefined {
  const key = value.toLowerCase().replace(/[^\p{L}\d№]/gu, "");
  if (/^(?:назва|найменування)(?:бпла|бк|майна|військовогомайна|боєприпасу|виробу)?$|^модель$/u.test(key)) return "name";
  if (/^(?:(?:серійний|заводський)(?:номер|№)?(?:бпла)?|серійник|sn)$/u.test(key)) return "serial";
  if (/^(?:код(?:номенклатури)?|номенклатурний(?:код|номер))$/u.test(key)) return "code";
  if (/^(?:ціна|вартість)(?:заодиницю|одиниці|заод|за1шт)?(?:грн)?$/u.test(key)) return "price";
  if (/^(?:№|№зп|зп)$/u.test(key)) return "skip";
}

const spacedDash = /(?<=\s)[-–—](?=\s)/u;
const compactDash = /[-–—]/u;
const unquote = (s: string) => s.trim().replace(/^"((?:[^"]|"")*)"$/u, (_, value: string) => value.replaceAll('""', '"'));

// Preserve empty cells and leading zeros. Prefer an actual Excel cell
// boundary to punctuation in a name, serial, code or decimal amount.
function fields(line: string, mode: ListMode, kind: InventoryKind, tableHeader: boolean) {
  if (mode === "names") return [line.trim()];
  if (mode === "dash") return line.split(compactDash).map(unquote);
  if (line.includes("\t")) return line.split("\t").map(unquote);
  if (line.includes(";") || line.includes("|")) {
    const separator = line.includes(";") ? ";" : "|";
    const parts: string[] = [];
    let start = 0, quoted = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') {
        if (quoted && line[i + 1] === '"') i++;
        else if (quoted || !line.slice(start, i).trim()) quoted = !quoted;
      }
      if (!quoted && line[i] === separator) {
        parts.push(unquote(line.slice(start, i)));
        start = i + 1;
      }
    }
    if (quoted) return [];
    parts.push(unquote(line.slice(start)));
    return parts;
  }
  if (tableHeader) return [unquote(line)];
  if (spacedDash.test(line)) return line.split(spacedDash).map(unquote);
  // A bare hyphen can be part of a model or a serial. Only infer compact
  // rows with a full layout. BK names alone can also contain several hyphens.
  const compact = line.split(compactDash);
  if (compact.length === layouts[kind].length && (kind === "aircraft" || heading(compact[0]) === "name"
    || /^\d+$/u.test(compact[1]) && /^\d+[.,]\d{2}\s*(?:грн\.?|₴)?$/iu.test(compact[2]))) return compact.map(unquote);
  return [unquote(line)];
}

function price(value: string) {
  const amount = value.replace(/\s*(?:грн\.?|₴)$/iu, "").trim();
  if (!amount && value) return value;
  // Spaces may separate thousands, but must not join two unrelated numbers.
  return /^\d{1,3}(?:\s+\d{3})+(?:[.,]\d{1,2})?$/u.test(amount) ? amount.replace(/\s/gu, "") : amount;
}

function parseLine(parts: string[], columns: Column[], kind: InventoryKind, plain: boolean) {
  const asset = emptyAsset();
  if (!parts.length) return { asset, issue: "Перевірте лапки." };
  // Allow the same four-column template for BK with an empty serial.
  if (plain && kind === "ammo" && parts.length === 4 && !parts[1]) columns = layouts.aircraft;
  if (parts.slice(columns.length).some(Boolean))
    return { asset, issue: "Зайві поля. Якщо є дефіси в назвах чи номерах, розділіть поля табуляцією або крапкою з комою." };
  for (const [index, column] of columns.entries()) {
    if (column !== "skip") asset[column] = parts[index] ?? "";
  }
  asset.price = price(asset.price);
  let issue = assetIssue(asset);
  if (!issue && kind === "aircraft" && (!/[\p{L}\d]/u.test(asset.serial) || /^(?:б\/н|н\/д|немає|відсутній)$/iu.test(asset.serial)))
    issue = "Вкажіть серійний номер.";
  if (!issue && kind === "ammo" && asset.serial) issue = "У рядку є серійний номер. Перевірте вкладку та стовпці.";
  if (!issue && parts.some((v) => /[\p{Cc}]/u.test(v))) issue = "Приберіть службові символи.";
  return { asset, issue };
}

function sameRecord(a: Asset, b: Asset) {
  const amount = (value: string) => value.replace(",", ".").replace(/(\.\d)0$/u, "$1").replace(/\.0$/u, "");
  return bkKey(a.name) === bkKey(b.name) && a.code === b.code && amount(a.price) === amount(b.price);
}

export function previewInventory(state: LaunchState, text: string, kind: InventoryKind, mode: ListMode = "auto") {
  const rows: InventoryLine[] = [];
  const existing = new Map(state.inventory.map((asset) => [assetKey(asset), asset]));
  const spent = new Set(state.spent.map(assetKey));
  const first = new Map<string, InventoryLine>();
  let header = "", headerError = "", columns: Column[] = layouts[kind];
  for (const [i, raw] of text.split(/\r\n?|\n/u).entries()) {
    if (!raw.trim()) continue;
    const parts = fields(raw, mode, kind, /[\t;|]/u.test(header));
    if (header && raw.trim() === header.trim()) continue;
    if (!rows.length && !header && mode !== "names") {
      const labels = parts.map(heading);
      const recognized = labels.filter((key) => key && key !== "skip");
      if ((recognized.length >= 2 && !parts.some((s) => /^\d/u.test(s))) || (parts.length === 1 && labels[0] === "name")) {
        if (labels.some((key, i) => !key && parts[i])) headerError = "Невідомий стовпець у шапці. Звірте її з шаблоном.";
        else if (new Set(recognized).size !== recognized.length) headerError = "У шапці є повторні стовпці.";
        else if (!labels.includes("name") || kind === "aircraft" && !labels.includes("serial"))
          headerError = "У шапці бракує обов’язкових полів. Перевірте вибрану вкладку.";
        if (headerError) break;
        header = raw;
        columns = labels.map((key) => key ?? "skip");
        if (compactDash.test(raw) && !/[\t;|]/u.test(raw) && !spacedDash.test(raw)) mode = "dash";
        continue;
      }
    }
    const parsed = parseLine(parts, columns, kind, !header);
    const row = { line: i + 1, raw, ...parsed };
    rows.push(row);
    if (row.issue) continue;
    const key = assetKey(row.asset);
    const active = existing.get(key);
    const prior = first.get(key);
    if (spent.has(key)) row.issue = "Номер уже списано.";
    else if (active) row.issue = sameRecord(active, row.asset) ? "Уже є в пулі." : "У пулі інші дані. Перевірте наявний запис.";
    else if (!prior) first.set(key, row);
    else if (!prior.issue && sameRecord(prior.asset, row.asset)) row.issue = "Повтор рядка " + prior.line + ".";
    else {
      // Do not prefer the first price or model just because it was pasted first.
      if (!prior.issue) prior.issue = "Дані відрізняються від рядка " + row.line + ".";
      row.issue = "Конфлікт із рядком " + prior.line + ".";
    }
  }
  const accepted = rows.filter((row) => !row.issue).map((row) => row.asset);
  const rejected = rows.filter((row) => row.issue);
  const remainder = [header, ...rejected.map((row) => row.raw)].filter(Boolean).join("\n");
  return { rows, accepted, rejected, remainder, headerError };
}
