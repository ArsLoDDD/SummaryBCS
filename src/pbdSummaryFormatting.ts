import { activityResultStart } from "./pbdSummarySections";

export type Alignment = "left" | "center" | "right" | "both";
export type Emphasis = Partial<Record<"bold" | "italic" | "underline", boolean>>;
export type Span = { from: number; to: number };
type Mark = Span & Emphasis;
export type Paragraph = { text: string; align?: Alignment; runs?: (Emphasis & { text: string })[] };
// Draft offsets use UTF-16, just like DOM Range. Never store HTML or a second copy of the report.
export interface TextFormat { marks: Mark[]; align: Record<number, Alignment> }
export interface EditedText { text: string; format?: TextFormat }
export const emptyFormat: TextFormat = { marks: [], align: {} };

const properties = ["bold", "italic", "underline"] as const;
const map = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const boundary = (text: string, pos: number) => !/[\uDC00-\uDFFF]/u.test(text.charAt(pos));
export function validFormat(text: string, value: unknown): value is TextFormat {
  if (!map(value) || !Array.isArray(value.marks) || !map(value.align) || value.marks.length > 100000) return false;
  const lines = text.split(/\r\n?|\n/u).length;
  if (!Object.entries(value.align).every(([k, v]) => /^(0|[1-9]\d*)$/u.test(k) && Number(k) < lines
    && (v === "left" || v === "center" || v === "right" || v === "both"))) return false;
  let end = 0;
  for (const m of value.marks) {
    if (!map(m) || typeof m.from !== "number" || typeof m.to !== "number"
      || !Number.isInteger(m.from) || !Number.isInteger(m.to) || m.from < end || m.to <= m.from || m.to > text.length
      || !boundary(text, m.from) || !boundary(text, m.to)
      || !properties.some((p) => typeof m[p] === "boolean")
      || !Object.entries(m).every(([k, v]) => k === "from" || k === "to"
        || (properties.some((p) => p === k) && typeof v === "boolean"))) return false;
    end = m.to;
  }
  return true;
}

export function emphasis(m?: Emphasis): Emphasis {
  const style: Emphasis = {};
  for (const p of properties) if (m?.[p] !== undefined) style[p] = m[p];
  return style;
}
export function sameStyle(a: Emphasis, b: Emphasis) {
  return properties.every((p) => a[p] === b[p]);
}
function push(marks: Mark[], from: number, to: number, style: Emphasis) {
  if (to <= from || !properties.some((p) => style[p] !== undefined)) return;
  const last = marks.at(-1);
  if (last?.to === from && sameStyle(last, style)) last.to = to;
  else marks.push({ from, to, ...emphasis(style) });
}
function compact(marks: Mark[], align: TextFormat["align"]) {
  return marks.length || Object.keys(align).length ? { marks, align } : undefined;
}

export function applyStyle(format: TextFormat | undefined, { from, to }: Span, patch: Emphasis | null) {
  if (from === to) return format;
  const marks: Mark[] = [];
  let pos = from;
  for (const m of format?.marks ?? []) {
    if (m.from < from) push(marks, m.from, Math.min(m.to, from), m);
    if (m.to <= from) continue;
    if (patch) {
      push(marks, pos, Math.min(m.from, to), patch);
      if (m.from < to) push(marks, Math.max(m.from, from), Math.min(m.to, to), { ...m, ...patch });
    }
    pos = Math.min(to, m.to);
    if (m.to > to) push(marks, Math.max(m.from, to), m.to, m);
  }
  if (patch) push(marks, pos, to, patch);
  return compact(marks, format?.align ?? {});
}

const lineAt = (s: string, offset: number) => s.slice(0, offset).split("\n").length - 1;
export function applyAlignment(value: EditedText, { from, to }: Span, alignment?: Alignment) {
  const align = { ...value.format?.align };
  const last = lineAt(value.text, Math.max(from, to - 1));
  for (let i = lineAt(value.text, from); i <= last; i++) {
    if (alignment) align[i] = alignment;
    else delete align[i];
  }
  return compact(value.format?.marks ?? [], align);
}

