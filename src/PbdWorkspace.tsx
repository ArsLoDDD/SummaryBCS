import { useEditorScroll, type EditorScrollMemory } from "./useEditorScroll";
import { locatePbdPreviewRow } from "./pbdPreviewNavigation";
import { alignPbdImprint, highlightPbdRow, pbdPreviewOptions, PbdEditorTextPages, previewRows } from "./PbdPreviewPages";
import { wordPreviews } from "./wordPreviewQueue";
import { archiveDocument, flushArchive } from "./editorArchive";
import { hasReportContent } from "./documentArchive";
import { editReportFragments } from "./reportFragments";
import ReportTextPicker from "./ReportTextPicker";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { Copy, Download, FileText, LoaderCircle, Minus, Plus, RefreshCw, Search, Settings2, Trash2, Users, X } from "lucide-react";
import ReportDateControl from "./ReportDateControl";
import PbdSignerPicker from "./PbdSignerPicker";
import { pbdSignerDefaults } from "./documentSigner";
import type { DocumentRequisites } from "./documentRequisites";
import { PbdWordImport } from "./PbdWordImport";
import { PbdParametersDialog } from "./PbdReportDate";
import { copyPbdToDate } from "./pbdDateCopy";
import { PbdCrewOverviewDialog } from "./PbdCrewOverviewDialog";
import { editorPersonnelOverview } from "./pbdPersonnelOverview";
import { EditorDialog } from "./EditorDialog";
import { notifyTransient, useTransientNotification } from "./notifications";
import PbdStructuredEditor from "./PbdStructuredEditor";
import PbdSectionFactsEditor, { pbdFactFieldIsControlled } from "./PbdSectionFactsEditor";
import PbdKspReference, { PBD_KSP_KEYS } from "./PbdKspReference";
import { PBD_STRUCTURED_BLOCKS } from "./pbdStructured";
import { validCrewDate } from "./crewRegister";
import type { SharedEditorBridge } from "./editorShared";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";
import { registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";
import {
  PBD_TEXT_LIMIT, PBD_PARAMETER_FIELDS, PBD_SECTIONS, buildPbdDocument, buildPbdPreview, createPbdEvent, createPbdShelling,
  createPbdWorkspace, editPbdParameters, fillEmptyPbdCounts, initialPbdDate, openPbdDate, pbdBattalionDefaults, pbdDisplayDate, pbdDocumentPages, pbdDocumentText,
  pbdParametersOf, rememberPbdParameters, savedPbdParameters, pbdValidationIssues, pbdFileName, pbdParticipants, pbdPeriod, restorePbdWorkspace,
  setPbdCountDefaults, updatePbdDay, validatePbdDraftPayload, withPbdCountDefaults, type PbdDay, type PbdEvent, type PbdField,
  type PbdIssueTarget, type PbdParticipant, type PbdWorkspaceState,
} from "./pbdModel";
import "./pbd.css";
import "./crewRegister.css";

const DRAFT_VARIANT = "pbd-editor";
const ZOOM_STEPS = [50, 60, 70, 80, 90, 100, 110, 125];
const nativeAvailable = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const errorMessage = (error: unknown) => typeof error === "string" ? error : error instanceof Error ? error.message : "Не вдалося виконати дію.";

/** A bad or unreadable draft must reject, never replace it with a fresh report. */
export async function readPbdWorkspace(load: () => Promise<string | null>, unitName: string, date = initialPbdDate(), settings?: DocumentRequisites): Promise<PbdWorkspaceState> {
  const payload = await load();
  if (payload === null) return createPbdWorkspace(date, unitName, settings);
  const stored = restorePbdWorkspace(JSON.parse(payload));
  return openPbdDate(stored, stored.selectedDate, unitName, settings);
}

export function filterPbdParticipants(people: readonly PbdParticipant[], query: string): PbdParticipant[] {
  const terms = query.toLocaleLowerCase("uk").trim().split(/\s+/u).filter(Boolean);
  return people.filter((person) => {
    const text = [person.fullName, person.rank, person.position, person.callsign, person.unitName].join(" ").toLocaleLowerCase("uk");
    return terms.every((term) => text.includes(term));
  });
}

export function PbdFields({ fields, values, disabled, onChange }: {
  fields: readonly PbdField[]; values: Record<string, string>; disabled: boolean;
  onChange: (key: string, value: string) => void;
}) {
  return <div className="pbd-field-grid">{fields.map((field) => <label className={field.multiline ? "pbd-field pbd-field-wide" : "pbd-field"} key={field.key}>
    <span>{field.label}{field.required && <span className="pbd-required" aria-label="обов’язково"> *</span>}</span>
    {field.multiline ? <textarea aria-label={field.label} rows={3} maxLength={PBD_TEXT_LIMIT} value={values[field.key] ?? ""} disabled={disabled} onChange={(event) => onChange(field.key, event.target.value)} />
      : <input aria-label={field.label} inputMode={field.numeric ? "numeric" : undefined} value={values[field.key] ?? ""} disabled={disabled}
          onFocus={(event) => { if (field.numeric && event.currentTarget.value === "0") event.currentTarget.select(); }}
          onChange={(event) => onChange(field.key, event.target.value)} />}
  </label>)}</div>;
}

/** Only the picker's confirmed text creates an event. The saved draft owns its copy. */
export function PbdEventFromCatalog({ date, data, unitName, office, disabled, onOpenSettings, onConfirm }: {
  onOpenSettings?: () => void;
  date: string; data?: SharedEditorBridge["data"]; unitName: string; office?: string; disabled: boolean; onConfirm: (event: PbdEvent) => void;
}) {
  return <ReportTextPicker key={date} date={date} onOpenSettings={onOpenSettings} buttonLabel="Додати задачу" office={office} data={data} unitName={unitName}
    column="pbdText" value="" disabled={disabled} onChange={(text, fragments) => {
      if (!disabled && text.trim()) onConfirm({ ...createPbdEvent(date), text, ...(fragments?.length ? { fragments } : {}) });
    }} />;
}

export default function PbdWorkspace({ source, onOpenData, onOpenSignerSettings, active = true, onSharedState, onOpenImported, linkedDate, onLinkHandled, onCreateJournalEntry }: {
  source: SharedEditorBridge | null; onOpenData: () => void; onOpenSignerSettings?: () => void; active?: boolean;
  onSharedState?: (state: PbdWorkspaceState | null) => void; onOpenImported?: () => void;
  linkedDate?: string | null; onLinkHandled?: () => void; onCreateJournalEntry?: (date: string) => void;
}) {
  const native = nativeAvailable();
  const sourceSettings = source?.ready && !source.blocked ? source.documentRequisites : undefined;
  const [workspace, setWorkspace] = useState(() => createPbdWorkspace(initialPbdDate(), source?.unitName ?? "", sourceSettings));
  const [ready, setReady] = useState(!native);
  const [loadBlocked, setLoadBlocked] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "error">("saved");
  const [notice, setNotice] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  useTransientNotification(notice?.kind, notice?.text, notice);
  const [parametersOpen, setParametersOpen] = useState(false);
  const [signerPending, setSignerPending] = useState(false);
  function closeParameters() {
    setSignerPending(false);
    setParametersOpen(false);
  }
  const [crewOverviewOpen, setCrewOverviewOpen] = useState(false);
  const [peopleEventId, setPeopleEventId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [deleteEventId, setDeleteEventId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(80);
  const [narrowView, setNarrowView] = useState<"document" | "editor">("editor");
  const newEventId = useRef<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState("");
  useTransientNotification(previewError ? "error" : null, previewError ? `${previewError} Відкрито текстовий перегляд.` : "");
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importRevision, setImportRevision] = useState(0);
  const importedPaths = useRef(new Map<string, string>());
  const previewRef = useRef<HTMLDivElement>(null);
  const crewsRef = useRef<HTMLDetailsElement>(null);
  const [previewScroll] = useState<EditorScrollMemory>(() => new Map());
  const { bindings: viewport, element: previewArea, restore: restorePreview } = useEditorScroll(previewScroll, workspace.selectedDate);
  const readPromise = useRef<Promise<PbdWorkspaceState> | null>(null);
  const exportPromise = useRef<Promise<void> | null>(null);
  const previewGeneration = useRef(0);
  const saveGeneration = useRef(0);
  const browserInitialized = useRef(Boolean(source?.ready));
  // The tab mounts in the background, sometimes before settings have been entered.
  const unseenNewReport = useRef(!native && !active);
  const readyRef = useRef(ready);
  const blockedRef = useRef(loadBlocked);
  readyRef.current = ready;
  blockedRef.current = loadBlocked;
  const saveQueue = useMemo(() => new WorkspaceSaveQueue((payload) => invoke<void>("save_workspace_draft", {
    variant: DRAFT_VARIANT, payload: validatePbdDraftPayload(payload),
  })), []);
  const payload = useMemo(() => JSON.stringify(workspace), [workspace]);
  const committedImport = useRef<string | null>(null);
  const latestPayload = useRef(payload);
  latestPayload.current = payload;
  const storedDay = workspace.days[workspace.selectedDate];
  const day = useMemo(() => withPbdCountDefaults(storedDay), [storedDay]);
  const preview = useMemo(() => buildPbdPreview(day), [day]);
  const builtDocument = preview.document;
  const [rendered, setRendered] = useState<typeof builtDocument>();
  const [focus, setFocus] = useState<{ preview: typeof preview; issue: PbdIssueTarget }>();
  const personnel = useMemo(() => active && crewOverviewOpen ? editorPersonnelOverview(day, builtDocument) : [],
    [active, crewOverviewOpen, day, builtDocument]);
  const issues = useMemo(() => pbdValidationIssues(day), [day]);
  const archivedDays = useRef<Record<string, PbdDay>>({});
  const queueChangedDays = useCallback((days: PbdWorkspaceState["days"]) => {
    const before = archivedDays.current;
    if (before === days) return;
    archivedDays.current = days;
    for (const current of Object.values(days)) {
      if (before[current.date] === current) continue;
      if (!hasReportContent(current)) continue;
      archiveDocument("pbd:" + current.date, () => ({ kind: "pbd", date: current.date, document: buildPbdDocument(current) }));
    }
  }, []);
  useEffect(() => {
    if (native && ready && !loadBlocked) queueChangedDays(workspace.days);
  }, [native, ready, loadBlocked, workspace.days, queueChangedDays]);
  const period = pbdPeriod(workspace.selectedDate);
  const participants = useMemo(() => source?.ready && !source.blocked ? pbdParticipants(source.data) : [], [source]);
  const shownPeople = useMemo(() => filterPbdParticipants(participants, query), [participants, query]);
  const uavTypes = useMemo(() => {
    const selected = day.structured?.strips.flatMap((strip) => strip.crews.map((crew) => crew.uavKind ?? "")) ?? [];
    return selected.some((type) => type.trim()) ? selected : source?.data.blocks.filter((block) => block.kind === "crew").map((block) => block.uavType) ?? [];
  }, [day.structured, source?.data]);
  const peopleEvent = day.events.find((event) => event.id === peopleEventId);
  const disabled = !ready || loadBlocked || exporting || importing || Boolean(source?.busy);
  const sourceUnitName = source?.unitName ?? "";
  const savedParameters = savedPbdParameters(workspace, sourceUnitName);
  const printed = pbdParametersOf(day);
  const canRemember = Object.entries(printed.values).some(([key, value]) => value.trim() && value !== savedParameters?.values[key]);
  const canRestore = savedParameters && Object.entries(savedParameters.values).some(([key, value]) => value !== (day.values[key] ?? ""));
  const eventLimitReached = day.events.length >= 1_000;
  useEffect(() => {
    const id = newEventId.current;
    if (!active || !id) return;
    newEventId.current = null;
    const card = document.getElementById("pbd-event-" + id);
    card?.scrollIntoView({ block: "center" });
    card?.querySelector<HTMLInputElement>('input[type="time"]')?.focus({ preventScroll: true });
  }, [active, day.events]);

  useEffect(() => {
    if (!active || !linkedDate || !ready || exporting || source?.busy) return;
    if (!loadBlocked && Object.hasOwn(workspace.days, linkedDate)) {
      // A journal link can only select an existing report. Never create a day.
      setWorkspace((current) => ({ ...current, selectedDate: linkedDate }));
      setPeopleEventId(null); closeParameters();
    } else setNotice({ kind: "error", text: "Пов’язане ПБД недоступне." });
    onLinkHandled?.();
  }, [active, linkedDate, ready, exporting, source?.busy, loadBlocked, workspace.days, onLinkHandled]);

  useEffect(() => {
    onSharedState?.(ready && !loadBlocked ? workspace : null);
  }, [onSharedState, ready, loadBlocked, workspace]);

  useEffect(() => {
    if (!native) {
      if (source?.ready && !browserInitialized.current) {
        browserInitialized.current = true;
        setWorkspace((current) => updatePbdDay(current, (report) => ({
          ...report, values: {
            ...pbdBattalionDefaults(sourceSettings), ...report.values, unit_short_name: report.values.unit_short_name?.trim() || sourceUnitName,
            ...(Object.keys(report.values).some((key) => key.startsWith("signer_")) ? {} : pbdSignerDefaults(sourceSettings)),
          },
        })));
      }
      return;
    }
    if (!source?.ready || readyRef.current) return;
    let disposed = false;
    if (!readPromise.current) readPromise.current = readPbdWorkspace(
      async () => {
        const payload = await invoke<string | null>("load_workspace_draft", { variant: DRAFT_VARIANT });
        unseenNewReport.current = payload === null;
        return payload;
      }, sourceUnitName, initialPbdDate(), sourceSettings,
    );
    void readPromise.current.then((restored) => {
      if (disposed) return;
      setWorkspace(restored);
      setLoadBlocked(false);
      setNotice(null);
      setSaveStatus("saved");
    }).catch((error: unknown) => {
      if (disposed) return;
      setLoadBlocked(true);
      setNotice({ kind: "error", text: `${errorMessage(error)} Початкову чернетку ПБД не змінено. Повторіть завантаження.` });
    }).finally(() => { if (!disposed) setReady(true); });
    return () => { disposed = true; };
  }, [native, source?.ready, sourceUnitName, sourceSettings, loadAttempt]);

  useEffect(() => {
    if (!active || !ready || loadBlocked || !unseenNewReport.current) return;
    unseenNewReport.current = false;
    // Recheck defaults once, before the first edit. Never do this on restore or when returning to the tab.
    setWorkspace((current) => updatePbdDay(current, (report) => {
      const values = Object.fromEntries(Object.entries(report.values).filter(([key]) => !key.startsWith("signer_")));
      return { ...report, values: { ...values, ...pbdBattalionDefaults(sourceSettings), ...pbdSignerDefaults(sourceSettings) } };
    }));
  }, [active, ready, loadBlocked, sourceSettings]);

  useEffect(() => {
    if (!native || !ready || loadBlocked) return;
    const generation = ++saveGeneration.current;
    const committed = committedImport.current;
    committedImport.current = null;
    if (committed === payload) {
      setSaveStatus("saved");
      return;
    }
    setSaveStatus("saving");
    void saveQueue.enqueue(payload)
      .then(() => { if (generation === saveGeneration.current) setSaveStatus("saved"); })
      .catch((error: unknown) => {
        if (generation !== saveGeneration.current) return;
        setSaveStatus("error");
        setNotice({ kind: "error", text: "Зміни ПБД ще не збережені: " + errorMessage(error) });
      });
  }, [native, ready, loadBlocked, payload, saveQueue]);

  useEffect(() => {
    if (!native) return;
    return registerWorkspaceFlush(async () => {
      // The archive and draft normally drain in parallel. A pending import
      // can publish its file after that first archive drain has finished.
      const operation = exportPromise.current;
      if (operation) {
        await operation;
        await flushArchive();
      }
      if (!readyRef.current || blockedRef.current) return;
      await saveQueue.enqueue(latestPayload.current);
      await saveQueue.flush();
    });
  }, [native, saveQueue]);

  useEffect(() => {
    const generation = ++previewGeneration.current;
    if (!native || !ready || loadBlocked || !active || !previewRef.current) {
      if (!active) {
        previewRef.current?.replaceChildren();
        setFocus(undefined);
        setRendered(undefined);
      }
      setPreviewBusy(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setPreviewBusy(true);
      setPreviewError("");
      void wordPreviews.enqueue(async () => {
        if (cancelled || generation !== previewGeneration.current) return;
        const bytes = await invoke<number[]>("pbd_render_document", { document: builtDocument });
        if (cancelled || generation !== previewGeneration.current) return;
        const { renderAsync } = await import("docx-preview");
        if (cancelled || generation !== previewGeneration.current) return;
        const staging = document.createElement("div");
        await renderAsync(new Blob([new Uint8Array(bytes)]), staging, staging, pbdPreviewOptions);
        if (cancelled || generation !== previewGeneration.current || !previewRef.current) return;
        alignPbdImprint(staging);
        previewRef.current.replaceChildren(...staging.childNodes);
        restorePreview();
        setRendered(builtDocument);
      }).catch((error: unknown) => {
        if (!cancelled && generation === previewGeneration.current) setPreviewError(`Перегляд не оновлено: ${errorMessage(error)}`);
      }).finally(() => { if (!cancelled && generation === previewGeneration.current) setPreviewBusy(false); });
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [native, ready, loadBlocked, active, builtDocument, previewAttempt, restorePreview]);

  useEffect(() => {
    if (!active || !focus || focus.preview !== preview || !previewArea.current) return;
    const word = native && !previewError;
    if (word && rendered !== preview.document) return;
    const { elements, rows } = previewRows(previewArea.current, word);
    const row = elements[locatePbdPreviewRow(rows, preview, focus.issue)];
    if (row) return highlightPbdRow(row);
    notifyTransient("warning", "Не вдалося знайти цей рядок у перегляді документа.");
  }, [active, focus, native, preview, previewArea, previewError, rendered]);

  function changeDay(update: (current: PbdDay) => PbdDay) {
    if (disabled) return;
    setWorkspace((current) => updatePbdDay(current, update));
  }
  function showCrewRecords() {
    const section = crewsRef.current;
    if (!section) return;
    section.open = true;
    section.querySelector("summary")?.focus({ preventScroll: true });
    section.scrollIntoView({ block: "start" });
  }
  const changeValue = (key: string, value: string) => changeDay((current) => ({ ...current, values: { ...current.values, [key]: value } }));
  const changeEvent = (id: string, patch: Partial<PbdEvent>) => changeDay((current) => ({ ...current, events: current.events.map((event) => event.id === id ? { ...event, ...patch } : event) }));
  function changeParameter(key: string, value: string) {
    if (!disabled) setWorkspace((current) => editPbdParameters(current, sourceUnitName, { [key]: value }));
  }
  async function saveParameters() {
    if (!native || (saveStatus === "saved" && !saveQueue.hasPending)) return;
    try {
      await saveQueue.enqueue(latestPayload.current);
      await saveQueue.flush();
      setSaveStatus("saved");
    } catch (error) {
      setSaveStatus("error");
      throw new Error("Не вдалося зберегти параметри ПБД. " + errorMessage(error));
    }
  }
  function changeDate(date: string) {
    if (disabled) return;
    try {
      if (!validCrewDate(date)) throw new Error("Вкажіть коректну дату ПБД від 2000 до 2200 року.");
      // Validate/create synchronously: exceptions in a React state updater
      // would otherwise escape this event handler and unmount the editor.
      const next = openPbdDate(workspace, date, sourceUnitName, sourceSettings);
      setWorkspace(next);
      setPeopleEventId(null); closeParameters(); setNotice(null);
    } catch (error: unknown) { setNotice({ kind: "error", text: errorMessage(error) }); }
  }
  function addEvent(event: PbdEvent) {
    if (disabled || eventLimitReached || event.date !== day.date) return;
    newEventId.current = event.id;
    setNarrowView("editor");
    changeDay((current) => current.date === event.date ? { ...current, events: [...current.events, event] } : current);
  }
  function removeEvent(id: string) {
    changeDay((current) => ({ ...current, events: current.events.filter((event) => event.id !== id) }));
    setDeleteEventId(null);
  }
  function retryLoad() {
    readPromise.current = null;
    readyRef.current = false;
    setReady(false);
    setLoadBlocked(false);
    setLoadAttempt((current) => current + 1);
  }
  async function retrySave() {
    setSaveStatus("saving");
    try { await saveQueue.enqueue(latestPayload.current); await saveQueue.flush(); setSaveStatus("saved"); }
    catch { setSaveStatus("error"); }
  }
  async function copyDocument() {
    try {
      if (!navigator.clipboard) throw new Error("Буфер обміну недоступний.");
      await navigator.clipboard.writeText(pbdDocumentText(day));
      setNotice({ kind: "success", text: "Текст донесення скопійовано." });
    } catch { setNotice({ kind: "error", text: "Не вдалося скопіювати текст." }); }
  }
  function commitDay(create: () => PbdWorkspaceState, path?: string) {
    if (disabled || exportPromise.current) return Promise.reject(new Error("Дочекайтеся завершення збереження."));
    return trackWorkspaceOperation(exportPromise, async () => {
      setImporting(true);
      try {
        const next = create();
        const date = next.selectedDate;
        const nextPayload = JSON.stringify(next);
        // Do not publish a new day or overwrite an archive if saving fails.
        if (native) await saveQueue.enqueue(nextPayload);
        else validatePbdDraftPayload(nextPayload);
        if (nextPayload !== latestPayload.current) committedImport.current = nextPayload;
        latestPayload.current = nextPayload;
        unseenNewReport.current = false;
        if (path) importedPaths.current.set(date, path);
        else importedPaths.current.delete(date);
        if (native) queueChangedDays(next.days);
        previewScroll.delete(date);
        setWorkspace(next);
        setImportRevision((revision) => revision + 1);
        setNarrowView("editor");
        setNotice(null);
      } finally { setImporting(false); }
    });
  }
  async function importDay(imported: PbdDay, path: string, replace: boolean) {
    if (workspace.days[imported.date] && !replace) throw new Error("Підтвердьте заміну наявної чернетки.");
    await commitDay(() => updatePbdDay(openPbdDate(workspace, imported.date, ""), () => imported), path);
    onOpenImported?.();
  }
  async function copyDay(date: string, replace: boolean) {
    await commitDay(() => copyPbdToDate(workspace, date, replace), importedPaths.current.get(day.date));
    setNotice({ kind: "success", text: "Відкрито копію ПБД за " + pbdDisplayDate(date) + ". Перевірте номер і події за нову добу." });
  }
  function exportDocument() {
    if (disabled || !native || issues.length) return;
    const snapshot = day;
    const operation = trackWorkspaceOperation(exportPromise, async () => {
      setExporting(true); setNotice(null);
      try {
        await saveQueue.enqueue(latestPayload.current); await saveQueue.flush();
        const sourcePath = importedPaths.current.get(snapshot.date);
        const defaultPath = snapshot.importedWord ? pbdFileName(snapshot).replace(/\.docx$/u, " (ред.).docx") : pbdFileName(snapshot);
        const selected = await save({ title: "Зберегти підсумкове бойове донесення", defaultPath, filters: [{ name: "Документ Word", extensions: ["docx"] }] });
        if (!selected) return;
        const outputPath = /\.docx$/iu.test(selected) ? selected : `${selected}.docx`;
        const fileKey = (file: string) => file.replaceAll("\\", "/").normalize().toLowerCase();
        if (sourcePath && fileKey(sourcePath) === fileKey(outputPath)) {
          throw new Error("Для відредагованого донесення виберіть інше ім’я або папку.");
        }
        const path = await invoke<string>("pbd_export_document", { document: buildPbdDocument(snapshot), outputPath });
        setNotice({ kind: "success", text: `Донесення збережено: ${path}` });
      } catch (error: unknown) {
        setNotice({ kind: "error", text: errorMessage(error) });
        throw error;
      } finally { setExporting(false); }
    });
    void operation.catch(() => undefined);
  }

  return <section className="pbd-workspace" aria-label="Підсумкове бойове донесення">
    <header className="pbd-heading"><div><h2>ПБД</h2><p>Підсумкове бойове донесення · {day.values.unit_short_name || sourceUnitName || "підрозділ не вказано"}</p></div>
      <div className="pbd-heading-actions">
      {native && <PbdWordImport active={active} windowDrop={Boolean(onOpenImported)} disabled={disabled} workspace={workspace} unitName={sourceUnitName} apply={importDay}/>}
      <ReportDateControl value={workspace.selectedDate} onChange={changeDate} disabled={disabled} label="Дата донесення" previousLabel="Попередня дата ПБД" nextLabel="Наступна дата ПБД" />
      </div>
    </header>
    <div className="pbd-toolbar"><span className="pbd-period">{pbdDisplayDate(period.startDate)} {period.startTime} – {pbdDisplayDate(period.endDate)} {period.endTime}</span>
      <button type="button" className="crew-button" disabled={disabled} onClick={() => setParametersOpen(true)}><Settings2 size={16} />Параметри ПБД</button>
      <button type="button" className="crew-button" disabled={disabled} onClick={() => setCrewOverviewOpen(true)}><Users size={16} />Особовий склад</button>
      <PbdEventFromCatalog date={day.date} onOpenSettings={onOpenSignerSettings} data={source?.ready && !source.blocked ? source.data : undefined}
        office={day.values.ksp_name} unitName={day.values.unit_short_name || sourceUnitName} disabled={disabled || eventLimitReached} onConfirm={addEvent} />
      {onCreateJournalEntry && <button type="button" className="crew-button" disabled={disabled}
        onClick={() => onCreateJournalEntry(day.date)}>Запис у ЖБД</button>}
      <button type="button" className="crew-button primary" disabled={disabled || !native || issues.length > 0} title={!native ? "Експорт DOCX доступний у встановленій програмі." : issues[0]?.message} onClick={exportDocument}><Download size={16} />{exporting ? "Збереження…" : "Експортувати Word"}</button>
      <span className={`pbd-save-status ${saveStatus === "error" ? "is-error" : ""}`} role="status">{!ready ? "Завантаження…" : loadBlocked ? "Чернетку не відкрито" : !native ? "Вебперегляд · без збереження на диск" : saveStatus === "saving" ? "Збереження…" : saveStatus === "error" ? "Не вдалося зберегти зміни" : "Збережено"}</span>
      {saveStatus === "error" && !loadBlocked && <button type="button" className="crew-button" onClick={() => void retrySave()}><RefreshCw size={15} />Повторити збереження</button>}
      {loadBlocked && <button type="button" className="crew-button" onClick={retryLoad}><RefreshCw size={15} />Повторити завантаження</button>}
    </div>
    <div className="pbd-narrow-tabs" role="tablist" aria-label="Відображення ПБД"><button role="tab" aria-selected={narrowView === "editor"} onClick={() => setNarrowView("editor")}><Settings2 size={15} />Заповнення</button><button role="tab" aria-selected={narrowView === "document"} onClick={() => setNarrowView("document")}><FileText size={15} />Документ</button></div>
    <div className={`pbd-layout pbd-show-${narrowView}`}>
      <aside key={importRevision} className="pbd-controls" aria-label="Заповнення донесення">
        {issues.length > 0 && <details className="pbd-validation"><summary>Перед експортом потрібно заповнити · {issues.length}</summary><ul>
          {issues.map((issue, index) => <li key={index}>
            <button type="button" className="pbd-show-issue" title="Показати у перегляді" onClick={() => {
              setNarrowView("document");
              setFocus({ preview, issue });
            }}>
              <Search size={14} aria-hidden /><span>{issue.message}</span>
            </button>
          </li>)}
        </ul></details>}
        <PbdStructuredEditor key={day.date} day={day} crewsRef={crewsRef} data={source?.ready && !source.blocked ? source.data : null} source={source} onOpenData={onOpenData} participants={participants} disabled={disabled} onChange={(structured) => changeDay((current) => ({ ...current, structured }))} onValue={changeValue} />
        <section className="pbd-section pbd-events"><header><div><h3>Події за звітний період</h3><small>До документа входять тільки позначені події.</small></div><button type="button" className="crew-button" disabled={disabled || eventLimitReached} onClick={() => addEvent(createPbdEvent(day.date))}><Plus size={16} />Подія</button></header>
          {eventLimitReached && <p role="status" className="pbd-empty">У донесенні вже 1000 подій. Щоб додати нову, звільніть місце.</p>}
          {day.events.map((event, index) => <article id={"pbd-event-" + event.id} className={`pbd-event ${!event.included ? "is-excluded" : ""}`} key={event.id}><header><label className="pbd-check"><input type="checkbox" aria-label={`Включити подію ${index + 1} у ПБД`} checked={event.included} disabled={disabled} onChange={(input) => changeEvent(event.id, { included: input.target.checked })} /><strong>Подія {index + 1}</strong></label><button type="button" className="pbd-icon-danger" aria-label={`Видалити подію ${index + 1}`} disabled={disabled} onClick={() => event.text.trim() || event.participants.length ? setDeleteEventId(event.id) : removeEvent(event.id)}><Trash2 size={16} /></button></header>
            <div className="pbd-event-time"><label className="pbd-field"><span>Дата події</span><input type="date" aria-label={`Дата події ${index + 1}`} value={event.date} disabled={disabled} onChange={(input) => changeEvent(event.id, { date: input.target.value })} /></label><label className="pbd-field"><span>Час події</span><input type="time" aria-label={`Час події ${index + 1}`} value={event.time} disabled={disabled} onChange={(input) => changeEvent(event.id, { time: input.target.value })} /></label></div>
            <label className="pbd-field"><span>Зміст події</span><textarea rows={3} aria-label={`Зміст події ${index + 1}`} maxLength={PBD_TEXT_LIMIT} value={event.text} disabled={disabled} placeholder="Що відбулося за звітний період" onChange={(input) => changeEvent(event.id, { text: input.target.value,
              fragments: editReportFragments(event.text, input.target.value, event.fragments, PBD_TEXT_LIMIT) })} /></label>
            <div className="pbd-event-people"><ReportTextPicker data={source?.ready && !source.blocked ? source.data : undefined} column="pbdText" office={day.values.ksp_name} unitName={day.values.unit_short_name || sourceUnitName} value={event.text} disabled={disabled}
              date={event.date || day.date} fragments={event.fragments} onOpenSettings={onOpenSignerSettings}
              onChange={(text, fragments) => changeEvent(event.id, { text, fragments })} /><button type="button" className="crew-button" disabled={disabled} onClick={() => { setQuery(""); setPeopleEventId(event.id); }}><Users size={15} />Особовий склад · {event.participants.length}</button>{event.participants.map((person) => <span className="pbd-person-chip" key={person.id}><span>{person.fullName}</span><button type="button" aria-label={`Прибрати ${person.fullName} з події`} disabled={disabled} onClick={() => changeEvent(event.id, { participants: event.participants.filter((item) => item.id !== person.id) })}><X size={13} /></button></span>)}</div>
            {event.fragments?.some(({ fill }) => fill?.people?.length || fill?.additional?.length) &&
              <small className="pbd-task-note">Імена в тексті й список «Особовий склад» редагуються окремо. Перевірте учасників перед експортом.</small>}
          </article>)}
          {!day.events.length && <p className="pbd-empty">Події ще не додані. Додайте подію та за потреби оберіть залучених людей.</p>}
        </section>
        <details className="pbd-section"><summary>Таблиця обстрілів · {day.shellings.length}</summary><div className="pbd-section-content"><button type="button" className="crew-button" disabled={disabled} onClick={() => changeDay((current) => ({ ...current, shellings: [...current.shellings, createPbdShelling()] }))}><Plus size={15} />Додати обстріл</button>{day.shellings.map((row, index) => <article className="pbd-shelling" key={row.id}><header><strong>Обстріл {index + 1}</strong><button type="button" className="pbd-icon-danger" aria-label={`Видалити обстріл ${index + 1}`} disabled={disabled} onClick={() => changeDay((current) => ({ ...current, shellings: current.shellings.filter((item) => item.id !== row.id) }))}><Trash2 size={16} /></button></header>{([['time','Час'],['shellingType','Тип обстрілу'],['target','Об’єкт / населений пункт'],['direction','Напрямок та характер'],['response','Вжиті заходи / втрати']] as const).map(([key,label]) => <label className="pbd-field" key={key}><span>{label}</span><input type={key === "time" ? "time" : "text"} aria-label={`${label}, обстріл ${index + 1}`} value={row[key]} disabled={disabled} onChange={(input) => changeDay((current) => ({ ...current, shellings: current.shellings.map((item) => item.id === row.id ? { ...item, [key]: input.target.value } : item) }))} /></label>)}</article>)}</div></details>
        {PBD_SECTIONS.map((section) => {
          const counts = section.fields.filter((field) => field.numeric);
          const empty = counts.filter(({ key }) => !day.values[key]?.trim()).length;
          return <details className="pbd-section" key={section.id}><summary>{section.title}</summary><div className="pbd-section-content">
            {counts.length > 0 && <div className="pbd-count-actions">
              <button type="button" className="crew-button" aria-label={"Заповнити порожні нулями · " + section.title}
                disabled={disabled || !empty} onClick={() => changeDay((current) => fillEmptyPbdCounts(current, section))}>
                Заповнити порожні нулями
              </button>
              <span role="status">Заповнено {counts.length - empty} із {counts.length}</span>
            </div>}
            {!day.importedWord && (section.id === "situation" || section.id === "actions") && <PbdSectionFactsEditor section={section.id} day={day} uavTypes={uavTypes} disabled={disabled} onChange={(facts) => changeDay((current) => ({ ...current, facts }))} />}
            {section.id === "actions" && <button type="button" className="crew-button pbd-show-crews" onClick={showCrewRecords}>
              <Users size={15} />3.3. Склад екіпажів, час і вильоти
            </button>}
            <PbdFields fields={section.fields.filter((field) => !PBD_STRUCTURED_BLOCKS.some((key) => key === field.key) && (day.importedWord || !pbdFactFieldIsControlled(field.key)))} values={day.values} disabled={disabled} onChange={changeValue} />
          </div></details>;
        })}
        {day.importNotes && <details className="pbd-section">
          <summary>Фрагменти для перевірки після імпорту</summary>
          <div className="pbd-section-content">
            <label className="pbd-field">Збережено в чернетці. Щоб додати текст до ПБД, скопіюйте його у відповідний розділ.
              <textarea readOnly rows={6} value={day.importNotes} aria-label="Текст поза шаблоном ПБД" />
            </label>
          </div>
        </details>}
      </aside>
      <section className="pbd-preview-panel" aria-label="Перегляд документа ПБД"><header>
        <span><FileText size={16} />Документ за {pbdDisplayDate(day.date)}{previewBusy && <LoaderCircle className="spin" size={15} aria-label="Оновлення перегляду" />}{previewError && <small className="pbd-preview-stale" role="status">Перегляд не оновлено</small>}</span>
        <div className="pbd-preview-actions"><button type="button" className="crew-button icon" title="Скопіювати текст донесення" aria-label="Скопіювати текст донесення" disabled={disabled} onClick={() => void copyDocument()}><Copy size={15} /></button><button type="button" className="crew-button icon" aria-label="Оновити перегляд ПБД" disabled={!native || !ready || loadBlocked} onClick={() => setPreviewAttempt((value) => value + 1)}><RefreshCw size={15} /></button><button type="button" className="crew-button icon" aria-label="Зменшити масштаб ПБД" disabled={zoom <= ZOOM_STEPS[0]} onClick={() => setZoom(ZOOM_STEPS[Math.max(0, ZOOM_STEPS.indexOf(zoom) - 1)])}><Minus size={15} /></button><output aria-label="Масштаб ПБД">{zoom}%</output><button type="button" className="crew-button icon" aria-label="Збільшити масштаб ПБД" disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} onClick={() => setZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, ZOOM_STEPS.indexOf(zoom) + 1)])}><Plus size={15} /></button></div></header>
        <div className="pbd-preview-viewport" ref={viewport.ref} onScroll={(event) => {
          if (active && (!native || previewRef.current?.hasChildNodes())) viewport.onScroll(event);
        }}>
          {native && <div ref={previewRef} hidden={!!previewError} className="pbd-word-preview" style={{ zoom: zoom / 100 } as CSSProperties} />}
          {(!native || previewError) && <div className="pbd-browser-preview">
              {!native && <p>Текстовий перегляд. Точний Word-перегляд та експорт доступні у встановленій програмі.</p>}
              <PbdEditorTextPages pages={pbdDocumentPages(day)} fontSize={zoom / 5} />
            </div>}
        </div>
      </section>
    </div>
    {active && crewOverviewOpen && <PbdCrewOverviewDialog date={pbdDisplayDate(day.date)}
      rows={personnel} onClose={() => setCrewOverviewOpen(false)} />}
    {parametersOpen && <PbdParametersDialog workspace={workspace} disabled={disabled}
      signerPending={signerPending} onClose={closeParameters} onCopy={copyDay} onSave={saveParameters}>
      <label className="pbd-check pbd-count-defaults">
        <input type="checkbox" checked={Boolean(workspace.zeroNewCounts)} disabled={disabled || signerPending} onChange={(event) => {
          const enabled = event.target.checked;
          setWorkspace((current) => setPbdCountDefaults(current, enabled));
        }} />
        <span>Ставити 0 у порожніх полях розділів 1, 6.1 та 6.2
          <small>При ввімкненні заповнюється поточне донесення, надалі — лише нові дати. Введені числа зберігаються.</small>
        </span>
      </label>
      {(canRemember || canRestore) && <div className="pbd-inline-actions">
        {canRestore && <button type="button" className="crew-button" disabled={disabled || signerPending}
          onClick={() => changeDay((current) => ({ ...current, ...savedParameters,
            values: { ...current.values, ...savedParameters.values },
            kspPositionId: PBD_KSP_KEYS.some((key) => key in savedParameters.values) ? savedParameters.kspPositionId : current.kspPositionId }))}>
          Підставити збережені реквізити</button>}
        {canRemember && <button type="button" className="crew-button" disabled={disabled || signerPending}
          onClick={() => setWorkspace((current) => rememberPbdParameters(current, sourceUnitName))}>
          Запам’ятати реквізити цього ПБД</button>}
      </div>}
      <PbdFields fields={PBD_PARAMETER_FIELDS.filter((field) => !PBD_KSP_KEYS.includes(field.key) && !field.key.startsWith("signer_"))} values={day.values} disabled={disabled} onChange={changeParameter} />
      <PbdSignerPicker key={day.date} settings={sourceSettings} values={day.values} onPendingChange={setSignerPending}
        onOpenSignerSettings={onOpenSignerSettings && (() => { closeParameters(); onOpenSignerSettings(); })}
        date={pbdDisplayDate(day.date)} disabled={disabled} onApply={(fields) => changeDay((current) => ({ ...current, values: { ...current.values, ...fields } }))}>
        <PbdFields fields={PBD_PARAMETER_FIELDS.filter((field) => field.key.startsWith("signer_"))} values={day.values} disabled={disabled} onChange={changeValue} />
      </PbdSignerPicker>
      {day.importedWord && !day.kspPositionId && <PbdFields fields={PBD_PARAMETER_FIELDS.filter((field) => PBD_KSP_KEYS.includes(field.key))}
        values={day.values} disabled={disabled || signerPending} onChange={changeParameter} />}
      <PbdKspReference day={day} source={source} disabled={disabled || signerPending} onOpenData={() => { closeParameters(); onOpenData(); }}
        onChange={(next) => {
          if (disabled) return;
          const fields = Object.fromEntries(PBD_KSP_KEYS.map((key) => [key, next.values[key] ?? ""]));
          setWorkspace((current) => editPbdParameters(current, sourceUnitName, fields, next.kspPositionId));
        }} />
    </PbdParametersDialog>}
    {peopleEvent && <EditorDialog title="Особовий склад події" className="pbd-people-modal" showCancel={false} submitLabel="Готово" onClose={() => setPeopleEventId(null)} onSubmit={(event) => { event.preventDefault(); setPeopleEventId(null); }}><p className="pbd-dialog-help">Обираються люди з вкладки «Дані». Їхні ПІБ, звання та посади зберігаються в цій події; зміни довідника не переписують донесення.</p><label className="pbd-people-search"><Search size={16} /><input aria-label="Пошук учасників події" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="ПІБ, позивний, посада" /></label><div className="pbd-people-list">{shownPeople.map((person) => <label key={person.id}><input type="checkbox" checked={peopleEvent.participants.some((item) => item.id === person.id)} disabled={disabled} onChange={(input) => changeEvent(peopleEvent.id, { participants: input.target.checked ? [...peopleEvent.participants, { ...person }] : peopleEvent.participants.filter((item) => item.id !== person.id) })} /><span><strong>{person.fullName}{person.callsign ? ` (${person.callsign})` : ""}</strong><small>{[person.rank, person.position, person.unitName].filter(Boolean).join(" · ")}</small></span></label>)}{!shownPeople.length && <p className="pbd-empty">{participants.length ? "За цим запитом людей не знайдено." : "У «Даних» поки немає доступних записів особового складу."}</p>}</div><p className="pbd-dialog-help">Обрано: {peopleEvent.participants.length}. Збережені учасники залишаються в події, навіть якщо їх уже немає у поточному переліку.</p><button type="button" className="crew-button" onClick={() => { setPeopleEventId(null); onOpenData(); }}>Відкрити «Дані»</button></EditorDialog>}
    {deleteEventId && <EditorDialog title="Видалити подію?" destructive submitLabel="Видалити" onClose={() => setDeleteEventId(null)} onSubmit={(event) => { event.preventDefault(); removeEvent(deleteEventId); }}><p>Подію та її збережений склад буде вилучено з донесення за цю дату. Замість видалення можна зняти галочку включення в документ.</p></EditorDialog>}
  </section>;
}
