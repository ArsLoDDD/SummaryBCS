import { findCodes, maskCoordinates, orderSpan } from "./anonCodes";
import { flightMatcher, individualSerials } from "./anonFlights";
import { bkKey } from "./pbdExpenseCheck";
import { isAmount, type AmmunitionIndex } from "./anonExpenses";
import { sectionMatcher, type ReportLine } from "./anonSections";
import { assetMatcher, zeroMoney } from "./anonAssets";
import { columnMatcher } from "./anonColumns";
import { crewFooter, crewHeader } from "./anonCrewColumns";
import { findPeople, personKey, personParts } from "./anonPeople";
import { findTerms } from "./anonTerms";
import { safeWords, standardHeading } from "./anonVocabulary";
import { explicitFieldPriority, type AnonKind, type AnonResult, type Change, type Hit, type MaskedFile, type Rule, type SourceFile } from "./anonTypes";

type Mark = Hit & { rule?: number; issue?: string };
type Line = { text: string; direct: Mark[]; report?: ReportLine; fixed?: boolean };
const canonical = (text: string) => text.replace(/[’‘ʼ`]/gu, "'").replace(/[‐‑–—]/gu, "-");
const upper = (text: string) => canonical(text).toUpperCase();
const keyOf = (text: string) => upper(text).trim().replace(/\s+/gu, " ");
const token = /[\p{L}\p{N}\p{M}]+/gu;
// Normalize only for matching. All replacement coordinates below are mapped
// back to the exact input, including tabs, NBSPs and discretionary hyphens.
const hidden = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/gu;
const natural = (s: string) => s.replace(hidden, "").replace(/\r/gu, "\n").replace(/[\u00a0\u202f]/gu, " ");
const priority = (hit: Mark) => hit.priority ?? (hit.kind === "person" ? 80 : 65);

// Match repeated names in other documents, even if that occurrence has no
// label. Index by tokens so a 2,500-person roster does not generate 2,500
// regex passes over every cell.
interface Node { next: Map<string, Node>; hit?: Mark }
class Dictionary {
  root: Node = { next: new Map() };
  add(value: string, mark: Mark) {
    if (value.length < 3 || value.length > 160 || !/\p{L}/u.test(value)
      || safeWords.has(upper(value)) || /[\t\n]/u.test(value)) return;
    const terms = upper(value).match(token);
    if (!terms?.length || terms.length > 20) return;
    let node = this.root;
    for (const word of terms) {
      let next = node.next.get(word);
      if (!next) { next = { next: new Map() }; node.next.set(word, next); }
      node = next;
    }
    if (!node.hit || priority(mark) > priority(node.hit)) {
      node.hit = mark;
    }
  }
  lookup(text: string): Mark[] {
    const words = Array.from(text.matchAll(token), (m) => ({ key: upper(m[0]), at: m.index, end: m.index + m[0].length }));
    const hits: Mark[] = [];
    for (let i = 0; i < words.length; i++) {
      let node: Node | undefined = this.root;
      for (let j = i; j < words.length; j++) {
        node = node.next.get(words[j].key);
        if (!node) break;
        if (j > i && /[\n\t;]/u.test(text.slice(words[j - 1].end, words[j].at))) break;
        if (!node.hit) continue;
        const start = words[i].at, end = words[j].end;
        // A model ending in a digit may also occur next to a quantity.
        // An earlier "Аркуш 2" must not absorb the 2 in "Аркуш 2 шт.".
        if (node.hit.kind === "aircraft" && j > i && /^\d+$/u.test(words[j].key)
          && text[words[j].at - 1] === " " && isAmount.test(text.slice(end, end + 30))) continue;
        hits.push({ ...node.hit, start, end, priority: node.hit.kind === "call" ? 22 : 48 });
      }
    }
    return hits;
  }
}

// A selection can be part of an identifier, include literal punctuation, or
// contain irregular spaces. Never treat the user's text as a regex pattern.
function manualMatches(rules: Rule[]) {
  const patterns = rules.map(({ text, kind }, rule) => {
    const literal = canonical(natural(text)).trim();
    if (!literal || literal.length > 500 || /[\n\t]/u.test(literal))
      throw new Error("Введіть одну заміну завдовжки до 500 символів.");
    const escaped = literal.replace(/[.*+?^$()|[\]{}\\]/gu, "\\$&").replace(/ +/gu, " +");
    return { pattern: new RegExp(escaped, "giu"), kind, rule };
  });
  return (text: string) => {
    const hits: Mark[] = [];
    if (!patterns.length) return hits;
    const line = canonical(text);
    for (const { pattern, kind, rule } of patterns) {
      for (const match of line.matchAll(pattern))
        hits.push({ start: match.index, end: match.index + match[0].length, kind, rule, priority: 200 });
    }
    return hits;
  };
}

// Issue text is replaced in full. Never learn names from it or let another
// match expand its replacement into an adjacent heading or paragraph.
function outsideRanges(hits: Mark[], issues?: Pick<Hit, "start" | "end">[]) {
  if (!issues?.length) return hits;
  return hits.filter((hit) => {
    let lo = 0, hi = issues.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (issues[mid].end <= hit.start) lo = mid + 1;
      else hi = mid;
    }
    return lo === issues.length || issues[lo].start >= hit.end;
  });
}

const isExplicitField = (hit: Hit) => hit.priority === explicitFieldPriority;
function joinHits(hits: Mark[]): Mark[] {
  const result: Mark[] = [];
  // Two adjacent numeric cells in an asset register may look like a single
  // coordinate pair. Never let a generic match join different typed fields.
  if (hits.some(isExplicitField)) {
    const fields = hits.filter(isExplicitField).sort((a, b) => a.start - b.start);
    hits = [...fields, ...hits.filter((h) => h.rule !== undefined),
      ...outsideRanges(hits.filter((h) => !isExplicitField(h) && h.rule === undefined), fields)];
  }
  for (const item of hits.sort((a, b) => a.start - b.start || b.end - a.end || priority(b) - priority(a))) {
    if (item.start >= item.end) continue;
    const last = result.at(-1);
    if (!last || item.start >= last.end) result.push({ ...item });
    else {
      // Cover the union, including any partially recognised fragments.
      const end = Math.max(last.end, item.end);
      if (priority(item) > priority(last)) result[result.length - 1] = { ...item, start: last.start, end };
      else last.end = end;
    }
  }
  return result;
}

const labels: Record<Exclude<AnonKind, "person" | "coordinates" | "money">, string> = {
  unit: "ПІДР-ТЕСТ", place: "Тестоград", crew: "ЕКІПАЖ-ТЕСТ", position: "ПОЗИЦІЯ-ТЕСТ",
  aircraftType: "ТИП-БПЛА-ТЕСТ", ammunition: "БК-ТЕСТ", supply: "ЗАСІБ-ТЕСТ",
  call: "НАЗВА-ТЕСТ", aircraft: "БПЛА-ТЕСТ", order: "ТЕСТ", serial: "SN-TEST", arm: "АРМ-ТЕСТ",
  contact: "КОНТАКТ-ТЕСТ", other: "ТЕКСТ", nomenclature: "КОД-ТЕСТ",
};

function personName(id: string, form: Hit["form"]) {
  const surname = "ТЕСТЕНКО-" + id;
  if (form === "surname") return surname;
  if (form === "given") return "Макет";
  if (form === "patronymic") return "Прикладович";
  if (form === "initials") return surname + " М. П.";
  if (form === "signature") return "Макет " + surname;
  return surname + " Макет Прикладович";
}

class Pseudonyms {
  private ids = new Map<AnonKind, Map<string, string>>();
  private families = new Map<string, Set<string>>();
  private number(kind: AnonKind, key: string) {
    let values = this.ids.get(kind);
    if (!values) { values = new Map(); this.ids.set(kind, values); }
    if (!values.has(key)) values.set(key, String(values.size + 1).padStart(3, "0"));
    return values.get(key)!;
  }
  register(name: string, hit: Hit) {
    if (hit.fullName) name = hit.fullName;
    else if (hit.form && hit.form !== "full" && hit.form !== "signature") return;
    const { given, patronymic } = personParts(name);
    if (!given || given.length === 1) return;
    const family = hit.key ?? personKey(name);
    if (!this.families.has(family)) this.families.set(family, new Set());
    this.families.get(family)!.add(keyOf(given + " " + (patronymic ?? "")));
  }
  private identity(value: string, hit: Hit) {
    if (hit.fullName) value = hit.fullName;
    const key = hit.key ?? personKey(value);
    const variants = this.families.get(key);
    if (!variants || variants.size < 2) return key;
    const all = [...variants];
    const { given, patronymic } = personParts(value);
    const matches = (a: string, b: string) => !a || !b || a === b || (a.length === 1 && a[0] === b[0]);
    const choices = all.filter((full) => {
      const [first, last] = full.split(" ");
      return matches(upper(given ?? ""), first) && matches(upper(patronymic ?? ""), last);
    });
    const complete = choices.filter((s) => s.includes(" "));
    const selected = complete.length === 1 ? complete[0] : choices.length === 1 ? choices[0] : "";
    return key + "|" + (selected || keyOf(value));
  }
  replace(value: string, hit: Hit) {
    if (hit.kind === "money") return zeroMoney(value);
    if (hit.kind === "coordinates") return maskCoordinates(value);
    if (hit.kind === "person") {
      if (hit.form === "given" || hit.form === "patronymic") return personName("", hit.form);
      return personName(this.number("person", this.identity(value, hit)), hit.form);
    }
    const key = hit.kind === "ammunition" ? bkKey(value)
      : hit.kind === "serial" ? keyOf(value.normalize("NFKC")).replace(/\s/gu, "").replace(/[‒−]/gu, "-") : keyOf(value);
    const id = this.number(hit.kind, hit.key ?? key);
    if (hit.kind === "unit" && value.length > 22) return "Навчальний підрозділ ТЕСТ-" + id;
    return labels[hit.kind] + "-" + id;
  }
}

function analyse(text: string, columns: Mark[]) {
  if (standardHeading(text)) return [];
  const people = findPeople(text);
  const hits: Mark[] = [...findCodes(text), ...people, ...findTerms(text)];
  for (const col of columns) {
    if (col.form === "full" && people.some((person) => person.start >= col.start && person.end <= col.end && person.form !== "surname")) continue;
    hits.push(col);
  }
  // The exported workbook title can contain two free-form unit names.
  const title = /^(?:ЗВЕДЕНИЙ +)?БЧС[ :–-]+([^\n\t:]{1,160})(?:\n([^\n\t]{1,160}))?/iu.exec(text);
  if (title && !/^по функціоналу$/iu.test(title[1])) {
    let from = 0;
    for (const name of title.slice(1)) {
      if (!name || /^станом\s/iu.test(name)) break;
      const start = text.indexOf(name, from);
      hits.push({ kind: "unit", start, end: start + name.length, priority: 135 });
      from = start + name.length;
    }
  }
  // The last printed page sometimes contains an unlabelled surname, a login
  // or a local account instead of a complete name.
  for (const match of text.matchAll(/(?:^|[\n\t;])[ ]*(?:(?:виконав(?:ець|ла)?(?: і| та)? )?надрукува(?:в|ла)|виконавець|друкував|(?:виконав|підготував|опрацював) *:)[ :–-]*([\p{L}\p{N}_.’'@-]{2,96})(?= *(?:$|[\n\t;,]|АРМ|ПЕОМ|тел\.))/giu)) {
    const value = match[1];
    const start = match.index + match[0].length - value.length;
    if (!safeWords.has(upper(value)) && !hits.some((h) => h.start <= start && h.end > start))
      hits.push({ kind: "person", start, end: start + value.length, form: "surname", priority: 75 });
  }
  // A single coordinate-like span can overlap several serials in a column.
  // Resolve its category before expanding the list and indexing the values.
  return joinHits(hits).flatMap((hit) => hit.kind === "serial" ? individualSerials(text, hit) : hit);
}

const important = ["crew", "person", "place", "position", "unit", "aircraft", "call", "serial"];
export function anonymize(files: SourceFile[], rules: Rule[], progress?: (done: number) => void): AnonResult {
  const dictionary = new Dictionary();
  const aliases = new Pseudonyms();
  const ammunition: AmmunitionIndex = new Map();
  const rulesMatched = rules.map(() => 0);
  const manual = manualMatches(rules);
  const cache = new Map<string, Mark[]>();
  const prepared = files.map((file, index) => {
    const sheets = file.sheets.map((sheet, sheetIndex) => {
      const meta = file.source?.format === "xlsx" && sheetIndex === file.sheets.length - 1;
      const crew = !meta && file.kind === "table" && sheet.some(crewHeader);
      let columns = columnMatcher(crew);
      const assets = assetMatcher(ammunition);
      const sections = sectionMatcher(file.kind, ammunition);
      const flights = flightMatcher();
      return sheet.map((row): Line => {
        const cells = row.map(natural);
        const offsets: number[] = [];
        let at = 0;
        for (const value of cells) { offsets.push(at); at += value.length + 1; }
        const text = cells.join("\t");
        // A Word paragraph is never a column heading for later paragraphs.
        const paragraph = file.kind !== "table" && cells.length <= 1;
        if (paragraph) columns = columnMatcher();
        // A model or callsign may coincide with a word in a heading.
        // Only explicit user rules apply to the template and total rows.
        if (crew && crewFooter(cells)) {
          columns = columnMatcher(crew);
          return { text, direct: [], fixed: true };
        }
        const header = crew && crewHeader(cells);
        const labels = paragraph || meta ? [] : columns(cells, offsets, header);
        if (header) return { text, direct: [], fixed: true };
        const report = meta ? undefined : sections(text);
        if (!meta) labels.push(...flights(text), ...assets(cells, paragraph));
        const cacheable = !labels.length && !report?.issues.length;
        let direct = cacheable ? cache.get(text) : undefined;
        if (!direct) {
          direct = outsideRanges(analyse(text, labels), report?.issues);
          if (cacheable && cache.size < 40_000) cache.set(text, direct);
          for (const hit of direct) {
            const value = text.slice(hit.start, hit.end);
            if (hit.kind === "person") {
              aliases.register(value, hit);
              if (!["given", "patronymic"].includes(hit.form ?? "")) {
                const { surname } = personParts(value);
                dictionary.add(surname, { ...hit, form: "surname", key: hit.key || personKey(value), priority: 45 });
              }
            }
            if (important.includes(hit.kind)) dictionary.add(value, hit);
          }
        }
        // Index even cached rows in their own report. A model in a flight
        // and the same model in section 7 must use the same kind and key.
        if (report) {
          let i = 0;
          for (const hit of direct) {
            if (hit.kind !== "aircraft" && hit.kind !== "aircraftType") continue;
            while (i < report.regions.length && report.regions[i].end <= hit.start) i++;
            const region = report.regions[i];
            if (region && hit.start >= region.start && hit.end <= region.end)
              region.index.aircraft(text.slice(hit.start, hit.end), hit);
          }
        }
        return { text, direct, report };
      });
    });
    progress?.(index + 1);
    return sheets;
  });
  let changes = 0;
  const outputs = prepared.map((sheets, index): MaskedFile => {
    const counts: MaskedFile["counts"] = {};
    const original = files[index];
    const edits: Change[] = [];
    const clean = sheets.map((sheet, s) => sheet.map(({ text, direct, report, fixed }, r) => {
      const expenses = report?.regions.flatMap((area) => area.index.lookup(text, area)) ?? [];
      const found = fixed || standardHeading(text) ? manual(text) : [...direct, ...expenses, ...dictionary.lookup(text), ...manual(text)];
      const hits = joinHits([...outsideRanges(found, report?.issues), ...(report?.issues ?? [])]);
      const row = original.sheets[s][r];
      if (!hits.length) return row;
      const result = row.slice();
      const firstInRow = edits.length;
      let col = 0, base = 0, normalized = natural(row[0] ?? "");
      for (const mark of hits) {
        const hit: Mark = mark.kind === "order" && mark.rule === undefined ? orderSpan(text, mark) : mark;
        const first = edits.length;
        let firstPiece = true;
        for (const part of text.slice(hit.start, hit.end).matchAll(/[^\n\t]+/gu)) {
          const piece = hit.issue === undefined ? part[0].trim() : part[0];
          if (!piece.trim()) continue;
          const from = hit.start + part.index + (hit.issue === undefined ? part[0].length - part[0].trimStart().length : 0);
          while (from >= base + normalized.length) {
            base += normalized.length + 1;
            if (++col >= row.length) throw new Error("Не вдалося визначити клітинку.");
            normalized = natural(row[col]);
          }
          const replacement = hit.issue === undefined ? aliases.replace(piece, hit) : firstPiece ? hit.issue : "";
          firstPiece = false;
          const pieces = piece.match(/\S+/gu)!;
          const words = replacement.match(/\S+/gu) ?? [];
          // Keep spaces and separate character styles between the surname,
          // given name and patronymic whenever their token counts correspond.
          const split = pieces.length === words.length && pieces.length > 1 && (hit.kind === "person" || hit.kind === "coordinates");
          let cursor = from - base;
          for (let i = 0; i < (split ? pieces.length : 1); i++) {
            const value = split ? pieces[i] : piece;
            const target = split ? words[i] : replacement;
            const start = normalized.indexOf(value, cursor);
            if (start < 0) throw new Error("Збіг виходить за межі клітинки.");
            cursor = start + value.length;
            if (value === target) continue;
            const originalText = row[col];
            const [a, b] = originalText.length === normalized.length ? [start, cursor]
              : originalOffsets(originalText, start, cursor);
            edits.push({ s, r, c: col, start: a, end: b, text: target });
          }
        }
        if (hit.rule !== undefined) rulesMatched[hit.rule]++;
        // Keeping a selected name must keep all its parts together. It must
        // not affect the same name elsewhere in this file or the batch.
        if (hit.issue === undefined && original.retained?.some((range) => range.s === s && range.r === r && edits.slice(first).some(
          (e) => e.c === range.c && range.start < e.end && range.end > e.start
        ))) {
          edits.length = first;
        }
        if (edits.length > first) {
          const kind = hit.issue ? "issues" : hit.kind;
          const amount = hit.issue ? hit.issue.trim().split("\n").length : 1;
          counts[kind] = (counts[kind] ?? 0) + amount;
          changes += amount;
        }
      }
      for (let i = edits.length - 1; i >= firstInRow; i--) {
        const edit = edits[i];
        const cell = result[edit.c];
        result[edit.c] = cell.slice(0, edit.start) + edit.text + cell.slice(edit.end);
      }
      return result;
    }));
    progress?.(files.length + index + 1);
    return { kind: original.kind, sheets: clean, counts, edits };
  });
  return { files: outputs, changes, rulesMatched };
}

function originalOffsets(raw: string, start: number, end: number) {
  let a = start, b = end;
  for (const m of raw.matchAll(hidden)) {
    if (m.index <= a) a++;
    if (m.index < b) b++;
    else break;
  }
  return [a, b];
}
