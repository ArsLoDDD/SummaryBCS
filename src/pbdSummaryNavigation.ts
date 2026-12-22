import { comparisonKey, type SummaryIssue } from "./pbdSummaryChecks";
import type { PartResult, SummaryDoc } from "./pbdSummaryModel";

export interface PreviewRequest {
  report: SummaryDoc;
  heading: string;
  until?: string;
  text: string;
  occurrence: number;
}
const normalize = (s: string) => s.trim().replace(/[\u00ad\u200b\ufeff]/gu, "").replace(/\s+/gu, " ");

// The native preview may combine runs, split text between pages, or insert
// list numbering. Match full paragraph text within the selected section only.
export function previewRequest(report: SummaryDoc, part: PartResult, issue?: SummaryIssue): PreviewRequest | undefined {
  const headings = report.lines.filter((line) => line.kind === "heading" || line.kind === "subheading");
  const index = headings.findIndex((line) => line.text.endsWith(part.title) && line.text.startsWith(part.id + (part.id === "2.1" ? " " : ".")));
  if (index < 0) return;
  const rows = part.text.split(/\r\n?|\n/u);
  const at = issue?.targetLine ? issue.targetLine - 1 : -1;
  const text = comparisonKey(rows[at] ?? issue?.line ?? "");
  let occurrence = 0;
  if (text && at > 0) for (let i = 0; i < at; i++) if (comparisonKey(rows[i]) === text) occurrence++;
  return { report, heading: normalize(headings[index].text), until: headings[index + 1]?.text, text, occurrence };
}

export function locatePreviewRow(rows: string[], request: PreviewRequest) {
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
