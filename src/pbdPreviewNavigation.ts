import { pbdTemplateParagraphs, type buildPbdPreview, type PbdIssueTarget } from "./pbdModel";
import template from "./pbdTemplate.json";
import { pbdHeadingNumber } from "./pbdSummaryParse";

type EditorPreview = ReturnType<typeof buildPbdPreview>;

const key = (text: string) => text.trim().replace(/^[-–]/u, "").replace(/[\s\u00ad\u200b\ufeff]/gu, "");

// Index the actual template rather than the localized wording of validation
// messages. A field may share a paragraph with other fields, or span many rows.
export function locatePbdPreviewRow(rows: string[], preview: EditorPreview, issue: PbdIssueTarget | { section: string }) {
  if ("section" in issue) return rows.findIndex((text) => pbdHeadingNumber(text) === issue.section);
  let paragraph = template.paragraphs.findIndex((text) => text.includes("{{" + issue.field + "}}"));
  if (paragraph < 0) return -1;
  const paragraphs = pbdTemplateParagraphs(preview.document);
  const event = issue.eventId ? preview.eventRows.get(issue.eventId) : undefined;
  let row = (event ?? 0) + (issue.row ?? 0);
  // Empty events may be omitted from the document altogether. Highlight the
  // event caption instead of incorrectly attributing an error to another event.
  if (issue.eventId && (event === undefined || !key(preview.document.blocks.period_events[row]?.text ?? ""))) {
    paragraph--;
    row = 0;
  }
  const target = key(paragraphs[paragraph].split("\n")[row] ?? "");
  if (!target) return -1;
  // Repeated placeholder text, identical shifts, or duplicate event lines must
  // resolve to their own occurrence, even if they are on different pages.
  let occurrence = 0;
  for (let i = 0; i <= paragraph; i++) {
    const lines = paragraphs[i].split("\n");
    for (const line of i < paragraph ? lines : lines.slice(0, row)) if (key(line) === target) occurrence++;
  }
  return rows.findIndex((line) => key(line) === target && occurrence-- === 0);
}
