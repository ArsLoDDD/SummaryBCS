import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTransientNotification } from "./notifications";
import { invoke } from "@tauri-apps/api/core";
import { type DragDropEvent, getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open, save } from "@tauri-apps/plugin-dialog";
import { ArrowDown, ArrowUp, Download, FilePlus2, GripVertical, LoaderCircle, Minus, Plus, Trash2, X } from "lucide-react";
import { displayCrewDate } from "./crewRegister";
import { SharedFlightPlanTable } from "./SharedFlightPlanTable";
import { moveUnit } from "./model";
import { nativeFileDropAction } from "./summaryFiles";
import { registerWorkspaceFlush } from "./workspaceClose";
import { flightPlanMergeRequest, flightPlanSummaryFileName, importFlightPlanBatch, projectMergedFlightPlan, restoreFlightPlanPreview, type FlightPlanPreview, type FlightPlanSummaryMode } from "./flightPlanSummaryModel";
import "./crewRegister.css";
import "./sharedCrewRegister.css";
import "./flightPlanSummary.css";

const ZOOM = [35, 40, 50, 60, 70, 80, 90, 100, 110, 125];
const XLSX = [{ name: "Excel — повний план польотів", extensions: ["xlsx"] }];
function nativeAvailable() { return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window; }
function messageFrom(value: unknown) { return typeof value === "string" ? value : value instanceof Error ? value.message : "Не вдалося виконати дію."; }

