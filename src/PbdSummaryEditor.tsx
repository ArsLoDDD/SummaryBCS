import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, Italic, Redo2, RemoveFormatting, Underline, Undo2 } from "lucide-react";
import { notifyTransient } from "./notifications";
import { paragraphKind } from "./pbdSummaryModel";
import { applyAlignment, applyStyle, paragraphs, replaceText, sliceParagraph, type EditedText, type Span, type Emphasis, type Paragraph } from "./pbdSummaryFormatting";
import { nativeChange, paint, sameSelectionStyle, selectionSpan, selectionStyle, selectSpan } from "./pbdSummaryEditorDom";

const actions = [
  ["bold", "Жирний", Bold, "B"], ["italic", "Курсив", Italic, "I"], ["underline", "Підкреслення", Underline, "U"],
  ["left", "Вирівняти ліворуч", AlignLeft], ["center", "По центру", AlignCenter],
  ["right", "Вирівняти праворуч", AlignRight], ["both", "За шириною", AlignJustify],
  ["clear", "Повернути форматування шаблону", RemoveFormatting],
  ["undo", "Скасувати дію", Undo2, "Z"], ["redo", "Повторити дію", Redo2, "Shift+Z"],
] as const;
type Action = typeof actions[number][0];
type Snapshot = EditedText & { span: Span };
interface Props extends EditedText {
  id: string; label: string; disabled: boolean; extra?: boolean; units: string[];
  change: (next: EditedText) => void;
}

// Mirror the Word template in the editing field so that a toggle can turn
// an inherited style off. Only the user's overrides are stored in the draft.
function templateRange(id: string, line: string, kind: string, labels: Set<string>, tableHeader: boolean) {
  const text = line.trim();
  const colon = line.indexOf(":") + 1;
  const range = (from = 0, to = line.length, extra: Emphasis = {}) => ({ from, to, style: { bold: true, ...extra } });
  if (kind === "lead") return range(0, id === "2" && colon ? colon : line.length, id === "2.2" ? { underline: true } : {});
  if (kind === "unit" || tableHeader || id === "2.1") return range();
  if (kind !== "body") return;
  if (id === "2.2" && labels.has(line.slice(0, colon))) return range(0, colon);
  if (id === "2.2" && text.startsWith("На підставі бойового наказу ")) return range();
  if (id === "3.2" && /^Противник не проводив наступальні дії[.;]*$/u.test(text)) return range();
  if (id === "3.2" && /^Противник за поточну добу не здійснював обстріли[.;]*$/u.test(text)) return range(0, line.length, { italic: true });
  if (id === "6.1" && text.startsWith("Загальні втрати особового складу ")) return range();
  if (id === "6.2" && /^[ВУ]сього:/u.test(text)) return range(0, line.includes("з них") ? line.indexOf("з них") : line.length);
  if ((id === "3.3" && /^(Зі|Із|З) стартової позиції «/u.test(text)) || (id === "2.2" && /^[- –—]*[сС]тартова позиція /u.test(text))) {
    const quoted = (id === "2.2" ? /[-–—]\s*(«[^»]*»)/u : /(«[^»]*»)/u).exec(line);
    if (quoted) return range(quoted.index + quoted[0].indexOf("«"), quoted.index + quoted[0].length);
  }
}

function styledBlocks(id: string, value: EditedText, units: string[]) {
  const labels = new Set(units.map((u) => u + ":"));
  let inTable = false;
  return paragraphs(id, value).map((p, i) => {
    const kind = paragraphKind(id, p.text, i, labels);
    const inherited = templateRange(id, p.text, kind, labels, kind === "row" && !inTable);
    inTable = kind === "row";
    if (inTable) p.align ??= "center";
    if (inherited && p.text) {
      const { from, to, style } = inherited;
      const runs = (part: Paragraph) => part.runs ?? (part.text ? [{ text: part.text }] : []);
      p.runs = [
        ...runs(sliceParagraph(p, 0, from)),
        ...runs(sliceParagraph(p, from, to)).map((r) => ({ ...style, ...r })),
        ...runs(sliceParagraph(p, to)),
      ];
    }
    return p;
  });
}

