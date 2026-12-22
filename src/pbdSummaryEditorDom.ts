import { emphasis, sameStyle, type Emphasis, type Paragraph, type Span } from "./pbdSummaryFormatting";

// Each top-level block represents one line. A placeholder BR has zero length.
// Clipboard and draft content are always inserted as text, never markup.
export function paint(root: HTMLElement, blocks: Paragraph[], previous?: Paragraph[]) {
  const fragment = document.createDocumentFragment();
  for (const [i, p] of blocks.entries()) {
    const prev = previous?.[i];
    if (prev && prev.text === p.text && prev.align === p.align && JSON.stringify(prev.runs) === JSON.stringify(p.runs)) continue;
    const row = document.createElement("div");
    row.style.textAlign = p.align === "both" ? "justify" : p.align ?? "";
    if (!p.text) row.append(document.createElement("br"));
    else if (!p.runs) row.textContent = p.text;
    else for (const run of p.runs) {
      const span = document.createElement("span");
      if (run.bold) span.style.fontWeight = "700";
      if (run.italic) span.style.fontStyle = "italic";
      if (run.underline) span.style.textDecoration = "underline";
      span.textContent = run.text;
      row.append(span);
    }
    const old = root.childNodes[i];
    if (old) old.replaceWith(row);
    else fragment.append(row);
  }
  while (root.childNodes.length > blocks.length) root.lastChild!.remove();
  root.append(fragment);
}

function offsetOf(root: HTMLElement, node: Node, offset: number) {
  const r = document.createRange();
  r.setStart(root, 0);
  r.setEnd(node, offset);
  let row = node;
  while (row !== root && row.parentNode && row.parentNode !== root) row = row.parentNode;
  let breaks = row === root ? Math.min(offset, root.childNodes.length - 1) : 0;
  if (row !== root) while (row.previousSibling) { breaks++; row = row.previousSibling; }
  return r.toString().length + Math.max(0, breaks);
}

export function selectionSpan(root: HTMLElement, range?: AbstractRange): Span | undefined {
  const selection = window.getSelection();
  const r = range ?? (selection?.rangeCount ? selection.getRangeAt(0) : undefined);
  if (!r || !root.contains(r.startContainer) || !root.contains(r.endContainer)) return;
  const from = offsetOf(root, r.startContainer, r.startOffset);
  return { from, to: r.collapsed ? from : offsetOf(root, r.endContainer, r.endOffset) };
}

function locate(root: HTMLElement, offset: number): [Node, number] {
  for (const row of root.childNodes) {
    const length = row.textContent?.length ?? 0;
    if (offset <= length) {
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const size = walker.currentNode.textContent?.length ?? 0;
        if (offset <= size) return [walker.currentNode, offset];
        offset -= size;
      }
      return [row, 0];
    }
    offset -= length + 1;
  }
  return [root, root.childNodes.length];
}

export function selectSpan(root: HTMLElement, span: Span) {
  const r = document.createRange();
  r.setStart(...locate(root, span.from));
  if (span.to !== span.from) r.setEnd(...locate(root, span.to));
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(r);
  if (r.collapsed && r.getBoundingClientRect) {
    const caret = r.getBoundingClientRect(), view = root.getBoundingClientRect();
    if (caret.height && caret.bottom > view.bottom - 5) root.scrollTop += caret.bottom - view.bottom + 10;
    else if (caret.height && caret.top < view.top + 5) root.scrollTop -= view.top - caret.top + 10;
  }
}

export function selectionStyle(blocks: Paragraph[], { from, to }: Span) {
  let offset = 0;
  let selected: Emphasis | undefined;
  let align: Paragraph["align"];
  for (const block of blocks) {
    const end = offset + block.text.length;
    if (end >= from && (offset < to || from === to)) {
      if (!selected) align = block.align ?? "both";
      else if (align !== (block.align ?? "both")) align = undefined;
      const point = from === to ? Math.max(offset, from - 1) : from;
      const runs: NonNullable<Paragraph["runs"]> = block.runs ?? [{ text: block.text }];
      for (const run of runs) {
        if (offset + run.text.length > point && (offset < to || from === to)) {
          if (from === to) return { ...emphasis(run), align };
          if (!selected) selected = emphasis(run);
          else for (const k of ["bold", "italic", "underline"] as const) if (!run[k]) delete selected[k];
        }
        offset += run.text.length;
      }
      if (from === to) break;
    }
    offset = end + 1;
    if (offset > to || (offset === to && from < to)) break;
  }
  return { ...selected, align };
}

export function sameSelectionStyle(a: ReturnType<typeof selectionStyle>, b: ReturnType<typeof selectionStyle>) {
  return a.align === b.align && sameStyle(a, b);
}

// Native replacements (e.g. IME composition or spell check) may arrive
// without a cancelable beforeinput event. Keep offsets anchored at the caret.
export function nativeChange(text: string, next: string, caret: number) {
  let from = 0, to = text.length, end = next.length;
  while (end > caret && to > 0 && text[to - 1] === next[end - 1]) { end--; to--; }
  while (from < to && from < end && text[from] === next[from]) from++;
  if (from && /[\uDC00-\uDFFF]/u.test(text.charAt(from))) from--;
  return { from, to, insert: next.slice(from, end) };
}
