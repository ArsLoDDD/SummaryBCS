import { invoke } from "@tauri-apps/api/core";
import { LoaderCircle, Minus, Plus, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { SummaryDoc } from "./pbdSummaryModel";
import { errorText } from "./usePbdSummaryDraft";
import { wordPreviews } from "./wordPreviewQueue";

export function PbdSummaryPreview({ report, native }: { report: SummaryDoc; native: boolean }) {
  const viewport = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(80);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    if (!native) return;
    let disposed = false;
    const timer = window.setTimeout(() => {
      setBusy(true);
      void wordPreviews.enqueue(async () => {
        if (disposed) return;
        const bytes = await invoke<number[]>("pbd_summary_render", { document: report });
        if (disposed) return;
        const { renderAsync } = await import("docx-preview");
        const staging = document.createElement("div");
        if (disposed) return;
        await renderAsync(new Blob([new Uint8Array(bytes)]), staging, staging, {
          inWrapper: true, breakPages: true, renderHeaders: true, renderFooters: true, renderAltChunks: false, useBase64URL: true,
        });
        if (disposed || !target.current) return;
        const top = viewport.current?.scrollTop ?? 0;
        const left = viewport.current?.scrollLeft ?? 0;
        target.current.replaceChildren(...staging.childNodes);
        if (viewport.current) { viewport.current.scrollTop = top; viewport.current.scrollLeft = left; }
        setError("");
      }).catch((err) => { if (!disposed) setError(errorText(err)); })
        .finally(() => { if (!disposed) setBusy(false); });
    }, 350);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [report, native, refresh]);

  return <section className="ps-preview" aria-label="Перегляд зведеного ПБД">
    <div className="ps-row ps-preview-actions"><strong>Перегляд документа</strong>
      {busy && native && <LoaderCircle size={15} className="spin" />}
      <div className="ps-spacer" />
      <button className="crew-button icon" aria-label="Оновити перегляд" onClick={() => setRefresh(refresh + 1)}><RefreshCw size={15}/></button>
      <button className="crew-button icon" aria-label="Зменшити масштаб" disabled={zoom <= 40} onClick={() => setZoom(zoom - 10)}><Minus size={15}/></button>
      <output>{zoom}%</output>
      <button className="crew-button icon" aria-label="Збільшити масштаб" disabled={zoom >= 150} onClick={() => setZoom(zoom + 10)}><Plus size={15}/></button>
    </div>
    {error && <p className="ps-warning">Не вдалося оновити Word-перегляд. {error}</p>}
    <div className="ps-paper" ref={viewport}>
      <div hidden={!!error || !native} className="ps-word" ref={target} style={{ zoom: zoom / 100 } as CSSProperties} />
      {(!native || error) && <pre style={{ fontSize: zoom / 5 }}>{report.lines.map((l) => l.text).join("\n")}</pre>}
    </div>
  </section>;
}
