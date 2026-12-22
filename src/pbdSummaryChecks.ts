import { checkExpenses, cleanExpenseNames } from "./pbdExpenseCheck";
import { dailyRange } from "./pbdCompanyActivity";
import { normalizePbdPosition } from "./pbdStripCaptions";
import { dateMismatches, type DateMismatch } from "./pbdSummarySections";
import type { PartResult, SummarySource } from "./pbdSummaryModel";

export interface SummaryIssue {
  section: string;
  unit?: string;
  message: string;
  line: string;
  lineNumber: number;
  targetLine?: number;
}

export function comparisonKey(line: string) {
  return normalizePbdPosition(cleanExpenseNames(line)).replace(/[\u00ad\u200b\ufeff]/gu, "")
    .trim().replace(/^\d+[.)]\s+/u, "").replace(/\s+/gu, " ");
}

// Match a displayed row to the source even when Word supplied list numbering
// and the summary re-ordered groups. Retain the original text for inspection.
function dateKey(line: string, unit = "") {
  const key = comparisonKey(line);
  const range = dailyRange.exec(key);
  if (!range || !/^[ВУ] період /iu.test(key) || !/було проведено\s*:/iu.test(key)) return key;
  // eventGroup moves the company into a separate paragraph underneath the
  // period. The visible caption can therefore represent several sources.
  const suffix = key.slice(range.index + range[0].length).trim();
  const end = suffix.search(/було проведено/iu);
  const owner = suffix.slice(0, end).trim();
  const parent = unit && (owner === unit || owner.startsWith(unit + " ")) ? owner.slice(unit.length).trim() : owner;
  return ["event", range[1].replaceAll(" ", ""), range[2].replaceAll(" ", ""), parent].join(" ");
}
export function dateChecks(text: string, date: string, source: DateMismatch[], manual: boolean): SummaryIssue[] {
  const current = dateMismatches(text, date, "");
  const available = new Map<string, number[]>();
  const matched = new Set<number>();
  for (const [i, row] of current.entries()) {
    const key = dateKey(row.line);
    const indexes = available.get(key) ?? [];
    indexes.push(i);
    available.set(key, indexes);
  }
  const result: SummaryIssue[] = [];
  for (const row of source) {
    const key = dateKey(row.line, row.unit);
    const choices = available.get(key);
    const i = key.startsWith("event ") ? choices?.[0] : choices?.shift();
    if (i !== undefined) matched.add(i);
    if (i !== undefined || !manual) result.push({ ...row, section: "3.3", targetLine: i === undefined ? undefined : current[i].lineNumber });
  }
  for (const [i, row] of current.entries()) {
    if (!matched.has(i)) result.push({ ...row, section: "3.3", targetLine: row.lineNumber });
  }
  return result;
}

// Keep the two levels separate. Opposite discrepancies in two source reports
// can cancel in the aggregate, and an edit in the summary never edits a source.
export function expenseChecks(sources: SummarySource[], activity: PartResult, expenses: PartResult) {
  const sourceIssues: SummaryIssue[] = sources.flatMap(({ unit, sections }) =>
    checkExpenses(sections["3.3"] ?? "", sections["7"] ?? "").map((issue) => ({ ...issue, unit })));
  const combined = checkExpenses(activity.text, expenses.text);
  const current = combined.map((issue) => ({ ...issue, targetLine: issue.lineNumber }));
  const summary = current.length ? "Звірте БК у п. 3.3 і 7. Розбіжностей у зведенні — " + current.length + "."
    : "У зведенні розбіжностей за розпізнаними БК не виявлено.";
  const original = sourceIssues.length ? "Розбіжностей у вихідних ПБД — " + sourceIssues.length + "." : "";
  const details = [...sourceIssues];
  const byReport = new Map<string, SummaryIssue | null>();
  for (const issue of sourceIssues) {
    const key = issue.section + "/" + issue.message;
    byReport.set(key, byReport.has(key) ? null : issue);
  }
  for (const item of current) {
    const same = byReport.get(item.section + "/" + item.message);
    if (same && comparisonKey(same.line) === comparisonKey(item.line)) {
      same.targetLine = item.lineNumber;
    } else details.push(item);
  }
  return { details, summary, warning: details.length ? [summary, original].filter(Boolean).join(" ") : "" };
}
