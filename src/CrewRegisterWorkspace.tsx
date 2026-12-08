import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { type DragDropEvent, getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Download, FilePlus2, GitCompareArrows, LoaderCircle, Minus, Plus, Trash2, Upload, X } from "lucide-react";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";
import { registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";
import { comparisonDropSide, mergeSummaryFilePaths } from "./summaryFiles";
import {
  CREW_FIELDS, CREW_FIELD_LABELS, crewDocumentHasData, crewExportError, crewExportName,
  crewFieldLabel, displayCrewDate, emptyCrewDocument, emptyCrewRow, restoreCrewDocument, validCrewDate,
  type CrewBaselineInfo, type CrewComparison, type CrewComparisonResponse, type CrewDocument,
  type CrewField, type CrewRow,
} from "./crewRegister";
import "./crewRegister.css";

const DRAFT_VARIANT = "crew-register-editor";
const ZOOM_STEPS = [50, 60, 70, 80, 90, 100, 110, 125];
const XLSX_FILTER = [{ name: "Excel — облік екіпажів", extensions: ["xlsx"] }];
type Side = "before" | "after";

function messageFrom(error: unknown): string {
  return typeof error === "string" ? error : error instanceof Error ? error.message : "Не вдалося виконати дію.";
}

function fileName(path: string): string { return path.replaceAll("\\", "/").split("/").at(-1) ?? path; }
function nativeAvailable(): boolean { return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window; }

function useNotice() {
  const [notice, setNotice] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), 10_000);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  return { notice, setNotice };
}

