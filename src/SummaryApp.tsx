import SummaryHousing from "./SummaryHousingWorkspace";
import { useSummaryHousing } from "./useSummaryHousing";
import BcsRankPanel from "./BcsRankPanel";
import AnonymizerLauncher from "./AnonymizerLauncher";
import { combineRanks, rankTotal } from "./bcsRanks";
import { bcsFileName } from "./bcsFileName";
import { type Dispatch, type ReactNode, type Ref, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TransientNotification } from "./notifications";
import { invoke } from "@tauri-apps/api/core";
import WorkspaceCloseGuard from "./WorkspaceCloseGuard";
import { registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";
import { useNativeFileDrop } from "./useNativeFileDrop";
import { open, save } from "@tauri-apps/plugin-dialog";
import CrewRegisterWorkspace from "./CrewRegisterWorkspace";
import CrewBcsSummary from "./CrewBcsSummaryWorkspace";
import FlightPlanSummary from "./FlightPlanSummary";
import PbdSummary from "./PbdSummary";
import LaunchActsWorkspace from "./LaunchActsWorkspace";
import type { PbdSummaryState } from "./pbdSummaryModel";
import SummaryPayWorkspace from "./SummaryPayWorkspace";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";
import { emptySummaryBcsSettings, parseSummaryStrength, restoreSummaryBcsSettings, type SummaryBcsSettings } from "./bcsSettings";
import {
  ArrowDown,
  ArrowUp,
  FilePlus2,
  FileSpreadsheet,
  GitCompareArrows,
  GripVertical,
  LoaderCircle,
  Trash2,
  X,
} from "lucide-react";
import {
  type ComparisonMetric,
  type ComparisonResult,
  type ExportRequest,
  type ImportPreview,
  type UnitPreview,
} from "./model";
import {
  appendComparisonFileBatch,
  comparisonDropSide,
  type ComparisonSide,
  importSummaryFileBatch,
  nativeFileDropAction,
  reorderSummaryUnit,
  resetSummaryOrder,
  summarySelection,
  summaryStrengthState,
  type SummaryPreview,
} from "./summaryFiles";

type AppTab = "summary" | "housing" | "crews" | "comparison";
type BaselineInfo = { date: string; label: string };

function messageFrom(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "Сталася неочікувана помилка.";
}

function fileName(path: string): string {
  return path.replaceAll("\\", "/").split("/").at(-1) ?? path;
}

function Notification({ kind, children }: { kind: "error" | "success"; children: ReactNode }) {
  return <TransientNotification kind={kind}>{children}</TransientNotification>;
}

export function SummaryUnitInfo({ unit }: { unit: UnitPreview }) {
  const staffing = unit.battalionUnit && !unit.authorizedStrength ? "" : ` · За штатом ${unit.authorizedStrength}`;
  return <div className="unit-main">
    <strong>{unit.unitName}</strong>
    <span title={unit.path}>
      {unit.battalionUnit ? "БЧС батальйону" : "Окремий БЧС"} · За списком {unit.ranks ? rankTotal(unit.ranks.listed) : unit.personnelCount}{staffing} · {unit.fileName}
    </span>
    {(unit.excludedCount ?? 0) > 0 && (
      <small className="bcs-count-note" title="Ці люди залишаються в таблиці БЧС. Зведення враховує позначку з їхніх карток у Редакторі.">
        Не враховано в чисельності за позначкою Редактора — {unit.excludedCount}
      </small>
    )}
  </div>;
}

function SummaryWorkflow({ active, showHousing, settings, setSettings }: {
  showHousing: boolean;
  active: boolean; settings: SummaryBcsSettings; setSettings: Dispatch<SetStateAction<SummaryBcsSettings>>;
}) {
  const [preview, setPreview] = useState<SummaryPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [donePath, setDonePath] = useState("");
  const [continuous, setContinuous] = useState(false);
  const [strengthInput, setStrengthInput] = useState<string | null>(null);
  const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const housing = useSummaryHousing(preview, native);
  const [settingsReady, setSettingsReady] = useState(!native);
  const [settingsBlocked, setSettingsBlocked] = useState(false);
  const settingsRead = useRef<Promise<SummaryBcsSettings> | null>(null);
  const settingsQueue = useMemo(() => new WorkspaceSaveQueue((payload) => invoke<void>("save_workspace_draft", { variant: "summary-settings", payload })), []);
  const { battalionName, battalionHeading, authorizedStrength } = settings;
  const staffing = summaryStrengthState(preview, authorizedStrength, strengthInput);
  const shortName = battalionName.trim() || preview?.battalionName?.trim() || "";
  function editStrength(text: string) {
    if (staffing.locked) return;
    setStrengthInput(text);
    const strength = parseSummaryStrength(text);
    if (strength === undefined && text.trim()) return;
    setSettings((current) => ({ ...current, authorizedStrength: strength }));
    setDonePath("");
  }
  const settingsDisabled = busy || !settingsReady || settingsBlocked;
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const draggedIndex = useRef<number | null>(null);
  const busyRef = useRef(false);
  const pendingWrite = useRef<Promise<void> | null>(null);
  useEffect(() => registerWorkspaceFlush(async () => { await pendingWrite.current; }), []);
  useEffect(() => registerWorkspaceFlush(() => settingsQueue.flush()), [settingsQueue]);
  useEffect(() => {
    if (!native) return;
    let disposed = false;
    if (!settingsRead.current) settingsRead.current = invoke<string | null>("load_workspace_draft", { variant: "summary-settings" }).then(restoreSummaryBcsSettings);
    void settingsRead.current.then((saved) => { if (!disposed) { setSettings(saved); setSettingsReady(true); } })
      .catch((cause: unknown) => { if (!disposed) { setSettingsBlocked(true); setSettingsReady(true); setError(`${messageFrom(cause)} Збережені параметри не перезаписано.`); } });
    return () => { disposed = true; };
  }, [native, setSettings]);
  useEffect(() => {
    if (!native || !settingsReady || settingsBlocked) return;
    void settingsQueue.enqueue(JSON.stringify(settings)).catch((cause: unknown) => setError(`Не вдалося зберегти параметри БЧС: ${messageFrom(cause)}`));
  }, [native, settingsReady, settingsBlocked, settings, settingsQueue]);

  const selection = useMemo(() => preview ? summarySelection(preview) : null, [preview]);

  const importPaths = useCallback(async (paths: string[]) => {
    if (paths.length === 0 || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setDonePath("");
    try {
      const next = await importSummaryFileBatch(preview, paths, (allPaths) =>
        invoke<ImportPreview>("import_bcs_files", { paths: allPaths }));
      if (typeof next?.battalionStrength === "number") setStrengthInput(null);
      setPreview(next);
    } catch (cause) {
      setError(messageFrom(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [preview]);

  async function chooseFiles() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const selected = await open({
        multiple: true,
        directory: false,
        filters: [{ name: "Excel БЧС", extensions: ["xlsx"] }],
        title: "Оберіть файли БЧС",
      });
      busyRef.current = false;
      if (selected) await importPaths(Array.isArray(selected) ? selected : [selected]);
    } catch (cause) {
      setError(messageFrom(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  useNativeFileDrop(active, (event) => {
    const action = nativeFileDropAction(event, busyRef.current, draggedIndex.current !== null);
    setIsDraggingFiles(action.dragging);
    if (action.paths) void importPaths(action.paths);
  });

  useEffect(() => {
    if (!error) return;
    const timeout = window.setTimeout(() => setError(""), 10_000);
    return () => window.clearTimeout(timeout);
  }, [error]);

  useEffect(() => {
    if (!donePath) return;
    const timeout = window.setTimeout(() => setDonePath(""), 10_000);
    return () => window.clearTimeout(timeout);
  }, [donePath]);

  function reorder(from: number, to: number) {
    setPreview((current) => current ? reorderSummaryUnit(current, from, to) : current);
    setDonePath("");
  }

  async function exportFile() {
    if (!preview || !selection || busyRef.current || settingsDisabled || staffing.invalid || !housing.ready) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setDonePath("");
    try {
      await trackWorkspaceOperation(pendingWrite, async () => {
        const outputPath = await save({
          title: "Зберегти зведений БЧС",
          defaultPath: bcsFileName("summary", shortName, preview.date),
          filters: [{ name: "Excel", extensions: ["xlsx"] }],
        });
        if (!outputPath) return;
        const saved = await invoke<string>("export_summary", {
          request: {
            ...selection,
            housing: housing.board?.request,
            outputPath,
            continuous,
            authorizedStrength: staffing.authorizedStrength,
            battalionName: shortName,
            battalionHeading: battalionHeading.trim(),
          } satisfies ExportRequest,
        });
        setDonePath(saved);
      });
    } catch (cause) {
      setError(messageFrom(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const exportButton = <button className="primary-button" onClick={exportFile}
    disabled={!housing.ready || settingsDisabled || staffing.invalid || (continuous && !shortName)}>
    {busy && <LoaderCircle className="spin" size={18} />}
    Сформувати XLSX
  </button>;
  return (
    <>
      {error && <Notification kind="error">{error}</Notification>}
      {donePath && <Notification kind="success">Файл збережено: {donePath}</Notification>}

      {housing.error && <p className="comparison-warning" role="alert">{housing.error} {housing.ready &&
        <button type="button" onClick={() => housing.update(housing.draft)}>Зберегти ще раз</button>}</p>}
      {!showHousing && <div className="summary-bcs-options">
        <label className="report-option"><input type="checkbox" checked={!continuous} disabled={busy}
          onChange={(event) => setContinuous(!event.target.checked)} />По підрозділах</label>
        <label className="summary-strength">
          За штатом
          <input aria-label="За штатом" aria-describedby="summary-strength-hint" type="text" inputMode="numeric"
            value={staffing.value} readOnly={staffing.locked} placeholder="Авто"
            disabled={settingsDisabled} aria-invalid={staffing.invalid} onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => editStrength(event.currentTarget.value)}
            onBlur={() => { if (!staffing.invalid) setStrengthInput(null); }} />
        </label>
        <span id="summary-strength-hint" role="status" className={staffing.invalid ? "summary-strength-error" : undefined}>
          {staffing.hint}
        </span>
        {!staffing.locked && (staffing.invalid || authorizedStrength !== undefined) &&
          <button type="button" disabled={settingsDisabled} onClick={() => { editStrength(""); setStrengthInput(null); }}>
            Брати з файлів
          </button>}
      </div>}

      {!preview ? (
        <section className={`empty-panel${isDraggingFiles ? " dragging" : ""}`}>
          <FileSpreadsheet size={40} aria-hidden="true" />
          <h2>{isDraggingFiles ? "Відпустіть файли тут" : "Оберіть файли підрозділів"}</h2>
          <p>Додайте БЧС батальйону або щонайменше два окремі БЧС за одну дату.</p>
          <p>{showHousing ? "На схемі з’являться локації з файлів, а також люди без локації."
            : "Підрозділи з батальйонного XLSX з’являться окремими рядками. Можна додати й файли рот."}</p>
          <button className="primary-button" onClick={chooseFiles} disabled={busy}>
            {busy && <LoaderCircle className="spin" size={18} />}
            Обрати файли
          </button>
        </section>
      ) : showHousing ? (
        housing.board ? <SummaryHousing key={selection?.unitOrder.join("|")} preview={preview} board={housing.board} draft={housing.draft}
          onUpdate={(next) => { housing.update(next); setDonePath(""); }}
          busy={busy} saving={housing.saving} saveFailed={!!housing.error} draggingFiles={isDraggingFiles}
          onAddFiles={chooseFiles} exportButton={exportButton}
          needsSettings={staffing.invalid || (continuous && !shortName)} />
          : !housing.error && <p role="status">Завантаження локацій…</p>
      ) : (
        <section className={`content-panel${isDraggingFiles ? " dragging" : ""}`}>
          <div className="panel-header">
            <div>
              <h2>Підрозділи</h2>
              <p>{isDraggingFiles ? "Відпустіть файли, щоб додати їх до зведення." : "Змініть порядок рядків перетягуванням або стрілками."}</p>
            </div>
            <div className="summary-file-actions">
              {preview.defaultUnits && <button type="button" className="text-button" disabled={busy}
                onClick={() => { setPreview(resetSummaryOrder(preview)); setDonePath(""); }}>
                Відновити початковий порядок
              </button>}
              <button type="button" className="icon-button" title="Додати файли" aria-label="Додати файли" onClick={chooseFiles} disabled={busy}>
                <FilePlus2 size={18} aria-hidden="true" />
              </button>
              <button type="button" className="icon-button danger-button" title="Очистити список файлів" aria-label="Очистити список файлів" disabled={busy} onClick={() => {
                setPreview(null);
                setError("");
                setDonePath("");
                setIsDraggingFiles(false);
                draggedIndex.current = null;
              }}><Trash2 size={18} aria-hidden="true" /></button>
            </div>
          </div>

          <div className="summary-line">
            <strong className="summary-bcs-title">ЗВЕДЕНИЙ БЧС{shortName && " " + shortName}</strong>
            <span>Дата: <b>{preview.date}</b></span>
            <span>Файлів: <b>{selection?.paths.length}</b></span>
            <span>Підрозділів: <b>{preview.units.length}</b></span>
            <span>Особового складу: <b>{preview.totalPersonnel}</b></span>
            {housing.board && <span>Без локації <b>{housing.board.unassigned.people.length}</b></span>}
            {housing.board?.request && <span>Враховано правки локацій</span>}
          </div>

          <BcsRankPanel total={combineRanks(preview.units)} units={preview.units} />
          <ol className="unit-list">
            {preview.units.map((unit, index) => (
              <li
                key={unit.id}
                draggable={!busy}
                onDragStart={() => { draggedIndex.current = index; }}
                onDragEnd={() => { draggedIndex.current = null; }}
                onDragOver={(event) => event.preventDefault()}
                onDrop={() => {
                  if (!busy && draggedIndex.current !== null) reorder(draggedIndex.current, index);
                  draggedIndex.current = null;
                }}
              >
                <GripVertical className="drag-handle" size={20} aria-hidden="true" />
                <span className="order-number">{index + 1}</span>
                <SummaryUnitInfo unit={unit} />
                <div className="reorder-buttons">
                  <button aria-label={`Перемістити ${unit.unitName} вище`} disabled={busy || index === 0} onClick={() => reorder(index, index - 1)}><ArrowUp size={17} /></button>
                  <button aria-label={`Перемістити ${unit.unitName} нижче`} disabled={busy || index === preview.units.length - 1} onClick={() => reorder(index, index + 1)}><ArrowDown size={17} /></button>
                </div>
              </li>
            ))}
          </ol>

          <footer className="action-row">
            <label className="summary-battalion-name"><span>Коротка назва батальйону</span>
              <input aria-label="Коротка назва батальйону для БЧС" maxLength={250} value={battalionName}
                disabled={settingsDisabled} required={continuous && !preview.battalionName}
                onChange={(event) => setSettings((current) => ({ ...current, battalionName: event.target.value }))}
                placeholder={preview.battalionName || "Назва для зведеного БЧС"} />
            </label>
            <label className="summary-battalion-name"><span>Старший підрозділ у заголовку БЧС</span><input aria-label="Старший підрозділ у заголовку зведеного БЧС" maxLength={500} value={battalionHeading} disabled={settingsDisabled} onChange={(event) => setSettings((current) => ({ ...current, battalionHeading: event.target.value }))} /></label>
            {exportButton}
          </footer>
        </section>
      )}
    </>
  );
}

function ComparisonFileGroup({
  side,
  paths,
  active,
  onActivate,
  onChoose,
  onClear,
  elementRef,
  busy,
}: {
  side: ComparisonSide;
  paths: string[];
  active: boolean;
  onActivate: () => void;
  onChoose: () => void;
  onClear: () => void;
  elementRef: Ref<HTMLElement>;
  busy: boolean;
}) {
  const first = side === "before";
  return (
    <section
      ref={elementRef}
      className={`comparison-file-card${active ? " active" : ""}`}
      onMouseEnter={onActivate}
      onClick={onActivate}
    >
      <div className="comparison-file-heading">
        <div>
          <span className="comparison-step">{first ? "1" : "2"}</span>
          <div>
            <h2>{first ? "Перша дата" : "Друга дата"}</h2>
            <p>{first ? "БЧС, з якого починаємо" : "БЧС, з яким порівнюємо"}</p>
          </div>
        </div>
        {paths.length > 0 && (
          <button className="icon-button comparison-clear" disabled={busy} onClick={(event) => { event.stopPropagation(); onClear(); }} aria-label="Прибрати файли">
            <X size={17} />
          </button>
        )}
      </div>
      {paths.length === 0 ? (
        <button className="comparison-picker" disabled={busy} onClick={(event) => { event.stopPropagation(); onChoose(); }}>
          <FileSpreadsheet size={26} aria-hidden="true" />
          <span>Обрати XLSX-файл або кілька файлів</span>
        </button>
      ) : (
        <div className="comparison-files">
          <strong>{paths.length === 1 ? "1 файл" : `${paths.length} файлів`}</strong>
          <ul>
            {paths.map((path) => <li key={path} title={path}>{fileName(path)}</li>)}
          </ul>
          <button className="text-button" disabled={busy} onClick={(event) => { event.stopPropagation(); onChoose(); }}>Додати файли</button>
        </div>
      )}
    </section>
  );
}

function Delta({ row }: { row: ComparisonMetric }) {
  const sign = row.delta > 0 ? "+" : "";
  const state = row.delta > 0 ? "positive" : row.delta < 0 ? "negative" : "neutral";
  return <span className={`delta ${state}`}>{sign}{row.delta}</span>;
}

function ComparisonTable({ rows }: { rows: ComparisonMetric[] }) {
  return (
    <div className="comparison-table" role="table">
      <div className="comparison-table-head" role="row">
        <span>Показник</span><span>Було</span><span>Стало</span><span>Зміна</span>
      </div>
      {rows.map((row) => (
        <div className="comparison-table-row" role="row" key={row.label}>
          <strong>{row.label}</strong>
          <span>{row.before}</span>
          <span>{row.after}</span>
          <Delta row={row} />
        </div>
      ))}
    </div>
  );
}

export function ComparisonResults({ result }: { result: ComparisonResult }) {
  const added = result.personnelChanges.filter((item) => item.kind === "added").length;
  const removed = result.personnelChanges.filter((item) => item.kind === "removed").length;
  const changed = result.personnelChanges.filter((item) => item.kind === "changed").length;

  return (
    <section className="comparison-result" aria-live="polite">
      <div className="comparison-result-heading">
        <div>
          <span className="comparison-scope">{result.scope === "unit" ? "Один підрозділ" : "Загальне порівняння"}</span>
          <h2>{result.title}</h2>
          <p>{result.beforeDate} → {result.afterDate}</p>
        </div>
        {!result.hasChanges && !result.warnings?.length && <span className="no-changes">Змін не виявлено</span>}
      </div>

      <div className="comparison-highlights">
        {result.highlights.map((item) => <p key={item}>{item}</p>)}
      </div>

      {result.warnings?.length > 0 && (
        <details className="comparison-warning"><summary>Зауваження до порівняння: {result.warnings.length}</summary>
          {result.warnings.map((warning) => <p key={warning}>{warning}</p>)}
        </details>
      )}

      <ComparisonTable rows={result.headline} />

      {result.structureChanges?.length > 0 && (
        <details className="comparison-details" open>
          <summary>Зміни екіпажів і позицій <span>{result.structureChanges.length}</span></summary>
          <ul className="change-list">
            {result.structureChanges.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}
          </ul>
        </details>
      )}

      {result.unitChanges.length > 0 && (
        <details className="comparison-details" open>
          <summary>Зміни по підрозділах <span>{result.unitChanges.length}</span></summary>
          <ul className="change-list">
            {result.unitChanges.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </details>
      )}

      {result.sections.map((section) => (
        <details className="comparison-details" open key={section.title}>
          <summary>{section.title} <span>{section.rows.length}</span></summary>
          <ComparisonTable rows={section.rows} />
        </details>
      ))}

      {result.personnelChanges.length > 0 && (
        <details className="comparison-details personnel-changes">
          <summary>Зміни по людях <span>додано {added} · вибуло {removed} · змінено {changed}</span></summary>
          <div className="personnel-change-list">
            {result.personnelChanges.map((item, index) => (
              <div className={`personnel-change ${item.kind}`} key={`${item.kind}-${item.personName}-${index}`}>
                <strong>{item.personName}</strong>
                <span>{item.details}</span>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}

function ComparisonWorkflow({ active }: { active: boolean }) {
  const [files, setFiles] = useState<{ before: string[]; after: string[] }>({ before: [], after: [] });
  const { before: beforePaths, after: afterPaths } = files;
  const [activeSide, setActiveSide] = useState<ComparisonSide>("before");
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ComparisonResult | null>(null);
  const [useSavedBaseline, setUseSavedBaseline] = useState(false);
  const [baseline, setBaseline] = useState<BaselineInfo | null>(null);
  const beforeCard = useRef<HTMLElement>(null);
  const afterCard = useRef<HTMLElement>(null);
  const busyRef = useRef(false);
  const pendingWrite = useRef<Promise<void> | null>(null);
  useEffect(() => registerWorkspaceFlush(async () => { await pendingWrite.current; }), []);

  useEffect(() => {
    if (!active || !("__TAURI_INTERNALS__" in window)) return;
    let disposed = false;
    void invoke<BaselineInfo | null>("report_baseline_info", { kind: "bcs" })
      .then((value) => { if (!disposed) setBaseline(value); })
      .catch((cause) => { if (!disposed) setError(messageFrom(cause)); });
    return () => { disposed = true; };
  }, [active]);

  async function rememberBaseline() {
    if (busyRef.current || afterPaths.length === 0) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await trackWorkspaceOperation(pendingWrite, async () => {
        setBaseline(await invoke<BaselineInfo>("set_report_baseline", { kind: "bcs", paths: afterPaths }));
      });
    } catch (cause) { setError(messageFrom(cause)); }
    finally { busyRef.current = false; setBusy(false); }
  }

  function addPaths(side: ComparisonSide, paths: string[]) {
    if (busyRef.current || paths.length === 0) return;
    setFiles((current) => appendComparisonFileBatch(current, side, paths));
    setResult(null);
    setActiveSide(side);
  }

  function clearPaths(side: ComparisonSide) {
    if (busyRef.current) return;
    setFiles((current) => ({ ...current, [side]: [] }));
    setResult(null);
    setActiveSide(side);
  }

  async function chooseFiles(side: ComparisonSide) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const selected = await open({
        multiple: true,
        directory: false,
        filters: [{ name: "Excel БЧС", extensions: ["xlsx"] }],
        title: side === "before" ? "Оберіть БЧС за першу дату" : "Оберіть БЧС за другу дату",
      });
      busyRef.current = false;
      if (selected) addPaths(side, Array.isArray(selected) ? selected : [selected]);
    } catch (cause) {
      setError(messageFrom(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  useNativeFileDrop(active, (event) => {
    const action = nativeFileDropAction(event, busyRef.current);
    setIsDraggingFiles(action.dragging);
    if (busyRef.current || event.type === "leave") return;
    const target = useSavedBaseline ? "after" : comparisonDropSide(event.position, {
      before: beforeCard.current?.getBoundingClientRect(),
      after: afterCard.current?.getBoundingClientRect(),
    }, activeSide, window.devicePixelRatio);
    setActiveSide(target);
    if (action.paths) addPaths(target, action.paths);
  });

  useEffect(() => {
    if (!error) return;
    const timeout = window.setTimeout(() => setError(""), 10_000);
    return () => window.clearTimeout(timeout);
  }, [error]);

  async function compare() {
    if ((!useSavedBaseline && beforePaths.length === 0) || afterPaths.length === 0 || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await trackWorkspaceOperation(pendingWrite, async () => {
        const comparison = await invoke<{ result: ComparisonResult; baseline: BaselineInfo }>("compare_saved_report", {
          request: { kind: "bcs", beforePaths: useSavedBaseline ? [] : beforePaths, afterPaths },
        });
        setResult(comparison.result);
        setBaseline(comparison.baseline);
      });
    } catch (cause) {
      setResult(null);
      setError(messageFrom(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      {error && <Notification kind="error">{error}</Notification>}
      <section className={`comparison-workflow${isDraggingFiles ? " dragging" : ""}`}>
        <div className="comparison-intro">
          <GitCompareArrows size={24} aria-hidden="true" />
          <div>
            <h1>Порівняння БЧС</h1>
            <p>Один файл — БЧС підрозділу або готовий загальний БЧС. Кілька файлів — загальне порівняння підрозділів.</p>
          </div>
        </div>

        <label className="report-option"><input type="checkbox" checked={useSavedBaseline} disabled={busy} onChange={(event) => {
          setUseSavedBaseline(event.target.checked); setResult(null); setActiveSide("after");
        }} />Порівняти з останнім збереженим звітом</label>
        {useSavedBaseline && <p className="baseline-description">{baseline ? `Попередній звіт: ${baseline.date} · ${baseline.label}` : "Попереднього звіту ще немає. Завантажте перший файл і збережіть його як попередній."}</p>}

        <div className={`comparison-file-grid${useSavedBaseline ? " single-file-group" : ""}`}>
          {!useSavedBaseline && <ComparisonFileGroup
            side="before"
            elementRef={beforeCard}
            busy={busy}
            paths={beforePaths}
            active={activeSide === "before" && isDraggingFiles}
            onActivate={() => setActiveSide("before")}
            onChoose={() => void chooseFiles("before")}
            onClear={() => clearPaths("before")}
          />}
          <ComparisonFileGroup
            side="after"
            elementRef={afterCard}
            busy={busy}
            paths={afterPaths}
            active={activeSide === "after" && isDraggingFiles}
            onActivate={() => setActiveSide("after")}
            onChoose={() => void chooseFiles("after")}
            onClear={() => clearPaths("after")}
          />
        </div>

        {isDraggingFiles && <p className="drop-help">Відпустіть файли — вони потраплять у виділений блок.</p>}

        <div className="comparison-actions">
          <span>Файли в кожному блоці мають бути за одну дату.</span>
          {useSavedBaseline && <button className="secondary-button" disabled={busy || afterPaths.length === 0} onClick={() => void rememberBaseline()}>Зберегти як попередній</button>}
          <button className="primary-button" disabled={busy || (!useSavedBaseline && beforePaths.length === 0) || (useSavedBaseline && !baseline) || afterPaths.length === 0} onClick={() => void compare()}>
            {busy && <LoaderCircle className="spin" size={18} />}
            Порівняти
          </button>
        </div>
      </section>

      {result && <ComparisonResults result={result} />}
    </>
  );
}

export default function SummaryApp() {
  const [settings, setSettings] = useState<SummaryBcsSettings>(emptySummaryBcsSettings);
  const [tab, setTab] = useState<AppTab>("summary");
  const [documentType, setDocumentType] = useState<"bcs" | "flight-plan" | "pbd" | "launch" | "payments">("bcs");
  const currentPbd = useRef<PbdSummaryState | null>(null);
  const bcsBody = useRef<HTMLDivElement>(null);
  useEffect(() => { if (bcsBody.current) bcsBody.current.scrollTop = 0; }, [tab]);
  const [planView, setPlanView] = useState<"full" | "previous">("full");
  return (
    <main className="summary-shell">
      <WorkspaceCloseGuard />
      <div className="document-tabs">
        <nav className="summary-document-list" role="tablist" aria-label="Тип документа">
          <button role="tab" aria-selected={documentType === "bcs"} onClick={() => setDocumentType("bcs")}>БЧС</button>
          <button role="tab" aria-selected={documentType === "flight-plan"} onClick={() => setDocumentType("flight-plan")}>План польотів</button>
          <button role="tab" aria-selected={documentType === "pbd"} onClick={() => setDocumentType("pbd")}>ПБД</button>
          <button role="tab" aria-selected={documentType === "launch"} onClick={() => setDocumentType("launch")}>Акт пуску</button>
          <button role="tab" aria-selected={documentType === "payments"} onClick={() => setDocumentType("payments")}>Виплати</button>
        </nav>
        <AnonymizerLauncher />
      </div>
      <SummaryPayWorkspace active={documentType === "payments"} />
      <PbdSummary active={documentType === "pbd"} currentPbd={currentPbd} />
      <LaunchActsWorkspace active={documentType === "launch"} currentPbd={currentPbd} />
      <div className="summary-panel" hidden={documentType !== "bcs"}>
        <nav className="summary-tabs" role="tablist" aria-label="Режим роботи">
          <button role="tab" aria-selected={tab === "summary"} onClick={() => setTab("summary")}>Зведення</button>
          <button role="tab" aria-selected={tab === "housing"} onClick={() => setTab("housing")}>Локації</button>
          <button role="tab" aria-selected={tab === "crews"} onClick={() => setTab("crews")}>Зведення БЧС екіпажів</button>
          <button role="tab" aria-selected={tab === "comparison"} onClick={() => setTab("comparison")}>Порівняння</button>
        </nav>
        <div ref={bcsBody} className="summary-bcs-body" role="tabpanel" hidden={tab !== "summary" && tab !== "housing"}>
          <SummaryWorkflow active={documentType === "bcs" && (tab === "summary" || tab === "housing")} showHousing={tab === "housing"} settings={settings} setSettings={setSettings} />
        </div>
        <div className="summary-bcs-body" role="tabpanel" hidden={tab !== "crews"}>
          <CrewBcsSummary active={documentType === "bcs" && tab === "crews"} savedName={settings.battalionName}
            regimentName={settings.regimentName ?? ""}
            onRegimentChange={(regimentName) => setSettings((current) => ({ ...current, regimentName }))} />
        </div>
        <div className="summary-bcs-body" role="tabpanel" hidden={tab !== "comparison"}>
          <ComparisonWorkflow active={documentType === "bcs" && tab === "comparison"} />
        </div>
      </div>
      <div className="summary-panel" hidden={documentType !== "flight-plan"}>
        <nav className="summary-tabs" role="tablist" aria-label="Обробка планів польотів">
          <button role="tab" aria-selected={planView === "full"} onClick={() => setPlanView("full")}>Зведення планів</button>
          <button role="tab" aria-selected={planView === "previous"} onClick={() => setPlanView("previous")}>Попередній облік</button>
        </nav>
        <div className="summary-flight-body" role="tabpanel" hidden={planView !== "full"}><FlightPlanSummary active={documentType === "flight-plan" && planView === "full"} /></div>
        <div className="summary-flight-body" role="tabpanel" hidden={planView !== "previous"}><CrewRegisterWorkspace mode="summary" active={documentType === "flight-plan" && planView === "previous"} /></div>
      </div>
    </main>
  );
}
