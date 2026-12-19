import { archiveDocument } from "./editorArchive";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { Download, LoaderCircle, Minus, Plus } from "lucide-react";
import { useTransientNotification } from "./notifications";
import { useEditorScroll, type EditorScrollMemory } from "./useEditorScroll";
import { SharedFlightPlanTable } from "./SharedFlightPlanTable";
import { crewFlightData, flightPlanDate, flightPlanExportName, flightPlanIssues, projectFlightPlan, type FlightPlanDocument } from "./flightPlan";
import { EditorDialog } from "./EditorDialog";
import { FlightWeatherFields } from "./FlightWeatherFields";
import { flightWeatherIssues, formatFlightWeather } from "./flightWeather";
import {
  crewDocumentHasData, crewExportName, displayCrewDate,
  restoreCrewDocument, type CrewDocument,
} from "./crewRegister";
import type { SharedEditorBridge } from "./editorShared";
import { registerWorkspaceFlush } from "./workspaceClose";
import "./sharedCrewRegister.css";

const ZOOM_STEPS = [35, 40, 50, 60, 70, 80, 90, 100, 110, 125];
type LegacyResult = { document: CrewDocument | null; error?: string };

function subscribeToPlanDate(refresh: () => void) {
  const timer = window.setInterval(refresh, 30_000);
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}