function Notice({ notice, active }: { notice: { kind: "error" | "success"; text: string } | null; active: boolean }) {
  return active && notice ? <div className={`message ${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>{notice.text}</div> : null;
}

function useNativeDrop(active: boolean, onEvent: (event: DragDropEvent) => void) {
  const handler = useRef(onEvent);
  useEffect(() => { handler.current = onEvent; }, [onEvent]);
  useEffect(() => {
    if (!active || !nativeAvailable()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void getCurrentWebviewWindow().onDragDropEvent((event) => handler.current(event.payload))
      .then((unlisten) => { if (disposed) unlisten(); else stop = unlisten; })
      .catch(() => undefined);
    return () => { disposed = true; stop?.(); };
  }, [active]);
}

function CrewCell({ value, label, disabled, onChange }: {
  value: string; label: string; disabled: boolean; onChange: (value: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (!ref.current) return;
    ref.current.style.height = "0px";
    ref.current.style.height = `${Math.max(22, ref.current.scrollHeight)}px`;
  }, [value]);
  return <div className="crew-register-cell"><textarea ref={ref} aria-label={label} value={value}
    rows={1} disabled={disabled} onChange={(event) => onChange(event.target.value)} /></div>;
}

export function CrewRegisterTable({ rows, zoom = 100, disabled = false, selectedId, onSelect, onChange }: {
  rows: CrewRow[]; zoom?: number; disabled?: boolean; selectedId?: string;
  onSelect?: (id: string) => void;
  onChange?: (id: string, field: CrewField, value: string) => void;
}) {
  return <div className="crew-register-sheet-viewport">
    <table className="crew-register-sheet" style={{ zoom: zoom / 100 } as CSSProperties} aria-label="Облік екіпажів">
      <colgroup>{[7, 13.88, 28.33, 20.33, 39.44, 46.44].map((width, index) => <col key={index} style={{ width: `${width * 7 + 5}px` }} />)}</colgroup>
      <thead><tr><th scope="col">№ п/п</th>{CREW_FIELDS.map((field) => <th scope="col" key={field}>{CREW_FIELD_LABELS[field]}</th>)}</tr>
        <tr className="crew-register-column-numbers" aria-hidden="true">{[1, 2, 3, 4, 5, 6].map((number) => <td key={number}>{number}</td>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={row.id}>
        <td>{onSelect ? <button className="crew-register-number" type="button" aria-label={`Обрати рядок ${index + 1}`}
          aria-pressed={selectedId === row.id} disabled={disabled} onClick={() => onSelect(row.id)}>{index + 1}</button>
          : <div className="crew-register-cell">{index + 1}</div>}</td>
        {CREW_FIELDS.map((field) => <td key={field}>{onChange
          ? <CrewCell value={row[field]} label={`${CREW_FIELD_LABELS[field]}, рядок ${index + 1}`} disabled={disabled}
            onChange={(value) => onChange(row.id, field, value)} />
          : <div className="crew-register-cell">{row[field]}</div>}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

function ZoomControl({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const index = ZOOM_STEPS.indexOf(value);
  return <div className="crew-register-zoom" aria-label="Масштаб таблиці">
    <button className="crew-button icon" title="Зменшити масштаб" aria-label="Зменшити масштаб" disabled={index <= 0} onClick={() => onChange(ZOOM_STEPS[index - 1])}><Minus size={16} /></button>
    <output>{value}%</output>
    <button className="crew-button icon" title="Збільшити масштаб" aria-label="Збільшити масштаб" disabled={index >= ZOOM_STEPS.length - 1} onClick={() => onChange(ZOOM_STEPS[index + 1])}><Plus size={16} /></button>
  </div>;
}

function Confirmation({ title, children, action, onConfirm, onCancel }: {
  title: string; children: ReactNode; action: string; onConfirm: () => void; onCancel: () => void;
}) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { confirmRef.current?.focus(); }, []);
  return <div className="crew-register-confirm-backdrop" onKeyDown={(event) => {
    if (event.key === "Escape") { event.preventDefault(); onCancel(); }
  }}>
    <section className="crew-register-confirm" role="dialog" aria-modal="true" aria-labelledby="crew-confirm-title">
      <h3 id="crew-confirm-title">{title}</h3><p>{children}</p>
      <div className="crew-register-actions"><button className="crew-button" onClick={onCancel}>Скасувати</button>
        <button className="crew-button primary" ref={confirmRef} onClick={onConfirm}>{action}</button></div>
    </section>
  </div>;
}

function CrewEditor({ active }: { active: boolean }) {
  const [document, setDocument] = useState<CrewDocument>(emptyCrewDocument);
  const [selectedId, setSelectedId] = useState<string>();
  const [zoom, setZoom] = useState(100);
  const [ready, setReady] = useState(false);
  const [loadBlocked, setLoadBlocked] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "error">("saved");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pendingImport, setPendingImport] = useState<CrewDocument | null>(null);
  const [deleteRow, setDeleteRow] = useState<string | null>(null);
  const { notice, setNotice } = useNotice();
  const busyRef = useRef(false);
  const inFlight = useRef<Promise<void> | null>(null);
  const latestPayload = useRef("");
  const canSave = useRef(false);
  canSave.current = ready && !loadBlocked;
  const generation = useRef(0);
  const queue = useMemo(() => new WorkspaceSaveQueue((payload) => invoke<void>("save_workspace_draft", { variant: DRAFT_VARIANT, payload })), []);
  const payload = useMemo(() => JSON.stringify(document), [document]);
  latestPayload.current = payload;
  const native = nativeAvailable();

  const run = useCallback((action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    const operation = Promise.resolve().then(action).catch((error: unknown) => {
      setNotice({ kind: "error", text: messageFrom(error) });
    }).finally(() => { busyRef.current = false; setBusy(false); inFlight.current = null; });
    inFlight.current = operation;
  }, [setNotice]);

  useEffect(() => {
    if (!native) { setReady(true); return; }
    let disposed = false;
    void invoke<string | null>("load_workspace_draft", { variant: DRAFT_VARIANT }).then((stored) => {
      if (disposed || !stored) return;
      const restored = restoreCrewDocument(JSON.parse(stored));
      latestPayload.current = JSON.stringify(restored);
      setDocument(restored);
    }).catch((error: unknown) => {
      if (disposed) return;
      setLoadBlocked(true);
      setSaveStatus("error");
      setNotice({ kind: "error", text: `${messageFrom(error)} Початкову чернетку збережено без змін.` });
    }).finally(() => { if (!disposed) setReady(true); });
    return () => { disposed = true; };
  }, [native, setNotice]);

  useEffect(() => {
    if (!native || !ready || loadBlocked) return;
    const current = ++generation.current;
    setSaveStatus("saving");
    void queue.enqueue(payload).then(() => { if (current === generation.current) setSaveStatus("saved"); })
      .catch(() => { if (current === generation.current) setSaveStatus("error"); });
  }, [native, ready, loadBlocked, payload, queue]);

  useEffect(() => {
    if (!native) return;
    return registerWorkspaceFlush(async () => {
      if (inFlight.current) await inFlight.current;
      if (canSave.current) await queue.enqueue(latestPayload.current);
      await queue.flush();
    });
  }, [native, queue]);

  async function applyImport(imported: CrewDocument) {
    if (!loadBlocked) { await queue.enqueue(latestPayload.current); await queue.flush(); }
    await invoke("backup_workspace_draft", { variant: DRAFT_VARIANT });
    const nextPayload = JSON.stringify(imported);
    await queue.enqueue(nextPayload);
    await queue.flush();
    latestPayload.current = nextPayload;
    setDocument(imported);
    setSelectedId(undefined);
    setLoadBlocked(false);
    setSaveStatus("saved");
    setNotice({ kind: "success", text: `Імпортовано екіпажів: ${imported.rows.length}. Попередні дані збережено в резервній копії.` });
  }

  async function importPath(path: string) {
    const imported = restoreCrewDocument(await invoke<unknown>("crew_import_document", { path }));
    if (crewDocumentHasData(document) || loadBlocked) setPendingImport(imported);
    else await applyImport(imported);
  }

  function chooseImport() {
    run(async () => {
      const selected = await open({ multiple: false, title: "Імпортувати облік екіпажів", filters: XLSX_FILTER });
      if (typeof selected === "string") await importPath(selected);
    });
  }

  useNativeDrop(active, (event) => {
    if (busyRef.current || !ready || pendingImport || deleteRow) { setDragging(false); return; }
    setDragging(event.type === "enter" || event.type === "over");
    if (event.type !== "drop") return;
    if (event.paths.length !== 1) { setNotice({ kind: "error", text: "Для редактора оберіть один XLSX-файл." }); return; }
    run(() => importPath(event.paths[0]));
  });

  function exportDocument() {
    run(async () => {
      const error = crewExportError(document);
      if (error) throw new Error(error);
      await queue.enqueue(latestPayload.current);
      await queue.flush();
      const outputPath = await save({ title: "Зберегти облік екіпажів", defaultPath: crewExportName(document), filters: XLSX_FILTER });
      if (!outputPath) return;
      const path = await invoke<string>("crew_export_document", { request: { document, outputPath } });
      setNotice({ kind: "success", text: `Файл збережено: ${path}` });
    });
  }

  const disabled = !ready || busy || loadBlocked;
  return <>
    <Notice notice={notice} active={active} />
    <div className="crew-register-header"><h2>Облік екіпажів</h2><span className={`crew-register-status ${saveStatus === "error" ? "error" : ""}`} role="status">
      {!native ? "Перегляд у браузері" : !ready ? "Завантаження…" : saveStatus === "error" ? "Чернетку не збережено" : saveStatus === "saving" ? "Збереження…" : "Зміни збережено"}
    </span></div>
    {loadBlocked && <div className="crew-register-warning" role="alert">Не вдалося відкрити збережені дані. Редагування заблоковано, щоб не перезаписати чернетку. Можна імпортувати XLSX із резервним копіюванням.</div>}
    <div className="crew-register-toolbar">
      <label>Підрозділ<input value={document.unitName} disabled={disabled} onChange={(event) => setDocument((current) => ({ ...current, unitName: event.target.value }))} /></label>
      <label>Дата звіту<input type="date" value={document.reportDate} disabled={disabled} onChange={(event) => {
        if (validCrewDate(event.target.value)) setDocument((current) => ({ ...current, reportDate: event.target.value }));
      }} /></label>
      <div className="crew-register-actions">
        <button className="crew-button" disabled={disabled} onClick={() => {
          const row = emptyCrewRow(document.unitName);
          setDocument((current) => ({ ...current, rows: [...current.rows, row] })); setSelectedId(row.id);
        }}><Plus size={16} />Додати екіпаж</button>
        <button className="crew-button icon danger" title="Видалити обраний рядок" aria-label="Видалити обраний рядок" disabled={disabled || !selectedId}
          onClick={() => setDeleteRow(selectedId ?? null)}><Trash2 size={16} /></button>
        <button className="crew-button" disabled={!ready || busy} onClick={chooseImport}><Upload size={16} />Імпорт XLSX</button>
        <button className="crew-button primary" disabled={disabled || Boolean(crewExportError(document))} title={crewExportError(document) || undefined} onClick={exportDocument}><Download size={16} />Експорт XLSX</button>
      </div>
      <ZoomControl value={zoom} onChange={setZoom} />
    </div>
    <div className={`crew-register-table-area crew-register-drop${dragging ? " dragging" : ""}`}>
      {document.rows.length ? <CrewRegisterTable rows={document.rows} zoom={zoom} selectedId={selectedId} disabled={disabled} onSelect={setSelectedId}
        onChange={(id, field, value) => setDocument((current) => ({ ...current, rows: current.rows.map((row) => row.id === id ? { ...row, [field]: value } : row) }))} />
        : <div className="crew-register-empty">{!ready ? "Завантаження збережених даних…" : dragging ? "Відпустіть XLSX-файл тут" : "Додайте екіпаж або імпортуйте XLSX-файл."}</div>}
    </div>
    {busy && <span className="crew-register-working" role="status"><LoaderCircle className="spin" size={16} /> Обробка…</span>}
    {pendingImport && <Confirmation title="Замінити поточний облік?" action="Імпортувати" onCancel={() => setPendingImport(null)} onConfirm={() => {
      const imported = pendingImport; setPendingImport(null); run(() => applyImport(imported));
    }}>Буде імпортовано екіпажів: {pendingImport.rows.length}. Перед заміною поточна чернетка збережеться в резервній копії.</Confirmation>}
    {deleteRow && <Confirmation title="Видалити екіпаж?" action="Видалити" onCancel={() => setDeleteRow(null)} onConfirm={() => {
      setDocument((current) => ({ ...current, rows: current.rows.filter((row) => row.id !== deleteRow) }));
      setSelectedId(undefined); setDeleteRow(null);
    }}>Рядок «{document.rows.find((row) => row.id === deleteRow)?.crew || "без назви"}» буде видалено.</Confirmation>}
  </>;
}

function FileList({ paths, disabled, onRemove }: { paths: string[]; disabled: boolean; onRemove: (path: string) => void }) {
  return <ul className="crew-register-file-list">{paths.map((path) => <li key={path}><span title={path}>{fileName(path)}</span>
    <button aria-label={`Прибрати ${fileName(path)}`} disabled={disabled} onClick={() => onRemove(path)}><X size={14} /></button></li>)}</ul>;
}

export function CrewComparisonResults({ result }: { result: CrewComparison }) {
  const changed = result.added.length + result.removed.length + result.changed.length;
  return <section className="crew-register-comparison-results" aria-label="Результат порівняння обліку екіпажів">
    <h3>{displayCrewDate(result.beforeDate)} → {displayCrewDate(result.afterDate)}</h3>
    {result.warnings.length > 0 && <div className="crew-register-warning" role="alert">{result.warnings.join("\n")}</div>}
    {!changed && !result.warnings.length && <p>Змін не виявлено.</p>}
    {result.changed.length > 0 && <><h3>Змінено екіпажів: {result.changed.length}</h3>{result.changed.map((row, index) => <article className="crew-register-change" key={`${row.id}-${index}`}>
      <h4>{row.label}</h4>{row.fields.map((field, fieldIndex) => <p key={`${field.field}-${fieldIndex}`}><strong>{crewFieldLabel(field.field)}:</strong> {field.before || "—"} → {field.after || "—"}</p>)}
    </article>)}</>}
    {result.added.length > 0 && <><h3>Додано екіпажів: {result.added.length}</h3><CrewRegisterTable rows={result.added} /></>}
    {result.removed.length > 0 && <><h3>Вилучено екіпажів: {result.removed.length}</h3><CrewRegisterTable rows={result.removed} /></>}
  </section>;
}

function CrewSummary({ active }: { active: boolean }) {
  const [tab, setTab] = useState<"summary" | "comparison">("summary");
  const [paths, setPaths] = useState<string[]>([]);
  const [preview, setPreview] = useState<CrewDocument | null>(null);
  const [comparisonPaths, setComparisonPaths] = useState<{ before: string[]; after: string[] }>({ before: [], after: [] });
  const [baseline, setBaseline] = useState<CrewBaselineInfo | null>(null);
  const [result, setResult] = useState<CrewComparison | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dropSide, setDropSide] = useState<Side>("after");
  const [zoom, setZoom] = useState(100);
  const { notice, setNotice } = useNotice();
  const busyRef = useRef(false);
  const beforeRef = useRef<HTMLDivElement>(null);
  const afterRef = useRef<HTMLDivElement>(null);
  const pendingSummary = useRef<Promise<void> | null>(null);
  useEffect(() => registerWorkspaceFlush(async () => { await pendingSummary.current; }), []);

  const run = useCallback((action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setNotice(null);
    void trackWorkspaceOperation(pendingSummary, action).catch((error: unknown) => setNotice({ kind: "error", text: messageFrom(error) }))
      .finally(() => { busyRef.current = false; setBusy(false); });
  }, [setNotice]);

  useEffect(() => {
    if (!active || !nativeAvailable()) return;
    let disposed = false;
    void invoke<CrewBaselineInfo | null>("report_baseline_info", { kind: "crew-register" })
      .then((info) => { if (!disposed) setBaseline(info); })
      .catch((error: unknown) => { if (!disposed) setNotice({ kind: "error", text: messageFrom(error) }); });
    return () => { disposed = true; };
  }, [active, setNotice]);

  async function replacePaths(next: string[]) {
    if (!next.length) { setPaths([]); setPreview(null); return; }
    const document = restoreCrewDocument(await invoke<unknown>("crew_preview_documents", { paths: next }));
    setPaths(next); setPreview(document);
  }

  async function addPaths(incoming: string[], side?: Side) {
    if (side) {
      setComparisonPaths((current) => ({ ...current, [side]: mergeSummaryFilePaths(current[side], incoming) }));
      setResult(null);
    } else await replacePaths(mergeSummaryFilePaths(paths, incoming));
  }

  function chooseFiles(side?: Side) {
    run(async () => {
      const selected = await open({ multiple: true, title: side === "before" ? "Попередній облік екіпажів" : side === "after" ? "Новий облік екіпажів" : "Файли обліку екіпажів для зведення", filters: XLSX_FILTER });
      if (selected) await addPaths(Array.isArray(selected) ? selected : [selected], side);
    });
  }

  useNativeDrop(active, (event) => {
    if (busyRef.current) { setDragging(false); return; }
    setDragging(event.type === "enter" || event.type === "over");
    if (event.type !== "drop") return;
    run(async () => {
      let side: Side | undefined;
      if (tab === "comparison") {
        const scale = window.devicePixelRatio || 1;
        side = comparisonDropSide(event.position, {
          before: beforeRef.current?.getBoundingClientRect(), after: afterRef.current?.getBoundingClientRect(),
        }, dropSide, scale);
        setDropSide(side);
      }
      await addPaths(event.paths, side);
    });
  });

  function compare() {
    run(async () => {
      setResult(null);
      const response = await invoke<CrewComparisonResponse>("compare_saved_report", {
        request: { kind: "crew-register", beforePaths: comparisonPaths.before, afterPaths: comparisonPaths.after },
      });
      setResult(response.result); setBaseline(response.baseline);
    });
  }

  function exportPreview() {
    if (!preview) return;
    run(async () => {
      const outputPath = await save({ title: "Зберегти зведений облік екіпажів", defaultPath: crewExportName(preview), filters: XLSX_FILTER });
      if (!outputPath) return;
      const path = await invoke<string>("crew_export_document", { request: { document: preview, outputPath } });
      setNotice({ kind: "success", text: `Файл збережено: ${path}` });
    });
  }

  return <>
    <Notice notice={notice} active={active} />
    <div className="crew-register-header"><h2>Облік екіпажів</h2>{busy && <span className="crew-register-status" role="status"><LoaderCircle className="spin" size={16} /> Обробка…</span>}</div>
    <div className="crew-register-subtabs" role="tablist" aria-label="Обробка обліку екіпажів">
      <button className="crew-button" role="tab" aria-selected={tab === "summary"} onClick={() => setTab("summary")} disabled={busy}>Зведення</button>
      <button className="crew-button" role="tab" aria-selected={tab === "comparison"} onClick={() => setTab("comparison")} disabled={busy}>Порівняння</button>
    </div>
    {tab === "summary" ? <div className={`crew-register-summary-body crew-register-drop${dragging ? " dragging" : ""}`}>
      <div className="crew-register-toolbar"><button className="crew-button" disabled={busy} onClick={() => chooseFiles()}><FilePlus2 size={16} />Додати XLSX</button>
        <button className="crew-button primary" disabled={busy || !preview || Boolean(crewExportError(preview))} onClick={exportPreview}><Download size={16} />Експорт зведення</button>
        {preview && <span className="crew-register-status">{displayCrewDate(preview.reportDate)} · Екіпажів: {preview.rows.length}</span>}
        <ZoomControl value={zoom} onChange={setZoom} /></div>
      <FileList paths={paths} disabled={busy} onRemove={(path) => run(() => replacePaths(paths.filter((current) => current !== path)))} />
      <div className="crew-register-table-area">{preview ? <CrewRegisterTable rows={preview.rows} zoom={zoom} />
        : <div className="crew-register-empty">{dragging ? "Відпустіть XLSX-файли тут" : "Оберіть або перетягніть XLSX-файли обліку екіпажів за одну дату."}</div>}</div>
    </div> : <div className={`crew-register-comparison-body crew-register-drop${dragging ? " dragging" : ""}`}>
      <div className="crew-register-comparison-files">{(["before", "after"] as const).map((side) => <div key={side} ref={side === "before" ? beforeRef : afterRef}
        className={`crew-register-files-panel${dropSide === side ? " target" : ""}`} onClick={() => setDropSide(side)}>
        <div className="crew-register-files-heading"><h3>{side === "before" ? "Попередній звіт" : "Новий звіт"}</h3>
          <button className="crew-button" disabled={busy} onClick={() => chooseFiles(side)}><Upload size={16} />Обрати XLSX</button></div>
        <FileList paths={comparisonPaths[side]} disabled={busy} onRemove={(path) => {
          setComparisonPaths((current) => ({ ...current, [side]: current[side].filter((item) => item !== path) })); setResult(null);
        }} />
        {side === "before" && !comparisonPaths.before.length && <p className="crew-register-baseline">{baseline
          ? `Збережений звіт: ${displayCrewDate(baseline.date)} · ${baseline.label}` : "Оберіть попередній звіт або збережіть початковий звіт із правого блоку."}</p>}
      </div>)}</div>
      <div className="crew-register-actions"><button className="crew-button primary" disabled={busy || !comparisonPaths.after.length || (!comparisonPaths.before.length && !baseline)} onClick={compare}><GitCompareArrows size={16} />Порівняти</button>
        <button className="crew-button" disabled={busy || !comparisonPaths.after.length} onClick={() => run(async () => {
          const info = await invoke<CrewBaselineInfo>("set_report_baseline", { kind: "crew-register", paths: comparisonPaths.after });
          setBaseline(info); setResult(null); setNotice({ kind: "success", text: `Початковий звіт збережено: ${displayCrewDate(info.date)}.` });
        })}>Зберегти як початковий звіт</button></div>
      {result && <CrewComparisonResults result={result} />}
    </div>}
  </>;
}

export default function CrewRegisterWorkspace({ mode, active = true }: { mode: "editor" | "summary"; active?: boolean }) {
  return <section className="crew-register" aria-label="Облік екіпажів">{mode === "editor" ? <CrewEditor active={active} /> : <CrewSummary active={active} />}</section>;
}