export function PbdSummaryEditor({ id, label, text, format, disabled, extra, units, change }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const value = useMemo(() => ({ text, format }), [text, format]);
  const blocks = useMemo(() => styledBlocks(id, value, units), [id, value, units]);
  const previous = useRef<Paragraph[]>();
  const cursor = useRef<Span>({ from: 0, to: 0 });
  const nextSelection = useRef<Span>();
  const typing = useRef<Emphasis>();
  const history = useRef({ undo: [] as Snapshot[], redo: [] as Snapshot[], time: 0, at: -1 });
  const [tools, setTools] = useState(() => ({ ...selectionStyle(blocks, cursor.current), undo: false, redo: false }));
  const limit = extra ? 200_000 : 2_000_000;

  const selection = useCallback(() => {
    const current = selectionSpan(root.current!);
    if (current && (current.from !== cursor.current.from || current.to !== cursor.current.to)) {
      typing.current = undefined;
      history.current.time = 0;
      cursor.current = current;
    }
    return cursor.current;
  }, []);
  const refresh = useCallback(() => {
    const style = { ...selectionStyle(blocks, selection()), ...typing.current,
      undo: !!history.current.undo.length, redo: !!history.current.redo.length };
    setTools((old) => sameSelectionStyle(old, style) && old.undo === style.undo && old.redo === style.redo ? old : style);
  }, [blocks, selection]);
  useLayoutEffect(() => {
    const el = root.current!;
    if (!nextSelection.current && previous.current) {
      history.current = { undo: [], redo: [], at: -1, time: 0 };
      cursor.current = { from: 0, to: 0 };
      typing.current = undefined;
    }
    paint(el, blocks, previous.current);
    previous.current = blocks;
    if (nextSelection.current) {
      cursor.current = nextSelection.current;
      nextSelection.current = undefined;
      selectSpan(el, cursor.current);
    }
    refresh();
  }, [blocks, refresh]);
  useEffect(() => {
    const read = () => { if (document.activeElement === root.current) refresh(); };
    document.addEventListener("selectionchange", read);
    return () => document.removeEventListener("selectionchange", read);
  }, [refresh]);

  function commit(next: EditedText, span: Span, group = false) {
    const h = history.current;
    const now = Date.now();
    const before = cursor.current;
    if (!group || now - h.time > 850 || before.from !== h.at || before.to !== before.from) {
      h.undo.push({ ...value, span: before });
      const cap = Math.min(60, Math.max(3, Math.floor(8_000_000 / Math.max(1, text.length))));
      if (h.undo.length > cap) h.undo.splice(0, h.undo.length - cap);
    }
    h.time = group ? now : 0;
    h.at = span.from;
    h.redo = [];
    nextSelection.current = span;
    change(next);
  }

  function insert(raw: string, span = selection(), group = false) {
    if (disabled) return;
    const replacement = raw.replace(/\r\n?/gu, "\n").replace(/[^\P{Cc}\n\t]/gu, "");
    const next = replaceText(value, span, replacement, typing.current);
    if (next.text.length > limit || (next.text === text && next.format === format)) {
      if (next.text.length > limit) notifyTransient("warning", "Текст завеликий. Максимум " + limit.toLocaleString("uk") + " символів.");
      paint(root.current!, blocks);
      selectSpan(root.current!, cursor.current);
      return;
    }
    const at = span.from + replacement.length;
    commit(next, { from: at, to: at }, group);
  }

  function command(key: Action) {
    if (disabled) return;
    const el = root.current!;
    const span = selection();
    if (document.activeElement !== el) {
      el.focus({ preventScroll: true });
      selectSpan(el, span);
    }
    const h = history.current;
    h.time = 0;
    if (key === "undo" || key === "redo") {
      const step = h[key].pop();
      if (!step) return;
      h[key === "undo" ? "redo" : "undo"].push({ ...value, span });
      typing.current = undefined;
      nextSelection.current = step.span;
      change(step);
      return;
    }
    if (key === "bold" || key === "italic" || key === "underline") {
      const active = { ...selectionStyle(blocks, span), ...typing.current };
      const patch = { [key]: !active[key] };
      if (span.from === span.to) {
        typing.current = { ...typing.current, ...patch };
        refresh();
      } else commit({ text, format: applyStyle(format, span, patch) }, span);
      return;
    }
    if (key === "clear") {
      typing.current = undefined;
      const range = span.from === span.to ? {
        from: text.slice(0, span.from).lastIndexOf("\n") + 1,
        to: text.indexOf("\n", span.from) < 0 ? text.length : text.indexOf("\n", span.from),
      } : span;
      const reset = applyStyle(applyAlignment(value, span), range, null);
      if (format) commit({ text, format: reset }, span);
      else refresh();
    } else commit({ text, format: applyAlignment(value, span, key) }, span);
  }

  function shortcut(e: KeyboardEvent) {
    if ((!e.ctrlKey && !e.metaKey) || e.altKey || e.nativeEvent.isComposing) return;
    const key = e.code || "Key" + e.key.toUpperCase();
    const action: Action | undefined = key === "KeyZ" ? e.shiftKey ? "redo" : "undo" : key === "KeyY" ? "redo"
      : key === "KeyB" ? "bold" : key === "KeyI" ? "italic" : key === "KeyU" ? "underline" : undefined;
    if (action) { e.preventDefault(); command(action); }
  }

  // A native handler exposes inputType and targetRanges on both WebKit and WebView2.
  useLayoutEffect(() => {
    const el = root.current!;
    const before = (e: InputEvent) => {
      if (!e.cancelable || e.isComposing) return;
      const type = e.inputType;
      const commands: Partial<Record<string, Action>> = { historyUndo: "undo", historyRedo: "redo",
        formatBold: "bold", formatItalic: "italic", formatUnderline: "underline" };
      const action = commands[type];
      if (action) { e.preventDefault(); command(action); return; }
      const span = selection();
      const target = e.getTargetRanges?.()[0];
      const range = target ? selectionSpan(el, target) ?? span : span;
      if (type === "insertLineBreak" || type === "insertParagraph") {
        e.preventDefault();
        insert("\n", range);
      } else if (type === "insertText" && e.data !== null) {
        e.preventDefault();
        insert(e.data, range, true);
      } else if (type.startsWith("delete") && range.from !== range.to) {
        e.preventDefault();
        insert("", range);
      } else if (type.startsWith("format") || type === "insertFromDrop") e.preventDefault();
    };
    el.addEventListener("beforeinput", before);
    return () => el.removeEventListener("beforeinput", before);
  });

  function readNative() {
    const el = root.current!;
    const raw = Array.from(el.childNodes, (r) => r.textContent ?? "").join("\n");
    const { from, to, insert: delta } = nativeChange(text, raw, selectionSpan(el)?.to ?? raw.length);
    previous.current = undefined;
    insert(delta, { from, to });
  }

  return <div className="ps-format">
    <div className="ps-format-tools" role="group" aria-label={"Форматування · " + label}
      onMouseDown={(e) => e.preventDefault()}>
      {actions.map(([key, title, Icon, hotkey]) =>
        <button key={key} type="button" title={title + (hotkey ? " (Ctrl/⌘+" + hotkey + ")" : "")} aria-label={title}
          disabled={disabled || ((key === "undo" || key === "redo") && !tools[key])} onClick={() => command(key)}
          aria-pressed={key === "clear" || key === "undo" || key === "redo" ? undefined
            : key === "bold" || key === "italic" || key === "underline" ? !!tools[key] : tools.align === key}>
          <Icon size={15} />
        </button>)}
    </div>
    <div ref={root} role="textbox" aria-multiline="true" aria-label={label} aria-disabled={disabled}
      data-empty={!text} data-placeholder={extra ? "Текст після відомостей підрозділів" : "Введіть текст розділу"}
      contentEditable={!disabled} className={extra ? "ps-extra" : "ps-text"} onKeyDown={shortcut}
      onInput={(e) => { if (!(e.nativeEvent as InputEvent).isComposing) readNative(); }}
      onCompositionEnd={readNative}
      onPaste={(e) => {
        e.preventDefault();
        const plain = e.clipboardData.getData("text/plain");
        if (plain) insert(plain);
      }}
      onDrop={(e) => e.preventDefault()} onDragStart={(e) => e.preventDefault()} />
  </div>;
}
