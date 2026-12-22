import template from "./pbdTemplate.json";
import type { MergedSection } from "./pbdSummarySections";

const compact = (s: string) => s.trim().replace(/\s+/gu, " ");
const lines = (text: string) => text.split(/\r\n?|\n/u).filter((line) => line.trim()).map((line) =>
  line.includes("\t") ? line : line.trim());
const expenseIntro = /^(?:відомості\s+щодо\s+витрат|витрати)\s+боєприпасів,\s*інженерних\s+та\s+авіаційних\s+засобів\s+ураження\s*(?::\s*|$)/iu;
const noExpense = /^[-–—]?\s*(?:не (?:застосовували|використовували)(?:ся|сь)|(?:витрати )?відсутні|(?:витрат )?(?:немає|не було)|0)[.;]?$/iu;

/** The editable introduction is emitted by summaryDocument. Each actual entry
 * belongs to its source even when another source reports the same quantity. */
export function mergeExpenses(parts: string[]): MergedSection {
  const entries: string[] = [];
  let incomplete = false;
  for (const part of parts) {
    const rows = lines(part);
    if (rows.length) rows[0] = rows[0].replace(expenseIntro, "");
    const body = rows.filter(Boolean).join("\n");
    if (!body || /^(?:не заповнено[.;]?|[-–—])$/iu.test(body)) incomplete = true;
    else if (!noExpense.test(compact(body))) entries.push(body);
  }
  const text = entries.join("\n");
  if (incomplete) return { text, warning: "У пункті 7 бракує даних про витрати принаймні одного підрозділу." };
  return { text: text || (parts.length ? "Відсутні" : "") };
}

const issueHeadings = ["", ...template.paragraphs.filter((line) => /^8\.[12]\./u.test(line))];
const headingKeys = issueHeadings.map((caption) => caption.toLocaleLowerCase("uk-UA"));
const placeholder = (line: string) => /^Пункт [1-9]\d*$/u.test(compact(line));
const noIssues = /^[-–—]?\s*(?:(?:проблемні питання )?відсутні|(?:проблемних питань )?немає|без змін)[.;]?$/iu;

// The importer places the two standard Word subheadings inside section 8.
// A numbered question beginning with 8.1 or 8.2 is not itself a heading.
function issueGroups(part: string) {
  const groups: string[][] = issueHeadings.map(() => []);
  let group = 0;
  for (const line of lines(part)) {
    const key = compact(line).replace(/^(8\.[12]) /u, "$1. ").replace(/[.:]$/u, "").toLocaleLowerCase("uk-UA");
    const index = headingKeys.indexOf(key);
    if (index > 0) group = index;
    else groups[group].push(line);
  }
  return groups;
}

export function mergeIssues(parts: string[]): MergedSection {
  const sources = parts.map(issueGroups);
  // In anonymized documents the placeholders can be before or after the
  // empty form headings. Keep the order of sources, not their local numbers.
  const anonymous = sources.every((source) => source.every((group) => group.every(placeholder)));
  const headings = anonymous ? [""] : issueHeadings;
  const result: string[] = [];
  let item = 0;
  let generalDefault = "";
  for (const [i, heading] of headings.entries()) {
    const entries: string[] = [];
    const seen = new Set<string>();
    let defaultNote = "";
    for (const source of sources) {
      const rows = anonymous ? source.flat() : source[i];
      if (rows.length === 1 && noIssues.test(compact(rows[0]))) {
        defaultNote ||= rows[0];
        continue;
      }
      // Repeated details in a numbered list or under different captions may
      // have distinct meanings. Only collapse standalone, plain-text issues.
      const structured = rows.some((row) => /^(?:\d+[.)]|[а-яіїєґ]\))|:\s*$|\t/iu.test(row));
      for (const row of rows) {
        if (placeholder(row)) {
          entries.push("Пункт " + ++item);
          continue;
        }
        if (!structured && !/\d/u.test(row)) {
          const key = compact(row);
          if (seen.has(key)) continue;
          seen.add(key);
        }
        entries.push(row);
      }
    }
    if (!heading) generalDefault = defaultNote;
    else if (!entries.length && defaultNote) entries.push(defaultNote);
    if (entries.length) {
      if (heading) result.push(heading);
      for (const entry of entries) result.push(entry);
    }
  }
  const text = result.join("\n") || generalDefault;
  if (item) return { text, warning: "У пункті 8 питання знеособлено. Визначити повтори за номерами неможливо. Збережено всі пункти." };
  return { text };
}