export function replaceText({ text, format }: EditedText, { from, to }: Span, insert: string, typing?: Emphasis): EditedText {
  const next = text.slice(0, from) + insert + text.slice(to);
  if (!format && !typing) return { text: next };
  const { marks: old, align: previous } = format ?? emptyFormat;
  const marks: Mark[] = [];
  const pos = from === to && from && text[from - 1] !== "\n" ? from - 1 : from;
  const inherited = old.find((m) => m.from <= pos && pos < m.to);
  const shift = insert.length - (to - from);
  for (const m of old) if (m.from < from) push(marks, m.from, Math.min(m.to, from), m);
  if (insert) push(marks, from, from + insert.length, { ...inherited, ...typing });
  for (const m of old) if (m.to > to) push(marks, Math.max(to, m.from) + shift, m.to + shift, m);

  const first = lineAt(text, from);
  const last = lineAt(text, to);
  const added = insert.split("\n").length - 1;
  const align: TextFormat["align"] = {};
  for (const [key, v] of Object.entries(previous)) {
    const i = Number(key);
    if (i < first) align[i] = v;
    if (i > last) align[i + first + added - last] = v;
  }
  const keptNext = first < last && text[to - 1] === "\n"
    && (insert.endsWith("\n") || (!insert && (!from || text[from - 1] === "\n")));
  const base = previous[first];
  if (base && next) for (let i = first; i <= first + added - Number(keptNext); i++) align[i] = base;
  if (keptNext && previous[last]) align[first + added] = previous[last];
  return { text: next, format: compact(marks, align) };
}

// Apply the template first. An explicit false in a manual edit can undo its emphasis.
export function paragraphs(id: string, { text, format = emptyFormat }: EditedText): Paragraph[] {
  let offset = 0, cursor = 0;
  return text.split(/\r\n?|\n/u).map((line, index) => {
    const start = offset;
    offset += line.length;
    offset += text.startsWith("\r\n", offset) ? 2 : 1;
    const paragraph: Paragraph = { text: line };
    const align = format.align[index];
    if (align) paragraph.align = align;
    const result = id === "3.3" ? activityResultStart(line) : undefined;
    const runs: NonNullable<Paragraph["runs"]> = [];
    let pos = 0;
    while (pos < line.length) {
      while (format.marks[cursor]?.to <= start + pos) cursor++;
      const mark = format.marks[cursor];
      const active = mark?.from <= start + pos;
      const end = Math.min(line.length, mark ? (active ? mark.to : mark.from) - start : Infinity,
        result !== undefined && result > pos ? result : Infinity);
      const style: Emphasis = result !== undefined && pos >= result ? { bold: true } : {};
      if (active) Object.assign(style, emphasis(mark));
      const last = runs.at(-1);
      if (last && sameStyle(last, style)) last.text += line.slice(pos, end);
      else runs.push({ text: line.slice(pos, end), ...style });
      pos = end;
    }
    if (runs.length > 1 || (runs[0] && !sameStyle(runs[0], {}))) paragraph.runs = runs;
    return paragraph;
  });
}

export function sliceParagraph(p: Paragraph, from: number, to = p.text.length, prefix = ""): Paragraph {
  const part: Paragraph = { text: prefix + p.text.slice(from, to) };
  if (p.align) part.align = p.align;
  if (p.runs) {
    const runs: NonNullable<Paragraph["runs"]> = prefix ? [{ text: prefix }] : [];
    let at = 0;
    for (const run of p.runs) {
      const start = Math.max(at, from), end = Math.min(to, at + run.text.length);
      if (start < end) runs.push({ ...run, text: p.text.slice(start, end) });
      at += run.text.length;
    }
    if (runs.some((r) => !sameStyle(r, {}))) part.runs = runs;
  }
  return part;
}
