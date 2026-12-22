export interface BkItem {
  // Half-open UTF-16 ranges in the original line, shared with the anonymizer.
  start: number;
  end: number;
  weightStart?: number;
  weightEnd?: number;
  count?: number;
  labelled: boolean;
}

export interface ExpenseIssue {
  message: string;
  section: "3.3" | "7";
  line: string;
  lineNumber: number;
}

export function bkKey(name: string): string {
  return name.normalize("NFKC").toUpperCase().replace(/[\u00ad\u200b\ufeff]/gu, "").replace(/[«»„“”"‹›]/gu, " ")
    .replace(/[ʼ’]/gu, "'").replace(/[‐‑‒–—−]/gu, "-").replace(/(?<=\d),(?=\d)/gu, ".")
    .trim().replace(/\s+/gu, " ").replace(/\s*([/-])\s*/gu, "$1");
}

const marker = /(?<![\p{L}\d])б(?:\s*[/\\])?\s*к\s*[:=–—]\s*/giu;
export const bkMarker = new RegExp(marker.source, "iu");
const alias = /^БК[-‐‑–—]ТЕСТ[-‐‑–—]\d+$/iu;
const title = /^\s*(?:7[.)]\s*)?(?:Відомості\s+щодо\s+витрат|Витрати\s+боєприпасів)[^:\n]*(?::\s*|$)/iu;
const ordinal = /^\s*(?:\d{1,5}[.)]\s+|\d{1,5}\t+|[•–—-]\s*)?/u;
const mass = /(?:^|:)\s*\d{1,7}(?:[.,]\d{1,4})?\s*(?:[кk]?[гg]|гр|грам(?:и|ів)?)\.?$/iu;
const uncertain = /(?:(?:\s+-\s*|[–—:]\s*)(?:\d{1,7}\s*[.,–—-]\s*\d{1,7}|\?+|—)|\s+(?:\d{1,7}[.,–—-]\d{1,7}|\?+))\s*(?:шт(?:ук[иа]?)?|од(?:иниц[іяь])?)$/iu;
const countAfter = /(?:\s*[-–—×хx,:=(]\s*|\s+(?:у\s+кількості\s+)?)(\d{1,7})\s*(?:шт(?:ук[иа]?)?|од(?:иниц[іяь])?)(?:\.?\))?$/iu;
const countBefore = /^(\d{1,7})\s*(?:шт(?:ук[иа]?)?|од(?:иниц[іяь])?)\.?\s+[-–—]?\s*/iu;
const numericCell = /(?:\t+\s*|\s+[-–—]\s*|\s*[:=×]\s*)(\d{1,7})$/u;
const absent = /^(?:[-–—]|немає|не було|відсутн[іяє]|не застосовувалис[ья]|не використовувалис[ья]|0)$/iu;
const placeholder = /^(?:не заповнено|не вказано|уточнити|[?]+)$/iu;
const malformed = /(?:^|\s)(?:шт|од|штук[иа]?)\.?$|[×=:]\s*$|(?:^|\s)[-–—]\s*[\d?]+$|не заповнено|уточнит[иь]/iu;

function parseEntry(line: string, offset: number, end: number, labelled: boolean, section7: boolean) {
  let body = line.slice(offset, end);
  if (!labelled) body = body.slice(ordinal.exec(body)![0].length);
  const start = end - body.trimStart().length;
  body = body.trim();
  // A table can have a number, a name, a quantity and a free-text remark.
  // A neighbouring cell is never part of the name.
  const tab = body.indexOf("\t");
  if (tab >= 0) {
    const after = body.slice(tab + 1).split("\t", 1)[0];
    body = body.slice(0, /^\s*\d{1,7}\s*(?:шт|од)?[.;]?\s*$/iu.test(after) ? tab + 1 + after.length : tab);
  }
  body = body.replace(/[.;,]+$/u, "").trimEnd();
  if (!body || absent.test(body) || body.length > 512 || placeholder.test(body)) return;
  const part: BkItem = { start, end: start + body.length, labelled };
  const prefix = countBefore.exec(body);
  if (prefix) {
    part.count = Number(prefix[1]);
    part.start += prefix[0].length;
    body = body.slice(prefix[0].length);
  }
  // Either suffix can be last. Keep all offsets relative to the original line.
  function stripWeight() {
    const weight = mass.exec(body);
    if (!weight) return;
    part.weightEnd = part.start + body.length;
    body = body.slice(0, weight.index).trimEnd();
    part.weightStart = part.start + body.length;
    if (body.endsWith(".") && line[part.weightEnd] === ".") part.weightEnd++;
  }
  stripWeight();
  body = body.replace(/\.$/u, "");
  const ambiguous = uncertain.exec(body);
  const amount = ambiguous ?? countAfter.exec(body) ?? numericCell.exec(body);
  if (amount) {
    part.count = Number(amount[1]);
    body = body.slice(0, amount.index).trimEnd();
    if (part.weightStart === undefined) stripWeight();
  }
  part.end = part.start + body.length;
  if (/^[«„“"‹].+[»“”"›]$/u.test(body)) {
    part.start++;
    part.end--;
    body = body.slice(1, -1);
  }
  if (!body || !/[\p{L}\d]/u.test(body) || absent.test(body) || placeholder.test(body)) return;
  // A code or weight is not a quantity. Only a single unqualified label
  // in the detail represents one occurrence. A ledger entry needs a count.
  if (ambiguous || (amount && prefix) || malformed.test(body)) part.count = undefined;
  else if (!section7 && part.count === undefined) part.count = 1;
  return part;
}

