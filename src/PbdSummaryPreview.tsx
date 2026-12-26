import { invoke } from "@tauri-apps/api/core";
import { LoaderCircle, Minus, Plus, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { SummaryDoc } from "./pbdSummaryModel";
import { locatePreviewRow, type PreviewRequest } from "./pbdSummaryNavigation";
import { notifyTransient } from "./notifications";
import { errorText } from "./usePbdSummaryDraft";
import { alignPbdImprint, pbdPreviewOptions, PbdTextPages } from "./PbdPreviewPages";
import { wordPreviews } from "./wordPreviewQueue";

export function PbdSummaryPreview({ report, native, focus }: { report: SummaryDoc; native: boolean; focus?: PreviewRequest }) {
  const viewport = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(80);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(true);
  const [rendered, setRendered] = useState<SummaryDoc>();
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
        await renderAsync(new Blob([new Uint8Array(bytes)]), staging, staging, pbdPreviewOptions);
        if (disposed || !target.current) return;
        alignPbdImprint(staging);
        const top = viewport.current?.scrollTop ?? 0;
        const left = viewport.current?.scrollLeft ?? 0;
        target.current.replaceChildren(...staging.childNodes);
        if (viewport.current) { viewport.current.scrollTop = top; viewport.current.scrollLeft = left; }
        setError("");
      }).catch((err) => { if (!disposed) setError(errorText(err)); })
        .finally(() => {
          if (disposed) return;
          setBusy(false);
          setRendered(report);
        });
    }, 350);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [report, native, refresh]);

  useEffect(() => {
    // Wait for the requested document, including when the user clicks during
    // a queued DOCX render. A later edit must not scroll the new document.
    if (!focus || focus.report !== report || (native && rendered !== report)) return;
    const area = viewport.current;
    if (!area) return;
    const elements = Array.from(area.querySelectorAll<HTMLElement>(native && !error
      ? ".ps-word article p, .ps-word article tr" : "pre > span"));
    const found = locatePreviewRow(elements.map((el) => el.tagName === "TR"
      ? Array.from(el.children, (cell) => cell.textContent).join("\t") : el.textContent ?? ""), focus);
    const el = elements[found.index];
    if (!el) {
      notifyTransient("warning", "Розділ у перегляді не знайдено. Перевірте текст у редакторі.");
      return;
    }
    if (!found.exact) notifyTransient("warning", "Рядок змінився під час зведення. Показано початок відповідного розділу.");
    el.classList.add("ps-highlight");
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const clear = () => el.classList.remove("ps-highlight");
    const timer = window.setTimeout(clear, 3000);
    return () => { window.clearTimeout(timer); clear(); };
  }, [error, focus, native, rendered, report]);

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
      {(!native || error) && <SummaryTextPages report={report} zoom={zoom} />}
    </div>
  </section>;
}

function SummaryTextPages({ report, zoom }: { report: SummaryDoc; zoom: number }) {
  const imprint = report.lines.findIndex((line) => line.kind === "imprint");
  const rows = report.lines.map((line, i) => (
    <span key={i} style={{ display: "block", textAlign: line.align === "both" ? "justify" : line.align,
      fontWeight: ["unit", "lead", "heading", "subheading"].includes(line.kind) ? "bold" : "normal" }}>
      {line.runs?.map((run, j) => <span key={j} style={{
        fontWeight: run.bold === undefined ? undefined : run.bold ? "bold" : "normal",
        fontStyle: run.italic ? "italic" : undefined, textDecoration: run.underline ? "underline" : undefined,
      }}>{run.text}</span>) ?? (line.text || "\u00a0")}
    </span>
  ));
  return <PbdTextPages fontSize={zoom / 5} pages={imprint < 0 ? [rows, null] : [rows.slice(0, imprint), rows.slice(imprint)]} />;
}
