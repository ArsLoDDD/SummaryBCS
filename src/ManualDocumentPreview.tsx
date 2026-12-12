import { useEffect, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FileText, LoaderCircle, Minus, Plus, RefreshCw } from "lucide-react";
import { notifyTransient } from "./notifications";
import type { ManualParagraphEdit } from "./brModel";

const ZOOM = [50, 60, 70, 80, 90, 100, 110, 125, 150];
const message = (failure: unknown) => typeof failure === "string" ? failure : failure instanceof Error ? failure.message : "Не вдалося оновити документ.";

/** Read-only Word canvas. Template/edits are inputs; this component never saves data. */
export default function ManualDocumentPreview({ template, edits, active, native, documentId, plainText = "" }: {
  template: number[]; edits: ManualParagraphEdit[]; active: boolean; native: boolean; documentId: string; plainText?: string;
}) {
  const [zoom, setZoom] = useState(80);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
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
  }, []);
  useEffect(() => {
    const current = ++generation.current;
    if (shownId.current !== documentId) {
      contentRef.current?.replaceChildren();
      shownId.current = documentId;
      if (viewportRef.current) { viewportRef.current.scrollTop = 0; viewportRef.current.scrollLeft = 0; }
    }
    if (!active || !native || !template.length) { setBusy(false); return; }
    let disposed = false;
    const timer = window.setTimeout(() => {
      setBusy(true);
      void invoke<number[]>("manual_document_render", { template, edits }).then(async (bytes) => {
        if (disposed || generation.current !== current) return;
        const { renderAsync } = await import("docx-preview");
        if (disposed || generation.current !== current) return;
        const staging = document.createElement("div");
        await renderAsync(new Blob([new Uint8Array(bytes)]), staging, staging, {
          className: "manual-docx", inWrapper: true, breakPages: true, renderHeaders: true,
          renderFooters: true, renderAltChunks: false, useBase64URL: true, experimental: true,
        });
        if (disposed || generation.current !== current || !contentRef.current) return;
        const viewport = viewportRef.current;
        const top = viewport?.scrollTop ?? 0; const left = viewport?.scrollLeft ?? 0;
        contentRef.current.replaceChildren(...staging.childNodes);
        if (viewport) { viewport.scrollTop = top; viewport.scrollLeft = left; }
        setStale(false);
      }).catch((failure: unknown) => {
        if (disposed || generation.current !== current) return;
        setStale(true);
        notifyTransient("error", `Перегляд Word не оновлено: ${message(failure)}`);
      }).finally(() => { if (!disposed && generation.current === current) setBusy(false); });
    }, 300);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [template, edits, active, native, documentId, attempt]);
  const stepZoom = (direction: -1 | 1) => setZoom((value) => ZOOM[Math.max(0, Math.min(ZOOM.length - 1, ZOOM.indexOf(value) + direction))]);
  return <section className="manual-preview-panel" aria-label="Перегляд Word">
    <header><span><FileText size={16} />Word{busy && <LoaderCircle className="spin" size={15} aria-label="Оновлення перегляду" />}{stale && <small role="status">Перегляд не оновлено</small>}</span>
      <div className="manual-preview-actions"><button type="button" className="crew-button icon" aria-label="Оновити перегляд Word" disabled={!native || !active || busy} onClick={() => setAttempt((value) => value + 1)}><RefreshCw size={15} /></button>
        <button type="button" className="crew-button icon" aria-label="Зменшити масштаб Word" disabled={zoom === ZOOM[0]} onClick={() => stepZoom(-1)}><Minus size={15} /></button><output aria-label="Масштаб Word">{zoom}%</output>
        <button type="button" className="crew-button icon" aria-label="Збільшити масштаб Word" disabled={zoom === ZOOM[ZOOM.length - 1]} onClick={() => stepZoom(1)}><Plus size={15} /></button></div>
    </header>
    <div className="manual-preview-viewport" ref={viewportRef}>
      {native ? <div className="manual-word-preview" ref={contentRef} style={{ zoom: zoom / 100 } as CSSProperties} onClick={(event) => { if ((event.target as HTMLElement).closest("a")) event.preventDefault(); }} />
        : <div className="manual-text-preview"><p>Текстовий перегляд</p><pre>{plainText}</pre></div>}
    </div>
  </section>;
}
