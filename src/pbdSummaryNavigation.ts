import { comparisonKey, type SummaryIssue } from "./pbdSummaryChecks";
import type { PartResult, SummaryDoc, SummaryHeader } from "./pbdSummaryModel";

export interface PreviewRequest {
  report: SummaryDoc;
  heading: string;
  until?: string;
  text: string;
  occurrence: number;
  direct?: boolean;
}
const normalize = (s: string) => s.trim().replace(/[\u00ad\u200b\ufeff]/gu, "").replace(/\s+/gu, " ");

// The native preview may combine runs, split text between pages, or insert
// list numbering. Match full paragraph text within the selected section only.
export function previewRequest(report: SummaryDoc, part: PartResult, issue?: SummaryIssue): PreviewRequest | undefined {
  const headings = report.lines.filter((line) => line.kind === "heading" || line.kind === "subheading");
  const index = headings.findIndex((line) => line.text.endsWith(part.title) && line.text.startsWith(part.id + (part.id === "2.1" ? " " : ".")));
  if (index < 0) return;
  const rows = part.text.split(/\r\n?|\n/u);
  const at = issue?.targetLine ? issue.targetLine - 1 : !issue && part.warning ? rows.findIndex((line) => line.trim()) : -1;
  const text = comparisonKey(rows[at] ?? issue?.line ?? "");
  let occurrence = 0;
  if (text && at > 0) for (let i = 0; i < at; i++) if (comparisonKey(rows[i]) === text) occurrence++;
  return { report, heading: normalize(headings[index].text), until: headings[index + 1]?.text, text, occurrence };
}

// Word stores the imprint as one paragraph with soft breaks. Missing
// signatures can be entirely blank, so use the adjacent role paragraph.
const compact = (s: string) => normalize(s).replace(/\s/gu, "");
export function summaryFieldRequest(report: SummaryDoc, key: keyof SummaryHeader): PreviewRequest | undefined {
  const kind = key === "recipient" ? "recipient" : ["workstation", "author", "fileNumber", "reference"].includes(key)
    ? "imprint" : /^(commander|chief)/u.test(key) ? "position" : "title";
  const index = key.startsWith("chief") ? 1 : 0;
  const line = report.lines.filter((row) => row.kind === kind)[index];
  if (!line) return;
  const before = report.lines.slice(0, report.lines.indexOf(line));
  const occurrence = before.filter((entry) => compact(entry.text) === compact(line.text)).length;
  return { report, heading: line.text, text: "", occurrence, direct: true };
}

export function locatePreviewRow(rows: string[], request: PreviewRequest) {
  if (request.direct) {
    const target = compact(request.heading);
    let skip = request.occurrence;
    const index = rows.findIndex((row) => compact(row) === target && skip-- === 0);
    return { index, exact: index >= 0 };
  }
  const heading = rows.findIndex((row) => normalize(row) === request.heading);
  if (heading < 0 || !request.text) return { index: heading, exact: heading >= 0 && !request.text };
  let skip = request.occurrence;
  for (let i = heading + 1; i < rows.length; i++) {
    if (request.until && normalize(rows[i]) === normalize(request.until)) break;
    if (comparisonKey(rows[i]) === request.text) {
      if (!skip) return { index: i, exact: true };
      skip--;
    }
  }
  return { index: heading, exact: false };
}
