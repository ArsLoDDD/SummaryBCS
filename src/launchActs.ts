import { displayCrewDate, validCrewDate } from "./crewRegister";
import { bkKey, readBkItems } from "./pbdExpenseCheck";
import type { LaunchEntry, LaunchReport } from "./launchReport";

export type Asset = { name: string; serial: string; code: string; price: string };
export type Spent = Asset & { unit: string; date: string; actNumber: string; reportNumber: string; path: string };
export type LaunchDocument = {
  unit: string; date: string; reportDate: string; reportNumber: string; actNumber: string; signer: string;
  rows: (Asset & { quantity: number })[];
};
type ActSetting = { number: string; selected: boolean };
export interface LaunchState {
  version: 1;
  signer: string;
  inventory: Asset[];
  spent: Spent[];
  reports: LaunchReport[];
  options: Record<string, ActSetting>;
  saved: Record<string, { snapshot: string; path: string }>;
}
export const emptyActs = (): LaunchState => ({ version: 1, signer: "", inventory: [], spent: [], reports: [], options: {}, saved: {} });
export const serialKey = (s: string) => s.normalize("NFKC").replace(/[\s\u00ad\u200b\ufeff]/gu, "").replace(/[‐‑‒–—−]/gu, "-").toUpperCase();
export const assetKey = (a: Asset) => a.serial ? "sn:" + serialKey(a.serial) : "bk:" + bkKey(a.name);
export const emptyAsset = (): Asset => ({ name: "", serial: "", price: "", code: "" });
const pricePattern = /^(?:\d{1,14}(?:[.,]\d{1,2})?)?$/u;
export function assetIssue(a: Asset) {
  if (!bkKey(a.name)) return "Вкажіть назву.";
  if (a.name.length > 500) return "Назва довша за 500 символів.";
  if (a.serial.length > 200 || a.serial && (!serialKey(a.serial) || /[,;\n]/u.test(a.serial)))
    return "Вкажіть один серійний номер до 200 символів.";
  if (a.code.length > 200) return "Код номенклатури довший за 200 символів.";
  if (!pricePattern.test(a.price)) return "Перевірте ціну. Вкажіть суму у гривнях, наприклад 125,50.";
  return "";
}

export function putAssets(state: LaunchState, values: Asset[], editing?: number): LaunchState {
  if (!values.length) throw new Error("Вкажіть хоча б одну позицію.");
  const kept = state.inventory.filter((_, i) => i !== editing);
  const used = new Set(state.spent.map(assetKey));
  const active = new Set(kept.map(assetKey));
  const additions = values.map((a) => {
    const item = { name: a.name.trim(), serial: a.serial.trim(), code: a.code.trim(), price: a.price.replace(/\s/gu, "") };
    const issue = assetIssue(item);
    if (issue) throw new Error(issue);
    const key = assetKey(item);
    if (used.has(key)) throw new Error("Номер " + item.serial + " уже списано.");
    if (active.has(key)) throw new Error("Повтор у довіднику або списку — " + (item.serial || item.name) + ".");
    active.add(key);
    return item;
  });
  kept.splice(editing ?? kept.length, 0, ...additions);
  return { ...state, inventory: kept };
}

// Previously retired serials are distinct from an export. Importing the list
// must never silently remove current stock.
export function addPrevious(state: LaunchState, serials: string[], name: string): LaunchState {
  const seen = new Set([...state.inventory, ...state.spent].map(assetKey));
  const additions = serials.map((serial) => {
    const a = { ...emptyAsset(), name: name.trim() || "Раніше списано", serial: serial.trim() };
    if (!a.serial || assetIssue(a) || seen.has(assetKey(a))) throw new Error("Перевірте номер або повтор у довіднику — " + serial + ".");
    seen.add(assetKey(a));
    return { ...a, unit: "", date: "", actNumber: "", reportNumber: "", path: "" };
  });
  if (!additions.length) throw new Error("Додайте серійні номери.");
  return { ...state, spent: [...state.spent, ...additions] };
}

export type CheckedEntry = { index: number; entry: LaunchEntry; conflicts: string[] };
export type ActGroup = {
  key: string; report: LaunchReport; source: number; lines: CheckedEntry[]; document: LaunchDocument;
  selected: boolean; problems: string[]; path?: string; retired: boolean;
};

