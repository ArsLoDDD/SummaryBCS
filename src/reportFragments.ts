import { editDocumentText, missingFields, restoreDocumentFill, type FieldText } from "./documentTextFields";

export interface ReportFragment extends FieldText {
  offset: number;
  label: string;
}

const invalid = () => new Error("Некоректні фрагменти документа. Дані не змінено.");

export function restoreReportFragments(value: unknown, text: string, limit: number): ReportFragment[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 100 || text.length > limit) throw invalid();
  const result: ReportFragment[] = [];
  let end = 0;
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)
      || Object.keys(item).some((key) => !["label", "offset", "text", "fill"].includes(key))) throw invalid();
    const { label, offset, text: part, fill } = item;
    if (typeof label !== "string" || !label.trim() || label.length > 250 || /[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(label)
      || typeof part !== "string" || !part.trim() || /[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(part.replace(/[\r\n\t]/gu, ""))
      || !Number.isSafeInteger(offset) || offset < end || !text.startsWith(part, offset)) throw invalid();
    result.push({ offset, label, text: part, ...(fill === undefined ? {} : { fill: restoreDocumentFill(fill, part, limit) }) });
    end = offset + part.length;
  }
  return result.length ? result : undefined;
}

export function writeReportFragment(
  text: string, fragments: ReportFragment[] | undefined, fragment: FieldText, label: string, index?: number,
): { text: string; fragments: ReportFragment[] } {
  const current = restoreReportFragments(fragments, text, Number.MAX_SAFE_INTEGER) ?? [];
  if (index !== undefined && (!Number.isSafeInteger(index) || !current[index])) throw invalid();
  if (index === undefined && current.length >= 100) throw new Error("У цьому полі вже є 100 фрагментів.");
  const previous = index === undefined ? undefined : current[index];
  const prefix = previous ? text.slice(0, previous.offset) : text + (text && !text.endsWith("\n") ? "\n" : "");
  const suffix = previous ? text.slice(previous.offset + previous.text.length) : "";
  const next = prefix + fragment.text + suffix;
  const replacement = { text: fragment.text, fill: fragment.fill, label, offset: prefix.length };
  const [checked] = restoreReportFragments([replacement], next, Number.MAX_SAFE_INTEGER)!;
  const at = index ?? current.length;
  current[at] = checked;
  for (let i = at + 1; i < current.length; i++) current[i].offset += next.length - text.length;
  return { text: next, fragments: current };
}

// Textareas turn CRLF into LF across the whole document, even on a single keystroke.
function normalizeLines(value: string) {
  if (!value.includes("\r")) return { text: value, raw: (i: number) => i, normalized: (i: number) => i };
  const raw = [0], normalized = [0];
  for (let i = 0; i < value.length;) {
    i += value.startsWith("\r\n", i) ? 2 : 1;
    normalized[i] = raw.length;
    raw.push(i);
  }
  return { text: value.replace(/\r\n?/gu, "\n"), raw: (i: number) => raw[i], normalized: (i: number) => normalized[i] };
}

export function editReportFragments(
  before: string, after: string, fragments?: ReportFragment[], limit = Number.MAX_SAFE_INTEGER,
): ReportFragment[] | undefined {
  if (!fragments?.length) return undefined;
  if (before === after) return fragments;
  const old = normalizeLines(before), next = normalizeLines(after);
  const length = Math.min(old.text.length, next.text.length);
  let start = 0, suffix = 0;
  while (start < length && old.text[start] === next.text[start]) start++;
  while (suffix < length - start && old.text.at(-suffix - 1) === next.text.at(-suffix - 1)) suffix++;
  const end = old.text.length - suffix;
  const delta = next.text.length - old.text.length;
  const result: ReportFragment[] = [];
  for (const part of fragments) {
    // Never look up a fragment by its contents. Two identical entries may have different fields.
    const a = old.normalized(part.offset), b = old.normalized(part.offset + part.text.length);
    if (a === undefined || b === undefined || !before.startsWith(part.text, part.offset)) continue;
    const touched = a < end && b > start;
    if (touched && (start < a || end > b || !part.fill)) continue;
    const left = a >= end ? a + delta : a;
    const right = b <= start ? b : b + delta;
    const offset = next.raw(left);
    const text = after.slice(offset, next.raw(right));
    if (!text.trim()) continue;
    if (!part.fill || part.text === text) {
      result.push({ ...part, offset, text });
      continue;
    }
    try {
      let fields = part.fill;
      if (touched) {
        const value = next.text.slice(left, right);
        const edited = editDocumentText(part, value, limit);
        // A typed marker must not replace literal text or introduce a new unfilled field.
        if (!edited.fill || edited.text !== value || missingFields(edited.fill).length) continue;
        fields = edited.fill;
      }
      const endings = text.match(/\r\n?|\n/gu) ?? [];
      let line = 0;
      const pattern = fields.pattern.replace(/\r\n?|\n/gu, () => endings[line++] ?? "\n");
      const fill = restoreDocumentFill({ ...fields, pattern }, text, limit);
      result.push({ ...part, offset, text, fill });
    } catch {
      // Preserve literal text if the new template exceeds the limit or cannot reproduce the edit.
    }
  }
  return result.length ? result : undefined;
}