function useNativeDrop(active: boolean, handler: (event: DragDropEvent) => void) {
  const current = useRef(handler);
  current.current = handler;
  useEffect(() => {
    if (!active || !nativeAvailable()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void getCurrentWebviewWindow().onDragDropEvent((event) => current.current(event.payload))
      .then((unlisten) => { if (disposed) unlisten(); else stop = unlisten; }).catch(() => undefined);
    return () => { disposed = true; stop?.(); };
  }, [active]);
}

export default function FlightPlanSummary({ active = true }: { active?: boolean }) {
  const [preview, setPreview] = useState<FlightPlanPreview | null>(null);
  const [mode, setMode] = useState<FlightPlanSummaryMode>("battalion");
  const [battalionName, setBattalionName] = useState("");
  const [zoom, setZoom] = useState(50);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  useTransientNotification(notice ? notice.error ? "error" : "success" : null, notice?.text, notice);
  const busyRef = useRef(false);
  const pending = useRef<Promise<void> | null>(null);
  const draggedIndex = useRef<number | null>(null);
  const native = nativeAvailable();
  const document = useMemo(() => preview ? projectMergedFlightPlan(preview, mode, battalionName) : null, [preview, mode, battalionName]);
  const zoomIndex = ZOOM.indexOf(zoom);

  const run = useCallback((action: () => Promise<void>) => {
    if (busyRef.current) return pending.current;
    busyRef.current = true; setBusy(true); setNotice(null);
    const operation = Promise.resolve().then(action);
    pending.current = operation;
    const release = () => { busyRef.current = false; setBusy(false); if (pending.current === operation) pending.current = null; };
    void operation.then(release, (error: unknown) => { release(); setNotice({ error: true, text: messageFrom(error) }); });
    return operation;
  }, []);

  useEffect(() => registerWorkspaceFlush(async () => { await pending.current; }), []);

  const addPaths = (paths: string[]) => run(async () => {
    const next = await importFlightPlanBatch(preview, paths, (allPaths) => invoke("flight_preview_documents", { paths: allPaths }));
    setPreview(next);
  });
  function chooseFiles() {
    void run(async () => {
      const selected = await open({ multiple: true, directory: false, title: "Оберіть повні плани польотів підрозділів за одну дату", filters: XLSX });
      if (!selected) return;
      const next = await importFlightPlanBatch(preview, Array.isArray(selected) ? selected : [selected], (paths) => invoke("flight_preview_documents", { paths }));
      setPreview(next);
    });
  }
  useNativeDrop(active, (event) => {
    const action = nativeFileDropAction(event, busyRef.current, draggedIndex.current !== null);
    setDragging(action.dragging);
    if (action.paths) void addPaths(action.paths);
  });
  function reorder(from: number, to: number) {
    if (busyRef.current) return;
    setPreview((current) => current ? { ...current, units: moveUnit(current.units, from, to) } : null);
    setNotice(null);
  }
  function removeUnit(id: string) {
    if (!preview) return;
    void run(async () => {
      const paths = preview.units.filter((unit) => unit.id !== id).map((unit) => unit.path);
      setPreview(paths.length ? restoreFlightPlanPreview(await invoke("flight_preview_documents", { paths })) : null);
    });
  }
  function exportPlan() {
    if (!preview) return;
    void run(async () => {
      const outputPath = await save({ title: "Зберегти зведений план польотів", filters: XLSX, defaultPath: flightPlanSummaryFileName(preview, mode, battalionName) });
      if (!outputPath) return;
      const request = flightPlanMergeRequest(preview, outputPath, mode, battalionName);
      const saved = await invoke<string>("flight_merge_documents", { request });
      setNotice({ error: false, text: `Файл збережено: ${saved}` });
    });
  }

  return <section className={`crew-register flight-plan-summary${dragging ? " dragging" : ""}`} aria-label="Зведення повних планів польотів">
    <header className="crew-register-header"><h2>Зведення планів польотів</h2>
      {preview && <span className="crew-register-status">{displayCrewDate(preview.reportDate)} · Підрозділів: {preview.units.length} · Екіпажів: {document?.rows.length ?? 0}</span>}
      {busy && <span className="crew-register-working" role="status"><LoaderCircle className="spin" size={16} />Обробка…</span>}
    </header>
    <div className="flight-summary-toolbar">
      <button className="crew-button" disabled={busy || !native} title={!native ? "Імпорт доступний у встановленій програмі." : undefined} onClick={chooseFiles}><FilePlus2 size={16} />Додати XLSX</button>
      <button className="crew-button primary" disabled={busy || !native || !preview || (mode === "battalion" && !battalionName.trim())} onClick={exportPlan}><Download size={16} />Експорт зведення</button>
      <button className="crew-button icon" aria-label="Очистити список планів" title="Очистити список планів" disabled={busy || !preview} onClick={() => { setPreview(null); setNotice(null); }}><Trash2 size={16} /></button>
      <div className="crew-register-zoom" aria-label="Масштаб зведеного плану">
        <button className="crew-button icon" aria-label="Зменшити масштаб плану" disabled={zoomIndex <= 0} onClick={() => setZoom(ZOOM[zoomIndex - 1])}><Minus size={16} /></button>
        <output>{zoom}%</output>
        <button className="crew-button icon" aria-label="Збільшити масштаб плану" disabled={zoomIndex >= ZOOM.length - 1} onClick={() => setZoom(ZOOM[zoomIndex + 1])}><Plus size={16} /></button>
      </div>
    </div>
    <div className="flight-summary-options">
      <label className="report-option flight-summary-grouping"><input type="checkbox" checked={mode === "companies"} disabled={busy}
        onChange={(event) => { setMode(event.target.checked ? "companies" : "battalion"); setNotice(null); }} />По підрозділах</label>
      {mode === "battalion" && <label className="flight-summary-battalion"><span>Коротка назва батальйону</span><input aria-label="Коротка назва батальйону" value={battalionName} disabled={busy} onChange={(event) => { setBattalionName(event.target.value); setNotice(null); }} placeholder="Назва батальйону без роти" /></label>}
      <p>{mode === "companies" ? "Зберігаються назви підрозділів із редактора та всі 14 колонок. Порядок задається нижче." : "Суцільний план: у колонці «Підрозділ» — назва батальйону (назва підрозділу з редактора). Інші дані залишаються без змін."}</p>
    </div>
    {preview && <details className="flight-summary-files" open><summary>Підрозділи у зведенні · {preview.units.length}</summary>
      <ol>{preview.units.map((unit, index) => <li key={unit.id} draggable={!busy} onDragStart={() => { draggedIndex.current = index; }} onDragEnd={() => { draggedIndex.current = null; }}
        onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); if (draggedIndex.current !== null) reorder(draggedIndex.current, index); draggedIndex.current = null; }}>
        <GripVertical className="flight-summary-drag-handle" size={17} aria-hidden="true" /><span className="flight-summary-file-number">{index + 1}</span>
        <span className="flight-summary-file-name"><strong>{unit.unitName}</strong><small title={unit.path}>{unit.fileName} · Екіпажів: {unit.rows.length}</small></span>
        <button className="crew-button icon" aria-label={`Перемістити ${unit.unitName} вище`} disabled={busy || index === 0} onClick={() => reorder(index, index - 1)}><ArrowUp size={15} /></button>
        <button className="crew-button icon" aria-label={`Перемістити ${unit.unitName} нижче`} disabled={busy || index === preview.units.length - 1} onClick={() => reorder(index, index + 1)}><ArrowDown size={15} /></button>
        <button className="crew-button icon" aria-label={`Прибрати план ${unit.unitName}`} disabled={busy} onClick={() => removeUnit(unit.id)}><X size={15} /></button>
      </li>)}</ol>
    </details>}
    <div className="crew-register-table-area">{document ? <SharedFlightPlanTable document={document} zoom={zoom} />
      : <div className="crew-register-empty">{dragging ? "Відпустіть плани польотів тут." : "Додайте або перетягніть повні XLSX-плани підрозділів за одну дату. Погода, маршрут, район, склад, забезпечення й час переносяться без скорочення колонок."}</div>}</div>
  </section>;
}