function ammunitionList(text: string) {
  if (!text.trim()) return [];
  return text.split(/[;\n]+/u).filter((s) => s.trim()).map((name) => {
    const value = "БК: " + name.trim();
    const parts = readBkItems(value, false);
    if (parts.length !== 1 || !parts[0].count || value.slice(parts[0].end).includes(",") && !/,\s*\d+\s*шт/iu.test(value))
      throw new Error("Уточніть назву або кількість БК. Розділіть назви крапкою з комою.");
    return { key: bkKey(value.slice(parts[0].start, parts[0].end)), count: parts[0].count, name: value.slice(parts[0].start, parts[0].end) };
  });
}

export function buildActs(state: LaunchState) {
  const stocks = new Map(state.inventory.map((asset) => [assetKey(asset), asset]));
  const spent = new Map(state.spent.map((asset) => [serialKey(asset.serial), asset]));
  const uses = new Map<string, number>();
  const groups = new Map<string, ActGroup>();
  for (const [source, report] of state.reports.entries()) {
    for (const [index, entry] of report.entries.entries()) {
      if (entry.excluded) continue;
      const sn = serialKey(entry.serial);
      uses.set(sn, (uses.get(sn) ?? 0) + 1);
      const unit = entry.unit.trim().replace(/\s+/gu, " ");
      const key = JSON.stringify([report.fingerprint, entry.date, unit.toUpperCase()]);
      const config = state.options[key];
      if (!groups.has(key)) groups.set(key, {
        key, source, report, lines: [], selected: config?.selected ?? true, problems: [], retired: false,
        document: { unit, date: entry.date, actNumber: config?.number.trim() ?? "", reportNumber: report.number.trim(),
          reportDate: report.date, signer: state.signer.trim(), rows: [] },
      });
      groups.get(key)!.lines.push({ entry, index, conflicts: [] });
    }
  }
  for (const group of groups.values()) {
    const { document: doc, lines, report, key, problems } = group;
    if (!doc.unit) problems.push("Вкажіть підрозділ для цих записів.");
    if (!validCrewDate(doc.date)) problems.push("Уточніть дату пуску.");
    if (report.warnings.length && !report.reviewed) problems.push("Перевірте зауваження до вихідного ПБД.");
    const ammunition = new Map<string, Asset & { quantity: number }>();
    let retired = 0;
    for (const { entry, conflicts } of lines) {
      const sn = serialKey(entry.serial);
      const stock = stocks.get("sn:" + sn);
      const past = spent.get(sn);
      if (!sn) conflicts.push("Немає заводського номера.");
      else if (past) {
        conflicts.push("Уже списано" + (past.date ? " " + displayCrewDate(past.date) + " · " + past.unit : "") + ".");
        retired++;
      } else if (!stock) conflicts.push("Номера " + entry.serial + " немає в пулі одноразових БпЛА.");
      else if (bkKey(stock.name) !== bkKey(entry.name)) conflicts.push("За цим номером у пулі «" + stock.name + "».");
      else doc.rows.push({ ...stock, quantity: 1 });
      if (sn && uses.get(sn)! > 1) conflicts.push("Серійний номер повторюється в записах ПБД.");
      try {
        for (const item of ammunitionList(entry.ammunition)) {
          const asset = stocks.get("bk:" + item.key);
          if (!asset) conflicts.push("БК «" + item.name + "» немає в довіднику.");
          else {
            const stored = ammunition.get(item.key) ?? { ...asset, quantity: 0 };
            stored.quantity += item.count;
            ammunition.set(item.key, stored);
          }
        }
      } catch (e) { conflicts.push((e as Error).message); }
    }
    group.retired = retired === lines.length;
    for (const row of ammunition.values()) doc.rows.push(row);
    if (lines.some((line) => line.conflicts.length)) problems.push("Є конфлікти в записах.");
    const saved = state.saved[key];
    if (!problems.length && saved?.snapshot === JSON.stringify(doc)) group.path = saved.path;
  }
  return [...groups.values()].sort((a, b) => b.document.date.localeCompare(a.document.date)
    || a.document.unit.localeCompare(b.document.unit, "uk", { numeric: true }));
}

export function recordExport(state: LaunchState, group: ActGroup, path: string): LaunchState {
  if (group.problems.length || !path.trim()) throw new Error("Акт не пройшов перевірку або не збережений.");
  return { ...state, saved: { ...state.saved, [group.key]: { snapshot: JSON.stringify(group.document), path } } };
}

