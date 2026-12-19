import { useEditorScroll, type EditorScrollMemory } from "./useEditorScroll";
import { wordPreviews } from "./wordPreviewQueue";
import { journalDocument, type JournalSheet } from "./journalSheet";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FileText, LoaderCircle, Minus, Plus, RefreshCw } from "lucide-react";
import { notifyTransient } from "./notifications";
import type { ManualParagraphEdit } from "./brModel";

const ZOOM = [50, 60, 70, 80, 90, 100, 110, 125, 150];
const message = (failure: unknown) => typeof failure === "string" ? failure : failure instanceof Error ? failure.message : "Не вдалося оновити документ.";

function formatBrPreview(root: HTMLElement) {
  for (const row of root.querySelectorAll<HTMLParagraphElement>("p.manual-docx_brformbody, p.manual-docx_brformsignature")) {
    // docx-preview sets the run size, but bases empty lines and the paragraph's minimum height on the parent font.
    const size = row.querySelector<HTMLSpanElement>(":scope > span")?.style.fontSize;
    if (size) row.style.fontSize = size;
    if (!row.classList.contains("manual-docx_brformsignature")) continue;
    const tabs = row.querySelectorAll<HTMLSpanElement>(".manual-docx-tab-stop");
    if (tabs.length !== 1) continue;
    // Preserve each run's formatting. Keep the tab attached for docx-preview's delayed measurements,
    // but let CSS position the name in points, independently of the zoom at measurement time.
    const tab = tabs[0];
    const rank = document.createElement("span");
    const name = document.createElement("span");
    const range = document.createRange();
    range.selectNodeContents(row);
    range.setEndBefore(tab);
    rank.append(range.cloneContents());
    range.selectNodeContents(row);
    range.setStartAfter(tab);
    name.append(range.cloneContents());
    tab.hidden = true;
    row.replaceChildren(rank, tab, name);
    row.classList.add("manual-signature-row");
  }
}

const noTemplate: number[] = [];
const noEdits: ManualParagraphEdit[] = [];

/** Read-only Word canvas. Template/edits are inputs; this component never saves data. */
export default function ManualDocumentPreview({ template = noTemplate, edits = noEdits, active, native, documentId, plainText = "", journalSheet, scrollMemory }: {
  scrollMemory?: EditorScrollMemory;
  template?: number[]; edits?: ManualParagraphEdit[]; journalSheet?: JournalSheet; active: boolean; native: boolean; documentId: string; plainText?: string;
}) {
  const [zoom, setZoom] = useState(80);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const [localScroll] = useState<EditorScrollMemory>(() => new Map());
  const { bindings, element: viewportRef, restore } = useEditorScroll(scrollMemory ?? localScroll, "preview-" + documentId);
  const generation = useRef(0);
  const shownId = useRef("");
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const direction = event.deltaY > 0 ? -1 : 1;
      setZoom((value) => ZOOM[Math.max(0, Math.min(ZOOM.length - 1, ZOOM.indexOf(value) + direction))]);
    };
    viewport.addEventListener("wheel", onWheel, { passive: false });
    return () => viewport.removeEventListener("wheel", onWheel);
  }, [viewportRef]);
  useEffect(() => {
    const current = ++generation.current;
    if (shownId.current !== documentId) {
      contentRef.current?.replaceChildren();
      shownId.current = documentId;
    }
    if (!active || !native || (!template.length && !journalSheet)) {
      if (!active) contentRef.current?.replaceChildren();
      setBusy(false);
      return;
    }
    let disposed = false;
    const timer = window.setTimeout(() => {
      setBusy(true);
      void wordPreviews.enqueue(async () => {
        if (disposed || generation.current !== current) return;
        const bytes = await (journalSheet ? invoke<number[]>("journal_render_day", { sheet: journalDocument(journalSheet) }) : invoke<number[]>("manual_document_render", { template, edits }));
        if (disposed || generation.current !== current) return;
        const { renderAsync } = await import("docx-preview");
        if (disposed || generation.current !== current) return;
        const staging = document.createElement("div");
        await renderAsync(new Blob([new Uint8Array(bytes)]), staging, staging, {
          className: "manual-docx", inWrapper: true, breakPages: true, renderHeaders: true,
          renderFooters: true, renderAltChunks: false, useBase64URL: true, experimental: true,
        });
        if (disposed || generation.current !== current || !contentRef.current) return;
        formatBrPreview(staging);
        contentRef.current.replaceChildren(...staging.childNodes);
        restore();
        setStale(false);
      }).catch((failure: unknown) => {
        if (disposed || generation.current !== current) return;
        setStale(true);
        notifyTransient("error", `Перегляд Word не оновлено: ${message(failure)}`);
      }).finally(() => { if (!disposed && generation.current === current) setBusy(false); });
    }, 300);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [template, edits, active, native, documentId, attempt, journalSheet, restore]);
  const stepZoom = (direction: -1 | 1) => setZoom((value) => ZOOM[Math.max(0, Math.min(ZOOM.length - 1, ZOOM.indexOf(value) + direction))]);
  return <section className="manual-preview-panel" aria-label="Перегляд Word">
    <header><span><FileText size={16} />Word{busy && <LoaderCircle className="spin" size={15} aria-label="Оновлення перегляду" />}{stale && <small role="status">Перегляд не оновлено</small>}</span>
      <div className="manual-preview-actions"><button type="button" className="crew-button icon" aria-label="Оновити перегляд Word" disabled={!native || !active || busy} onClick={() => setAttempt((value) => value + 1)}><RefreshCw size={15} /></button>
        <button type="button" className="crew-button icon" aria-label="Зменшити масштаб Word" disabled={zoom === ZOOM[0]} onClick={() => stepZoom(-1)}><Minus size={15} /></button><output aria-label="Масштаб Word">{zoom}%</output>
        <button type="button" className="crew-button icon" aria-label="Збільшити масштаб Word" disabled={zoom === ZOOM[ZOOM.length - 1]} onClick={() => stepZoom(1)}><Plus size={15} /></button></div>
    </header>
    <div className="manual-preview-viewport" ref={bindings.ref} onScroll={(event) => {
      if (active && (!native || contentRef.current?.hasChildNodes())) bindings.onScroll(event);
    }}>
      {native ? <div className="manual-word-preview" ref={contentRef} style={{ zoom: zoom / 100 } as CSSProperties} onClick={(event) => { if ((event.target as HTMLElement).closest("a")) event.preventDefault(); }} />
        : <div className="manual-text-preview"><p>Текстовий перегляд</p><pre>{plainText}</pre></div>}
    </div>
  </section>;
}
