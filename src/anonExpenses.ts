import { bkKey, bkMarker, readBkItems } from "./pbdExpenseCheck";
import type { Hit } from "./anonTypes";
import { safeWords } from "./anonVocabulary";

const raw = String.raw;
const productCues = [
  raw`боєприпас\p{L}*|боєкомплект\p{L}*|БК|БЧ|вир[іо]б\p{L}*|номенклатур[аи]|марки|модел[іь]`,
  raw`зас[оі]б\p{L}*(?:\s+(?:ураження|РЕБ|зв[ʼ’']язку))?|(?:радіо)?станці(?:[йяїю]|єю|ями|ям|ях)`,
  raw`комплекс\p{L}*|термінал\p{L}*|акумулятор\p{L}*|комплект\p{L}*|генератор\p{L}*`,
  raw`(?:індекс|код)(?:\s+виробу)?`,
];
const cue = new RegExp(raw`(?<!\p{L})(?:${productCues.join("|")})\s*(?:(?:марки|типу|моделі)\s*)?[:№–—-]?\s*$`, "iu");
const need = /(?<!\p{L})(?:нестача|потреба(?:\s+[ув])?|необхідно|відсутність|бракує|потрібн[аоі]|витрачено|витратив|використано|застосовано|залишок|забезпечити)\s*[:–—-]?\s*$/iu;
const units = raw`(?:шт(?:ук[аи]?)?|од(?:иниц[ьія])?|компл(?:ект\p{L}*)?|кг|пари|набор\p{L}*)`;
const quantity = new RegExp(raw`^\s*(?:[–—:×х(-]|(?:у\s+)?кільк[іо]ст[іь]\s*[:–—-]?)?\s*\d{1,7}(?:[.,]\d{1,3})?\s*(?:${units}|(?=$|[;,\t)]))(?![\p{L}\d])`, "iu");
const quantityBefore = new RegExp(raw`\d\s*${units}\.?(?:\s+|$)$`, "iu");
const label = /(?<!\p{L})(?:БпЛА|БпАК|дрон\p{L}*|борт\p{L}*|екіпаж\p{L}*|позиці\p{L}*|підрозділ\p{L}*|наказ\p{L}*|БР|розпоряджен\p{L}*|серійн\p{L}*|s\/n|АРМ|н\.\s*п\.)[\s:№–—-]*$/iu;
const quote = /[«“„"‹]([^«»“„”"‹›\r\n\t]{1,96})[»”"“›]/gu;
const model = /(?<![\p{L}\p{N}./_ʼ’'‐‑-])[\p{L}\d][\p{L}\p{M}\dʼ’']{0,35}(?:[‐‑–—./-][\p{L}\p{M}\d]{1,15}){0,4}(?![\p{L}\d_])/gu;
const skip = /^(?:немає|відсутн\p{L}*|всього|усього|штук\p{L}*|надати|разом|папір|картридж\p{L}*|матеріал\p{L}*|використан\p{L}*|залишок|сумарно|наявн\p{L}*|примітка|вартість|найменування|особ\p{L}*|серійн\p{L}*|потреб\p{L}*|забезпеч\p{L}*|підстав\p{L}*|бойов\p{L}*|боєприпас\p{L}*|зас[іо]б\p{L}*|вир[іо]б\p{L}*|інженерн\p{L}*|авіаційн\p{L}*|витрат\p{L}*|БК|БЧ|FPV|РЕБ|ЗСУ|УОС|ПС|АА|ША|РВіА|ППО|шт|од|компл)$/iu;
const listing = /(?:^|[;,\t:])\s*(?:[–—•-]|\d{1,3}[.)])?\s*$/u;

function itemNames(line: string, register: (name: string) => void) {
  // A code may be quoted, printed alone before a quantity or placed in
  // a separate cell. Leave free-form text and generic descriptions alone.
  for (const re of [quote, model]) {
    for (const m of line.matchAll(re)) {
      const name = m[1] ?? m[0];
      if (!/\p{L}/u.test(name) || name.length < 2 || name.includes("{{")) continue;
      const quoted = re === quote;
      const before = line.slice(Math.max(0, m.index - 110), m.index);
      const after = line.slice(m.index + m[0].length, m.index + m[0].length + 72);
      if (label.test(before) || /(?:закон\p{L}*(?:\s+України)?|назва\s+розділу|інструкці\p{L}*|форма|прим\.|пункт\p{L}*)\s*$/iu.test(before)) continue;
      const product = cue.test(before);
      const counted = quantity.test(after) || quantityBefore.test(before);
      // A space-separated model suffix is part of the name only when
      // another, explicit amount follows it. Never consume that amount.
      if (!quoted && (listing.test(before) || product) && /^\p{Lu}/u.test(name)
        && !safeWords.has(name.toUpperCase()) && !skip.test(name)) {
        const suffix = /^( +(?:\d{1,4}[\p{L}]{0,3}|\([^()\t]{1,35}\)))(?= *[–—:×х-] *\d)/u.exec(after);
        if (suffix && !isAmount.test(after.trimStart().replace(/^\d+/u, ""))) {
          register(name + suffix[1]);
          continue;
        }
      }
      const code = /\d/u.test(name) && !/^\d+[-‑]?\p{L}{1,3}$/u.test(name);
      if (!product && !(quoted && counted) && !(need.test(before) && (quoted || counted || code))
        && !(counted && (listing.test(before) || quantityBefore.test(before)))) continue;
      if (!quoted && !code) {
        if (safeWords.has(name.toUpperCase()) || skip.test(name)) continue;
        if (!/^\p{Lu}/u.test(name) || !product && !/^\p{Lu}{3,}$/u.test(name)
          && !/^\s*[–—:×х-]\s*\d/u.test(after)) continue;
      }
      register(name);
    }
  }
}

const explicit = /(?<!\p{L})(?:витрач\p{L}*|витрат\p{L}*|використан\p{L}*|застосован\p{L}*|БК|БЧ|боєприпас\p{L}*|виріб|вироб\p{L}*)(?!\p{L})/iu;
const word = /[\p{L}\p{M}\p{N}]+(?:[ʼ’'._/‐‑–—-][\p{L}\p{M}\p{N}]+)*|[^\s]/gu;
const keyOf = (s: string) => s.trim().toUpperCase().replace(/[‐‑–—]/gu, "-").replace(/[ʼ’]/gu, "'").replace(/\s+/gu, " ");
export const isAmount = new RegExp(raw`^\s*${units}(?!\p{L})`, "iu");

type Item = { kind: "aircraft" | "aircraftType" | "supply"; key: string };
type Branch = { next: Map<string, Branch>; item?: Item };
export type AmmunitionIndex = Map<string, "label" | "inferred">;
export type ExpenseRange = {
  start: number; end: number; section7: boolean; index: ExpenseIndex;
  candidates?: { start: number; end: number; key: string }[];
};
const amountOnly = /^\d+(?:[.,]\d+)?\s*(?:шт|од|[кk]?[гg]|гр|грам(?:и|ів)?)?$/iu;
const nonItem = /^(?:всього|усього|разом|загалом|витрачено|використано|залишок|найменування|кількість|відсутн\p{L}*|немає|без змін|не заповнено|бпла|бпак|дрон\p{L}*|екіпаж\p{L}*|позиц\p{L}*|підрозділ\p{L}*|виріб|комплект|засіб|шт|од)(?:\s|$|:)/iu;

// Each report has its own index. Collect both directions before replacing
// anything, since the only labelled occurrence can appear at the end.
export class ExpenseIndex {
  private root: Branch = { next: new Map() };
  private hasSection7 = false;
  private hasAmmunition = false;

  constructor(private ammunition: AmmunitionIndex) {}

  private add(value: string, kind: Item["kind"]) {
    const key = keyOf(value);
    if (key.length < 2 || key.length > 150 || safeWords.has(key) || !/\p{L}/u.test(key)) return;
    const tokens = key.match(word);
    if (!tokens?.length) return;
    let node = this.root;
    for (const token of tokens) {
      let branch = node.next.get(token);
      if (!branch) { branch = { next: new Map() }; node.next.set(token, branch); }
      node = branch;
    }
    // A flight identifies the category more precisely than an unlabelled
    // entry in a list of expenses. Keep that same alias in both places.
    if (!node.item || node.item.kind === "supply" || kind === "aircraftType")
      node.item = { kind, key };
  }

  collect(line: string, section7: boolean, start: number): ExpenseRange {
    if (section7) this.hasSection7 = true;
    if (section7 || explicit.test(line)) itemNames(line, (value) => this.add(value, "supply"));
    const range: ExpenseRange = { start, end: start + line.length, section7, index: this };
    if (!section7 && !bkMarker.test(line)) return range;
    if (section7 && /^(?:7[.)]\s*)?витрати\s+(?:бк|боєприпасів)\s*[:.]?$/iu.test(line.trim())) this.hasAmmunition = true;
    // Retain only name boundaries. Quantities, weight, tabs and punctuation
    // must stay in their original Word runs or spreadsheet cells.
    for (const item of readBkItems(line, section7)) {
      const name = line.slice(item.start, item.end);
      const key = bkKey(name);
      if (!key || name.includes("\t") || amountOnly.test(key) || name.includes("{{")) continue;
      if (item.labelled) this.hasAmmunition = true;
      const codedItem = item.count !== undefined && !nonItem.test(key) && !skip.test(key) && !safeWords.has(key)
        && !/[:;]|\d{1,2}\.\d{1,2}\.\d{4}|екіпаж|позиці|витратив|застосув|використав/iu.test(name)
        && /[\d‐‑–—-]|^\p{Lu}{3,}$/u.test(name);
      if (item.labelled || /^БК-ТЕСТ-\d+$/u.test(key)) this.ammunition.set(key, "label");
      else if (this.hasAmmunition && codedItem && !this.ammunition.has(key)) this.ammunition.set(key, "inferred");
      (range.candidates ??= []).push({ key, start: start + item.start, end: start + item.end });
    }
    return range;
  }

  aircraft(value: string, hit: Hit) {
    if (hit.kind === "aircraft" || hit.kind === "aircraftType") this.add(value, hit.kind);
  }

  private ammoHit(key: string, start: number, end: number): Hit | undefined {
    const source = this.ammunition.get(key);
    if (source) return { key, start, end, kind: "ammunition", priority: source === "label" ? 160 : 86 };
  }

  lookup(text: string, range: ExpenseRange): Hit[] {
    const hits: Hit[] = [];
    // A confirmed label takes precedence over generic code matches in
    // both sections. An inferred ledger item must yield to a known aircraft.
    for (const candidate of range.candidates ?? []) {
      const hit = this.ammoHit(candidate.key, candidate.start, candidate.end);
      if (hit) hits.push(hit);
    }
    if (!this.hasSection7 || !this.root.next.size) return hits;
    const line = text.slice(range.start, range.end);
    const words = Array.from(line.matchAll(word));
    for (let i = 0; i < words.length; i++) {
      const start = words[i].index;
      let node: Branch | undefined = this.root;
      let best: Hit | undefined;
      for (let j = i; j < words.length; j++) {
        const token = words[j];
        if (j > i) {
          const prev = words[j - 1];
          if (!/^ *$/u.test(line.slice(prev.index + prev[0].length, token.index))) break;
        }
        const end = token.index + token[0].length;
        if (/^\d+$/u.test(token[0]) && isAmount.test(line.slice(end, end + 30))) break;
        node = node.next.get(keyOf(token[0]));
        if (!node) break;
        const item = node.item;
        if (!item || item.key !== keyOf(line.slice(start, end))) continue;
        if (item.kind !== "supply" && !range.section7) continue;
        const a = range.start + start, b = range.start + end;
        const ammo = item.kind === "supply" && this.ammunition.size ? this.ammoHit(bkKey(item.key), a, b) : undefined;
        best = ammo ?? { ...item, start: a, end: b, priority: item.kind === "supply" ? 57 : 87 };
      }
      if (best) {
        hits.push(best);
        while (i + 1 < words.length && words[i + 1].index + range.start < best.end) i++;
      }
    }
    return hits;
  }
}