export function readBkItems(line: string, section7: boolean, invalid?: () => void): BkItem[] {
  const result: BkItem[] = [];
  const offset = section7 ? title.exec(line)?.[0].length ?? 0 : 0;
  // Never treat the timestamp, serial, aircraft or event prefix as part
  // of the name. A decimal comma and the comma before a count stay intact.
  for (const clause of line.slice(offset).matchAll(/(?:[^;,]|(?<=\d),(?=\d)|,(?=\s*\d+\s*(?:шт|од)))+/giu)) {
    const start = offset + clause.index;
    const labels = [...clause[0].matchAll(marker)];
    if (!labels.length && (section7 || /^\s*(?:\d{1,5}[.)]\s+)?[«“"]?БК[-‐‑–—]ТЕСТ[-‐‑–—]\d+/iu.test(clause[0]))) {
      const entry = parseEntry(line, start, start + clause[0].length, false, section7);
      if (entry && (section7 || alias.test(line.slice(entry.start, entry.end)))) result.push(entry);
    }
    for (const [i, label] of labels.entries()) {
      const from = start + label.index + label[0].length;
      const to = start + (labels[i + 1]?.index ?? clause[0].length);
      const entry = parseEntry(line, from, to, true, section7);
      if (entry) result.push(entry);
      else if (invalid && !absent.test(line.slice(from, to).trim().replace(/[.;]+$/u, ""))) invalid();
    }
  }
  return result;
}

export function expenseWeightRanges(text: string) {
  const ranges: { from: number; to: number }[] = [];
  for (const row of text.matchAll(/[^\r\n]+/gu)) {
    for (const item of readBkItems(row[0], false)) {
      if (item.weightStart !== undefined && item.weightEnd !== undefined) {
        ranges.push({ from: row.index + item.weightStart, to: row.index + item.weightEnd });
      }
    }
  }
  return ranges;
}

export function cleanExpenseNames(text: string): string {
  let out = "", start = 0;
  for (const { from, to } of expenseWeightRanges(text)) {
    out += text.slice(start, from);
    start = to;
  }
  return out + text.slice(start);
}

type Entry = Omit<ExpenseIssue, "message"> & { name: string; count?: number };

function add(items: Map<string, Entry>, key: string, entry: Entry) {
  const prior = items.get(key);
  if (!prior) items.set(key, entry);
  else if (entry.count === undefined) items.set(key, entry);
  else if (prior.count !== undefined) prior.count += entry.count;
}

function issue({ line, lineNumber, section }: Omit<ExpenseIssue, "message">, message: string): ExpenseIssue {
  return { section, line, lineNumber, message };
}

// Reconcile each source independently before checking the combined report.
// Other item types in section 7 cannot establish how many BKs were used.
export function checkExpenses(detail: string, ledger: string): ExpenseIssue[] {
  const details = new Map<string, Entry>();
  const totals = new Map<string, Entry>();
  const issues: ExpenseIssue[] = [];
  for (const section of ["3.3", "7"] as const) {
    const section7 = section === "7";
    const rows = (section7 ? ledger : detail).split(/\r\n?|\n/u);
    for (const [i, line] of rows.entries()) {
      const location = { section, line, lineNumber: i + 1 };
      let incomplete = false;
      const entries = readBkItems(line, section7, () => { incomplete = true; });
      if (incomplete) issues.push(issue(location, "Не вдалося розпізнати назву БК. Звірте запис вручну."));
      for (const part of entries) {
        const name = line.slice(part.start, part.end);
        const key = bkKey(name);
        if (section7 && !part.labelled && !alias.test(key) && !details.has(key)) continue;
        add(section7 ? totals : details, key, { ...location, name, count: part.count });
      }
    }
  }
  for (const [key, record] of details) {
    const total = totals.get(key);
    if (!total && record.count === 0) continue;
    const target = record.count === undefined ? record : total;
    if (target && target.count === undefined) {
      issues.push(issue(target, "Уточніть кількість БК «" + target.name + "» у п. " + target.section + "."));
    } else if (!total) {
      issues.push(issue(record, "БК «" + record.name + "» є у п. 3.3 (" + record.count + " шт.), у п. 7 запису немає."));
    } else if (record.count !== total.count) {
      issues.push(issue(total, "БК «" + record.name + "» у п. 3.3 — " + record.count + " шт., у п. 7 — " + total.count + " шт."));
    }
  }
  for (const [key, total] of totals) {
    if (details.has(key) || total.count === 0) continue;
    const amount = total.count === undefined ? " (кількість не розпізнано)" : " (" + total.count + " шт.)";
    issues.push(issue(total, "БК «" + total.name + "» є у п. 7" + amount + ", у п. 3.3 запису немає."));
  }
  return issues;
}