// A pending confirmation is tied to the exact, successfully exported rows.
// No receipt, changed quantity, duplicate or retired serial → no mutation.
export function retire(state: LaunchState, proposal: ActGroup): LaunchState {
  const current = buildActs(state).find((a) => a.key === proposal.key);
  if (!current?.path || current.path !== proposal.path || JSON.stringify(current.document) !== JSON.stringify(proposal.document))
    throw new Error("Дані змінилися або акт ще не збережено. Повторіть перевірку.");
  const { unit, date, actNumber, reportNumber, rows } = current.document;
  const used = rows.filter((row) => row.serial);
  const serials = new Set(used.map(assetKey));
  if (!serials.size || serials.size !== current.lines.length) throw new Error("Перевірте перелік серійних номерів.");
  return { ...state, inventory: state.inventory.filter((asset) => !serials.has(assetKey(asset))),
    spent: [...state.spent, ...used.map(({ name, code, price, serial }) => ({ name, code, price, serial,
      unit, date, actNumber, reportNumber, path: current.path! }))] };
}

export function actFileName({ unit, date, actNumber, reportNumber }: LaunchDocument) {
  const clean = (s: string) => s.replace(/[\\/:*?"<>|\p{Cc}]/gu, "-").replace(/\s+/gu, " ").trim();
  const number = clean(actNumber || reportNumber).replace(/^№\s*/u, "").slice(0, 40);
  const reference = number ? (actNumber ? " № " : " ПБД № ") + number : "";
  return "Акт пусків " + clean(unit).slice(0, 65) + " " + displayCrewDate(date) + reference + ".docx";
}

export function removeReport(state: LaunchState, source: number) {
  const fingerprint = state.reports[source].fingerprint;
  const keep = (key: string) => JSON.parse(key)[0] !== fingerprint;
  return { ...state, reports: state.reports.filter((_, i) => i !== source),
    options: Object.fromEntries(Object.entries(state.options).filter(([k]) => keep(k))),
    saved: Object.fromEntries(Object.entries(state.saved).filter(([k]) => keep(k))) };
}

function validState(s: LaunchState) {
  const str = (v: unknown, max = 500) => typeof v === "string" && v.length <= max && !/[^\P{Cc}\t\n\r]/u.test(v);
  const isAsset = (a: Asset) => str(a.serial, 200) && str(a.name) && str(a.price, 30) && str(a.code, 200) && !assetIssue(a);
  const map = (m: unknown) => !!m && typeof m === "object" && !Array.isArray(m)
    && Object.keys(m).every((k) => { const pair = JSON.parse(k); return Array.isArray(pair) && pair.length === 3 && pair.every((s) => str(s, 1024)); });
  return s.version === 1 && str(s.signer, 1000) && Array.isArray(s.inventory) && s.inventory.every(isAsset)
    && Array.isArray(s.spent) && s.spent.every((a) => isAsset(a) && !!a.serial && str(a.date, 10) && (!a.date || validCrewDate(a.date))
      && str(a.actNumber, 150) && str(a.reportNumber, 150) && str(a.unit) && str(a.path, 32768))
    && new Set([...s.inventory, ...s.spent].map(assetKey)).size === s.inventory.length + s.spent.length
    && Array.isArray(s.reports) && s.reports.every((r) => str(r.fileName, 1000) && str(r.fingerprint, 128) && !!r.fingerprint
      && str(r.date, 10) && validCrewDate(r.date) && str(r.number, 150) && typeof r.reviewed === "boolean"
      && Array.isArray(r.warnings) && r.warnings.every((v) => str(v, 2048))
      && Array.isArray(r.entries) && r.entries.every((e) => str(e.unit) && str(e.name) && str(e.serial, 200) && str(e.ammunition, 4096)
        && str(e.time, 5) && str(e.date, 10) && Number.isSafeInteger(e.line) && typeof e.excluded === "boolean"))
    && new Set(s.reports.map((r) => r.fingerprint)).size === s.reports.length
    && map(s.options) && Object.values(s.options).every((v) => str(v.number, 150) && typeof v.selected === "boolean")
    && map(s.saved) && Object.values(s.saved).every((v) => str(v.snapshot, 10_000_000) && str(v.path, 32768));
}

export function decodeActs(json: string | null): LaunchState {
  if (json === null) return emptyActs();
  try {
    const parsed = JSON.parse(json);
    if (validState(parsed)) return parsed;
  } catch { /* Refuse to replace unreadable data with a new empty register. */ }
  throw new Error("Не вдалося перевірити облік актів. Збережені дані залишено без змін.");
}
export function encodeActs(state: LaunchState) {
  if (!validState(state)) throw new Error("Перевірте довжину полів і дублікати в обліку актів.");
  const text = JSON.stringify(state);
  if (new TextEncoder().encode(text).length > 19 * 1024 * 1024) throw new Error("Обсяг обліку перевищує 19 МБ. Приберіть опрацьовані ПБД.");
  return text;
}
