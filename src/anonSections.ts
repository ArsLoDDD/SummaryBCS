import { bkMarker } from "./pbdExpenseCheck";
import { ExpenseIndex, type AmmunitionIndex, type ExpenseRange } from "./anonExpenses";
import type { DocKind, Hit } from "./anonTypes";

// Word may store section numbers in numbering.xml or split captions across
// paragraphs. Match the caption itself, including the summary's longer form.
const expenses = /^(?:7[.)]?\s*)?(?:відомості\s+щодо\s+витрат(?:и)?|витрати\s+(?:боєприпасів|інженерних|авіаційних|засобів|БК))(?!\p{L})/iu;
const problems = /^(?:8[.)]?\s*)?проблемні\s+питання(?!\p{L})[ ]*[:.]?/iu;
const subheading = /^(?:8\.[12][.)]?\s*)?на\s+рівні\s+(?:Головнокомандувача\s+ЗС\s+України|Командувача\s+УОС)(?!\p{L})[ ]*[:.]?/iu;
const end = /^(?:(?:9[.)]?\s*)?інші\s+питання|(?:10[.)]?\s*)?загальне\s+кількісно|надруковано\s+один|виконав(?:\s+та)?\s+надрукував|прим\.\s*№)/iu;
const title = /^підсумкове\s+бойове\s+донесення/iu;
const empty = /^(?:[–—-]\s*)?(?:без змін|відсутн[ієя]|немає|не заповнено|питань немає|питання відсутні|0)?[.;\s]*$/iu;
const lead = /^(?:доукомплектування особовим складом|(?:\d+\s*)?(?:РУБАК|РОБАК|рота|взвод|підрозділ)(?:\s+\d+)?)\s*:$/iu;
const numbered = /(?:^|[\s;!?])(\d{1,3})[.)](?=\s+\S)/gu;

export type Issue = Hit & { issue: string };
export type ReportLine = { regions: ExpenseRange[]; issues: Issue[] };

// An explicit consecutive numbered list can also appear in one paragraph.
// Do not split ordinary prose on semicolons, dates, or quantities.
function issueCount(value: string) {
  let last = 0;
  for (const m of value.matchAll(numbered)) {
    const n = Number(m[1]);
    if (n === last + 1) last = n;
  }
  return Math.max(1, last);
}

export function sectionMatcher(kind: DocKind, ammunition: AmmunitionIndex) {
  let section: "body" | "expenses" | "issues" | "end" = "body";
  let index = new ExpenseIndex(ammunition);
  let count = 0;
  let pending = "";
  return (text: string): ReportLine | undefined => {
    const labelsOnly = kind === "br" || kind === "journal" || kind === "act" ||
      (kind === "table" && section === "body" && !pending && !/витрат|проблемні/iu.test(text));
    // A workbook may contain a pasted PBD. Ignore ordinary worksheets
    // until a report heading is actually present.
    if (labelsOnly && !bkMarker.test(text)) return;
    const regions: ExpenseRange[] = [];
    const issues: Issue[] = [];
    for (const part of text.matchAll(/[^\r\n]+/gu)) {
      const line = part[0].trimStart().replace(/[\u00a0\u202f]/gu, " ");
      if (!line) continue;
      const start = part.index + part[0].length - line.length;
      if (labelsOnly) {
        regions.push(index.collect(line, false, start));
        continue;
      }
      const prefix = pending;
      const heading = prefix + line;
      pending = "";
      if (/^(?:[789][.)]?\s*)?(?:проблемні|витрати|відомості\s+щодо|інші)\s*$/iu.test(heading)
        || /^(?:8\.[12][.)]?\s*)?на\s+рівні\s*$/iu.test(heading)) {
        pending = heading.trimEnd() + " ";
        continue;
      }
      if (title.test(line)) {
        section = "body";
        index = new ExpenseIndex(ammunition);
        count = 0;
      }
      // Numbered flights and expense entries can pass 9 and 10, too.
      if (end.test(heading)) {
        section = "end";
        continue;
      }
      const main = problems.exec(heading);
      const sub = subheading.exec(heading);
      if (main || sub && (kind === "pbd" || section === "issues") ||
        kind === "pbd" && section !== "issues" && /^8(?:[.)]\s*$|\.[12][.)]?\s)/u.test(line)) {
        section = "issues";
      } else if (section !== "issues" && (expenses.test(heading) ||
        kind === "pbd" && /^7[.)](?!\d)/u.test(line) && !bkMarker.test(line))) {
        section = "expenses";
      }
      if (section === "issues") {
        const caption = main ?? sub;
        const offset = caption ? Math.max(0, caption[0].length - prefix.length) : 0;
        const detail = line.slice(offset).trim();
        if (!detail || empty.test(detail) || /^(?:8(?:\.[12])?[.)]?|(?:9|10)[.)])$/u.test(detail)) continue;
        // Unit labels and the standard introduction aren't questions.
        const labels = lead.test(detail) ? [] :
          Array.from({ length: kind === "table" ? 1 : issueCount(detail) }, () => "Пункт " + ++count);
        const separator = kind === "table" ? " " : "\n";
        const issue = (caption && labels.length ? separator : "") + labels.join("\n");
        issues.push({ kind: "other", start: start + offset, end: start + line.length, issue });
      } else if (section !== "end") {
        regions.push(index.collect(line, section === "expenses", start));
      }
    }
    return { regions, issues };
  };
}