function nativeAvailable(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function messageFrom(error: unknown): string {
  return typeof error === "string" ? error : error instanceof Error ? error.message : "Не вдалося виконати дію.";
}

export async function readPreviousCrewRegister(load: () => Promise<string | null>): Promise<LegacyResult> {
  try {
    const payload = await load();
    if (!payload) return { document: null };
    const restored = restoreCrewDocument(JSON.parse(payload));
    return { document: crewDocumentHasData(restored) ? restored : null };
  } catch (error: unknown) {
    return { document: null, error: messageFrom(error) };
  }
}

/** Tracks the whole dialog/write operation so native close can wait without saving any draft. */
export function trackCrewExport(pending: { current: Promise<void> | null }, action: () => Promise<void>): Promise<void> {
  if (pending.current) return pending.current;
  const operation = Promise.resolve().then(action);
  pending.current = operation;
  const clear = () => { if (pending.current === operation) pending.current = null; };
  void operation.then(clear, clear);
  return operation;
}

export default function SharedCrewRegister({ source, onOpenData, active = true }: {
  active?: boolean;
  source: SharedEditorBridge | null;
  onOpenData: () => void;
}) {
  const [zoom, setZoom] = useState(50);
  const [scrollMemory] = useState<EditorScrollMemory>(() => new Map());
  const selectionScroll = useEditorScroll(scrollMemory, "crews");
  const tableScroll = useEditorScroll(scrollMemory, "plan");
  const issuesScroll = useEditorScroll(scrollMemory, "issues");
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [legacyOpen, setLegacyOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [notice, setNotice] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [legacy, setLegacy] = useState<CrewDocument | null>(null);
  const [legacyError, setLegacyError] = useState("");
  useTransientNotification(notice?.kind, notice?.text, notice);
  useTransientNotification(legacyError ? "warning" : null, legacyError ? `Не вдалося прочитати попередній окремий облік: ${legacyError} Його файл не змінено. Це не впливає на спільні дані.` : undefined);
  useTransientNotification(source?.blocked ? "error" : null, source?.blocked ? "Не вдалося відкрити спільні дані. Перевірте повідомлення у вкладці «Дані»; початкову чернетку збережено без змін." : undefined);
  const [weatherCrewId, setWeatherCrewId] = useState<string | null>(null);
  const exportPromise = useRef<Promise<void> | null>(null);
  const legacyRead = useRef<Promise<LegacyResult> | null>(null);
  const native = nativeAvailable();
  const planDate = useSyncExternalStore(subscribeToPlanDate, flightPlanDate, flightPlanDate);
  const flightDocument = useMemo(() => source?.ready && !source.blocked ? projectFlightPlan(source, planDate) : null, [source, planDate]);
  const issues = useMemo(() => source?.ready && !source.blocked ? flightPlanIssues(source, flightDocument) : [], [source, flightDocument]);
  const unavailable = !source || !source.ready || source.blocked;
  const exportError = flightDocument ? issues[0] ?? "" : "Дочекайтеся завантаження спільних даних.";
  const priorArchive = useRef("");
  useEffect(() => {
    if (!native || !source?.ready || source.blocked || source.busy || !flightDocument || exportError) return;
    const current = JSON.stringify(flightDocument);
    if (priorArchive.current === current) return;
    priorArchive.current = current;
    const { reportDate } = flightDocument;
    archiveDocument("plan:" + reportDate, { kind: "plan", date: reportDate, request: flightDocument });
  }, [native, source, flightDocument, exportError]);
  const zoomIndex = ZOOM_STEPS.indexOf(zoom);
  const weatherCrew = source?.data.blocks.find((block) => block.id === weatherCrewId);
  const weatherData = weatherCrew ? crewFlightData(source?.flightPlanByBlock?.[weatherCrew.id], weatherCrew.status === "Працюючий") : null;
  const weatherIssues = weatherData ? flightWeatherIssues(weatherData.weatherValues) : [];

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!native || !source?.ready) return;
    let disposed = false;
    // Reuse the same read in React Strict Mode. This component never writes the old draft.
    if (!legacyRead.current) {
      legacyRead.current = readPreviousCrewRegister(() => invoke<string | null>("load_workspace_draft", { variant: "crew-register-editor" }));
    }
    void legacyRead.current.then((result) => {
      if (disposed) return;
      setLegacy(result.document);
      setLegacyError(result.error ?? "");
    });
    return () => { disposed = true; };
  }, [native, source?.ready]);

  useEffect(() => {
    if (!native) return;
    return registerWorkspaceFlush(async () => { await exportPromise.current; });
  }, [native]);

  function exportDocument(current: FlightPlanDocument | CrewDocument) {
    if (!nativeAvailable() || source?.busy) return;
    // Capture the date once at click time, including just after midnight or wake-up.
    const snapshot = "version" in current ? current : { ...current, reportDate: flightPlanDate() };
    const previous = "version" in snapshot;
    const operation = trackCrewExport(exportPromise, async () => {
      setExporting(true);
      setNotice(null);
      try {
        const outputPath = await save({
          title: previous ? "Зберегти попередній окремий облік" : "Зберегти план польотів",
          defaultPath: previous ? `Попередній облік — ${crewExportName(snapshot)}` : flightPlanExportName(snapshot),
          filters: [{ name: previous ? "Excel — облік екіпажів" : "Excel — план польотів", extensions: ["xlsx"] }],
        });
        if (!outputPath) return;
        const saved = previous
          ? await invoke<string>("crew_export_backup_document", { request: { document: snapshot, outputPath } })
          : await invoke<string>("export_flight_plan", { request: { ...snapshot, outputPath } });
        setNotice({ kind: "success", text: `Файл збережено: ${saved}` });
      } catch (error: unknown) {
        setNotice({ kind: "error", text: messageFrom(error) });
        throw error;
      } finally {
        setExporting(false);
      }
    });
    // The native close waiter still sees rejection; button handlers need no unhandled rejection.
    void operation.catch(() => undefined);
    return operation;
  }

  if (!active) return null;
  return <section className="crew-register shared-crew-register" aria-label="План польотів зі спільних даних">
    <header className="crew-register-header">
      <h2>План польотів</h2>
      <div className="shared-crew-register-meta">
        <span title={source?.unitName || undefined}>Підрозділ: <strong>{source?.unitName || "не вказано"}</strong></span>
        <span>Дата плану: <time dateTime={planDate}>{displayCrewDate(planDate)}</time></span>
      </div>
    </header>
    <div className="shared-crew-register-toolbar">
      <button className="crew-button primary" disabled={!native || unavailable || source?.busy || exporting || Boolean(exportError)}
        title={!native ? "Експорт доступний у встановленій програмі." : exportError || undefined}
        onClick={() => { if (flightDocument) void exportDocument(flightDocument); }}><Download size={16} />Експорт плану XLSX</button>
      <span className="crew-register-status" role="status">{!source?.ready ? "Завантаження даних…" : source.busy ? "Оновлення даних…" : flightDocument ? `Екіпажів: ${source.data.blocks.filter((block) => block.kind === "crew").length}` : "Дані недоступні"}</span>
      {exporting && <LoaderCircle className="spin" size={16} aria-label="Експорт триває" />}
      <div className="crew-register-zoom" aria-label="Масштаб таблиці">
        <button className="crew-button icon" title="Зменшити масштаб" aria-label="Зменшити масштаб" disabled={zoomIndex <= 0}
          onClick={() => setZoom(ZOOM_STEPS[zoomIndex - 1])}><Minus size={16} /></button>
        <output>{zoom}%</output>
        <button className="crew-button icon" title="Збільшити масштаб" aria-label="Збільшити масштаб" disabled={zoomIndex >= ZOOM_STEPS.length - 1}
          onClick={() => setZoom(ZOOM_STEPS[zoomIndex + 1])}><Plus size={16} /></button>
      </div>
    </div>
    <div className="shared-flight-workspace">
      <aside className="shared-flight-selection" {...selectionScroll.bindings} aria-label="Вибір екіпажів для плану польотів">
        <h3>У плані · {flightDocument?.rows.length ?? 0}</h3>
        <div className="shared-flight-selection-actions">{[true, false].map((included) => <button key={String(included)} className="crew-button" disabled={unavailable || source?.busy || exporting || !source?.setCrewFlightData}
          onClick={() => source?.data.blocks.filter((block) => block.kind === "crew").forEach((block) => source.setCrewFlightData?.(block.id, { included }))}>{included ? "Усі" : "Жодного"}</button>)}</div>
        {source?.ready && source.data.blocks.filter((block) => block.kind === "crew").map((block) => <label key={block.id} className="shared-flight-crew">
          <input type="checkbox" checked={crewFlightData(source.flightPlanByBlock?.[block.id], block.status === "Працюючий").included}
            disabled={unavailable || source.busy || exporting || !source.setCrewFlightData}
            onChange={(event) => source.setCrewFlightData?.(block.id, { included: event.target.checked })} />
          <span><strong>{block.name}</strong><small>{[block.positionName, block.uavType, block.status].filter(Boolean).join(" · ")}</small></span>
        </label>)}
        {source?.ready && !source.data.blocks.some((block) => block.kind === "crew") && <p className="shared-crew-register-empty">Додайте екіпажі у вкладці «Дані».</p>}
      </aside>
      <div className="crew-register-table-area">
        {flightDocument ? <SharedFlightPlanTable document={flightDocument} zoom={zoom} viewportProps={tableScroll.bindings} onEditWeather={source?.setCrewFlightData && !source.busy && !exporting ? setWeatherCrewId : undefined} />
          : <div className="crew-register-empty">{source?.blocked ? "Спільні дані недоступні." : "Завантаження спільних даних…"}</div>}
      </div>
    </div>
    {issues.length > 0 && <details className="shared-flight-issues" {...issuesScroll.bindings} open={issuesOpen} onToggle={(event) => setIssuesOpen(event.currentTarget.open)}>
      <summary>Для експорту потрібно уточнити · {issues.length}</summary>
      <ul>{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
      <button className="crew-button" onClick={onOpenData} disabled={source?.busy || exporting}>Відкрити Дані</button>
    </details>}
    {legacy && <details className="shared-crew-register-legacy" open={legacyOpen} onToggle={(event) => setLegacyOpen(event.currentTarget.open)}>
      <summary>Попередній окремий облік <span>· {legacy.rows.length} екіпажів · {displayCrewDate(legacy.reportDate)}</span></summary>
      <div className="shared-crew-register-legacy-content">
        <p>Ці записи збережено окремо без змін. Вони не об’єднуються зі спільними даними автоматично.</p>
        <button className="crew-button" disabled={!native || exporting || source?.busy} onClick={() => void exportDocument(legacy)}><Download size={16} />Експортувати попередній облік XLSX</button>
      </div>
    </details>}
    {weatherCrew && weatherData && <EditorDialog title={`Погода · ${weatherCrew.name}`} className="flight-weather-dialog" submitLabel="Готово" showCancel={false}
      onClose={() => setWeatherCrewId(null)} onSubmit={(event) => { event.preventDefault(); setWeatherCrewId(null); }}>
      <p className="bcs-data-form-note">Зміни одразу зберігаються для цього екіпажу та доступні у вкладці «Дані».</p>
      {weatherData.weather.trim() && !Object.values(weatherData.weatherValues).some((value) => value.trim()) && <p className="flight-weather-legacy">Попередній запис: {weatherData.weather}</p>}
      <fieldset className="flight-weather-inputs" disabled={source?.busy || exporting}>
        <FlightWeatherFields value={weatherData.weatherValues} onChange={(weatherValues) => source?.setCrewFlightData?.(weatherCrew.id, { weatherValues, weather: formatFlightWeather(weatherValues) })} />
      </fieldset>
      {weatherIssues.length > 0 && <ul className="flight-weather-errors" role="status">{weatherIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
    </EditorDialog>}
  </section>;
}
