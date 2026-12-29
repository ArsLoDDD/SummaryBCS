import { createJournalSheet, editJournalSheet, journalDocument, type JournalSheet } from "./journalSheet";
import { archiveDocument, openArchiveFolder } from "./editorArchive";
import { brArchiveDate, changedJournalDays, type JournalInputs } from "./documentArchive";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { CopyPlus, Download, FileText, LoaderCircle, Plus, RefreshCw, Search, Trash2, Upload } from "lucide-react";
import CustomSelect from "./CustomSelect";
import BrTextPicker, { BrTextCatalogBrowser } from "./BrTextPicker";
import BrFormFields from "./BrFormFields";
import BrTitleBar from "./BrTitleBar";
import BrAcknowledgementPicker from "./BrAcknowledgementPicker";
import DocumentJournal, { type JournalNavigation } from "./DocumentJournal";
import { brReview } from "./brReview";
import { displayCrewDate } from "./crewRegister";
import { shiftPbdDate, type PbdWorkspaceState } from "./pbdModel";
import { isBrFormTemplate } from "./brFormModel";
import { useBrTextCatalogState } from "./brTextCatalogWorkspace";
import { EditorDialog } from "./EditorDialog";
import ManualDocumentPreview from "./ManualDocumentPreview";
import type { SharedEditorBridge } from "./editorShared";
import { notifyTransient } from "./notifications";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";
import { registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";
import {
  brDocumentMarkers, brFileName, brMarkerLabel, brSectionThreeTarget, buildBrParagraphEdits, createBrDocument, createBrLiteralInsertion, createBrWorkspace,
  decodeManualDocumentBytes, duplicateBrDocument, refreshBrTitle, restoreBrWorkspace, serializeBrWorkspace, validateBrDraftPayload,
  type BrDocument, type BrTemplate, type BrWorkspaceState, type ImportedManualDocument,
} from "./brModel";
import { applyBrAdministrativeDefaults, brAdministrativeDefaults, createNewBrDraft } from "./brRequisites";
import "./crewRegister.css";
import "./br.css";

const VARIANT = "br-editor";
const EMPTY_BR_PAYLOAD = JSON.stringify(createBrWorkspace());
const nativeAvailable = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const errorMessage = (failure: unknown) => typeof failure === "string" ? failure : failure instanceof Error ? failure.message : "Не вдалося виконати дію.";
export async function readBrWorkspace(load: () => Promise<string | null>): Promise<BrWorkspaceState> {
  const payload = await load();
  return payload === null ? createBrWorkspace() : restoreBrWorkspace(JSON.parse(payload));
}

// Use the corrected template for preview, paragraph editing and export. Keep
// the original bytes and paragraph table together in the saved workspace.
export async function brLayoutUpdates(workspace: BrWorkspaceState, resolve: (previous: number[]) => Promise<ImportedManualDocument | null>) {
  const updates = new Map<string, BrTemplate>();
  const checked = new Set<string>();
  for (const { template } of workspace.documents) {
    if (template.paragraphs.length !== 29 || !template.paragraphs[7].text.startsWith("1.")
      || checked.has(template.contentBase64)) continue;
    checked.add(template.contentBase64);
    // The native resolver verifies the complete DOCX digest, including its styles.
    const replacement = await resolve(decodeManualDocumentBytes(template));
    if (replacement) updates.set(template.contentBase64, createBrDocument(replacement).template);
  }
  return updates;
}

export function brLayoutForDisplay(document: BrDocument, updates: ReadonlyMap<string, BrTemplate>): BrDocument {
  const template = updates.get(document.template.contentBase64);
  return template ? { ...document, template } : document;
}

interface LoadedBrWorkspace {
  restored: BrWorkspaceState;
  layouts: Map<string, BrTemplate>;
}

async function loadBrDocuments(): Promise<LoadedBrWorkspace> {
  const restored = await readBrWorkspace(() => invoke<string | null>("load_workspace_draft", { variant: VARIANT }));
  try {
    const layouts = await brLayoutUpdates(restored, (previous) =>
      invoke<ImportedManualDocument | null>("manual_document_builtin", { templateId: "form", previous }));
    return { restored, layouts };
  } catch {
    notifyTransient("error", "Не вдалося оновити макет БР. Відкрито збережений шаблон.");
    return { restored, layouts: new Map() };
  }
}

interface BrWorkspaceProps {
  source: SharedEditorBridge | null;
  archiveReports?: PbdWorkspaceState | null;
  active?: boolean;
  onOpenCatalogSettings?: () => void;
  onOpenSignerSettings?: () => void;
  journal?: {
    initialReference?: { brId?: string; pbdDate?: string };
    reports: PbdWorkspaceState | null;
    onOpenBr: () => void;
    onOpenPbd: (date: string) => void;
  };
  onCreateJournalEntry?: (brId: string) => void;
}
export default function BrWorkspace({ source, archiveReports, active = true, onOpenCatalogSettings, onOpenSignerSettings, journal, onCreateJournalEntry }: BrWorkspaceProps) {
  const native = nativeAvailable();
  const texts = useBrTextCatalogState();
  const [workspace, setWorkspace] = useState(createBrWorkspace);
  const journalNavigation = useRef<JournalNavigation | null>(null);
  const [ready, setReady] = useState(!native);
  const [blocked, setBlocked] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "error">("saved");
  const [blockPending, setBlockPending] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"fields" | "text">("fields");
  const [narrowView, setNarrowView] = useState<"editor" | "document">("editor");
  const [wideView, setWideView] = useState(() => typeof window === "undefined" || window.matchMedia("(min-width: 1121px)").matches);
  const [paragraphId, setParagraphId] = useState("");
  const [query, setQuery] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [textPicker, setTextPicker] = useState<{ documentId: string; paragraphId: string } | null>(null);
  const [focusInsertion, setFocusInsertion] = useState<string | null>(null);
  const insertionInput = useRef<HTMLTextAreaElement>(null);
  const workspaceRef = useRef(workspace);
  const payloadRef = useRef(EMPTY_BR_PAYLOAD);
  const dirtyRef = useRef(false);
  const readyRef = useRef(ready); const blockedRef = useRef(blocked);
  const readPromise = useRef<Promise<LoadedBrWorkspace> | null>(null);
  const [layouts, setLayouts] = useState(() => new Map<string, BrTemplate>());
  const operation = useRef<Promise<void> | null>(null);
  const saveGeneration = useRef(0);
  workspaceRef.current = workspace; readyRef.current = ready; blockedRef.current = blocked;
  const saveQueue = useMemo(() => new WorkspaceSaveQueue((payload) => invoke<void>("save_workspace_draft", { variant: VARIANT, payload: validateBrDraftPayload(payload) })), []);
  const stored = workspace.documents.find((document) => document.id === workspace.selectedId);
  const selected = useMemo(() => stored && brLayoutForDisplay(stored, layouts), [stored, layouts]);
  const issues = useMemo(() => selected ? brReview(selected, workspace.documents) : [], [selected, workspace.documents]);
  const shared = source?.ready && !source.blocked ? source : null;
  const documentOptions = useMemo(() => {
    const names = workspace.documents.map((item) => item.title.trim() || item.template.fileName);
    return workspace.documents.map(({ id }, i) => ({
      value: id, label: names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : names[i] + " · " + (i + 1),
    }));
  }, [workspace.documents]);
  const template = selected?.template;
  const templateBytes = useMemo(() => template ? decodeManualDocumentBytes(template) : [], [template]);
  const edits = useMemo(() => selected ? buildBrParagraphEdits(selected) : [], [selected]);
  const markers = useMemo(() => selected ? brDocumentMarkers(selected) : [], [selected]);
  const paragraphs = selected?.template.paragraphs ?? [];
  const isForm = isBrFormTemplate(paragraphs);
  const insertionsByParagraph = useMemo(() => {
    const grouped = new Map<string, NonNullable<BrDocument["literalInsertions"]>>();
    for (const insertion of selected?.literalInsertions ?? []) {
      const group = grouped.get(insertion.paragraphId);
      if (group) group.push(insertion);
      else grouped.set(insertion.paragraphId, [insertion]);
    }
    return grouped;
  }, [selected?.literalInsertions]);
  const terms = query.trim().toLocaleLowerCase("uk").split(/\s+/u).filter(Boolean);
  const shownParagraphs = paragraphs.filter((paragraph) => {
    if (!terms.length) return true;
    const inserted = insertionsByParagraph.get(paragraph.id) ?? [];
    const text = [selected?.paragraphEdits[paragraph.id] ?? paragraph.text, ...inserted.map(({ text }) => text)].join("\n").toLocaleLowerCase("uk");
    return terms.every((term) => text.includes(term));
  });
  // Keep the paragraph being typed visible even if the edit no longer matches
  // the search query. A new query deliberately resets that pinned selection.
  const selectedParagraph = paragraphs.find((paragraph) => paragraph.id === paragraphId) ?? shownParagraphs[0];
  const paragraphOptions = selectedParagraph && !shownParagraphs.includes(selectedParagraph) ? [selectedParagraph, ...shownParagraphs] : shownParagraphs;
  const paragraphLabel = (paragraph: (typeof paragraphs)[number]) => `${Number(paragraph.id.slice(2)) + 1}. ${(selected?.paragraphEdits[paragraph.id] ?? paragraph.text).replace(/\s+/gu, " ").slice(0, 100) || "Порожній абзац"}`;
  const visibleInsertions = insertionsByParagraph.get(selectedParagraph?.id ?? "") ?? [];
  const disabled = !ready || blocked || busy || Boolean(source?.busy);
  const plainText = useMemo(() => {
    const resolved = new Map(edits.map((edit) => [edit.id, edit.text]));
    return selected?.template.paragraphs.map((paragraph) => resolved.get(paragraph.id) ?? paragraph.text).join("\n") ?? "";
  }, [selected, edits]);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 1121px)");
    const update = () => setWideView(media.matches);
    update(); media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (focusInsertion && insertionInput.current) {
      insertionInput.current.focus();
      setFocusInsertion(null);
    }
  }, [focusInsertion]);

  useEffect(() => {
    if (!native || readyRef.current) return;
    let disposed = false;
    if (!readPromise.current) readPromise.current = loadBrDocuments();
    void readPromise.current.then(({ restored, layouts }) => {
      if (disposed) return;
      payloadRef.current = serializeBrWorkspace(restored);
      workspaceRef.current = restored;
      setLayouts(layouts); setWorkspace(restored); setBlocked(false); setSaveStatus("saved");
    }).catch((failure: unknown) => {
      if (disposed) return;
      setBlocked(true); notifyTransient("error", `${errorMessage(failure)} Чернетку БР не перезаписано.`);
    }).finally(() => { if (!disposed) setReady(true); });
    return () => { disposed = true; };
  }, [native, loadAttempt]);

  useEffect(() => {
    if (!native || !ready || blocked || !dirtyRef.current) return;
    const generation = ++saveGeneration.current;
    setSaveStatus("saving");
    void saveQueue.enqueue(payloadRef.current).then(() => { if (saveGeneration.current === generation) setSaveStatus("saved"); })
      .catch((failure: unknown) => { if (saveGeneration.current === generation) { setSaveStatus("error"); notifyTransient("error", `Зміни БР ще не збережено: ${errorMessage(failure)}`); } });
  }, [workspace, native, ready, blocked, saveQueue]);

  useEffect(() => {
    if (!native) return;
    return registerWorkspaceFlush(async () => {
      await operation.current;
      if (!readyRef.current || blockedRef.current || !dirtyRef.current) return;
      await saveQueue.enqueue(payloadRef.current); await saveQueue.flush();
    });
  }, [native, saveQueue]);

  useEffect(() => {
    if (native && blockPending) return registerWorkspaceFlush(async () => {
      throw new Error("Збережіть або скасуйте незавершений блок у вкладці БР.");
    });
  }, [blockPending, native]);

  const commit = useCallback((next: BrWorkspaceState) => {
    const payload = serializeBrWorkspace(next);
    dirtyRef.current = true;
    workspaceRef.current = next; payloadRef.current = payload; setWorkspace(next);
  }, []);
  function changeDocument(update: (document: BrDocument) => BrDocument): boolean {
    const current = workspaceRef.current.documents.find(({ id }) => id === selected?.id);
    if (disabled || !current || workspaceRef.current.selectedId !== current.id) return false;
    try {
      const changed = refreshBrTitle(update(current));
      const updatedAt = new Date(Math.max(Date.now(), Date.parse(current.updatedAt))).toISOString();
      commit({ ...workspaceRef.current, documents: workspaceRef.current.documents.map((document) => document.id === current.id ? { ...changed, updatedAt } : document) });
      return true;
    } catch (failure: unknown) { notifyTransient("error", errorMessage(failure)); return false; }
  }
  function selectDocument(id: string) {
    if (blockPending && id !== workspaceRef.current.selectedId) {
      notifyTransient("error", "Спочатку збережіть або скасуйте блок у вкладці БР.");
      return false;
    }
    const document = workspaceRef.current.documents.find((doc) => doc.id === id);
    if (disabled || !document) return false;
    try {
      commit({ ...workspaceRef.current, selectedId: id }); setParagraphId(""); setQuery("");
      setMode(brDocumentMarkers(document).length ? "fields" : "text"); setNarrowView("editor"); return true;
    } catch (failure: unknown) { notifyTransient("error", errorMessage(failure)); return false; }
  }
  function importTemplate() {
    if (disabled || !native) return;
    const pending = trackWorkspaceOperation(operation, async () => {
      setBusy(true);
      try {
        const now = new Date();
        const defaults = brAdministrativeDefaults(source?.ready && !source.blocked ? source : null, now);
        const path = await open({ title: "Оберіть готовий шаблон Word", multiple: false, directory: false, filters: [{ name: "Документ Word", extensions: ["docx"] }] });
        if (!path || Array.isArray(path)) return;
        const imported = await invoke<ImportedManualDocument>("manual_document_import", { path });
        const document = applyBrAdministrativeDefaults(createBrDocument(imported, now), defaults);
        commit({ ...workspaceRef.current, initialized: true, selectedId: document.id, documents: [...workspaceRef.current.documents, document] });
        setMode(brDocumentMarkers(document).length ? "fields" : "text"); setParagraphId(""); setQuery("");
        notifyTransient("success", "Шаблон Word додано.");
      } catch (failure: unknown) { notifyTransient("error", errorMessage(failure)); throw failure; }
      finally { setBusy(false); }
    });
    void pending.catch(() => undefined);
  }
  function newBuiltinDocument() {
    if (disabled || !native || operation.current) return;
    const pending = trackWorkspaceOperation(operation, async () => {
      setBusy(true);
      try {
        const document = await createNewBrDraft(source?.ready && !source.blocked ? source : null,
          () => invoke<ImportedManualDocument>("manual_document_builtin", { templateId: "form" }));
        commit({ ...workspaceRef.current, initialized: true, selectedId: document.id, documents: [...workspaceRef.current.documents, document] });
        setMode("fields"); setNarrowView("editor"); setParagraphId(""); setQuery("");
      } catch (failure: unknown) { notifyTransient("error", errorMessage(failure)); throw failure; }
      finally { setBusy(false); }
    });
    void pending.catch(() => undefined);
  }
  function newFromTemplate() {
    if (disabled || !selected) return;
    try {
      const now = new Date();
      const document = applyBrAdministrativeDefaults(duplicateBrDocument(selected, now), brAdministrativeDefaults(source?.ready && !source.blocked ? source : null, now));
      commit({ ...workspaceRef.current, initialized: true, selectedId: document.id, documents: [...workspaceRef.current.documents, document] });
      setParagraphId(""); setQuery("");
    } catch (failure: unknown) { notifyTransient("error", errorMessage(failure)); }
  }

  const catalogProps = {
    catalog: texts.catalog, disabled: disabled || texts.saving, loading: texts.status === "idle" || texts.status === "loading",
    loadFailed: texts.status === "error", onOpenSettings: onOpenCatalogSettings,
  };
  function openTextPicker() {
    if (disabled || !native || !selected) return;
    const target = { documentId: selected.id, paragraphId: mode === "text" ? selectedParagraph?.id ?? "" : "" };
    setTextPicker(target);
    texts.load();
  }
  function addLiteralText(targetParagraphId: string, text: string) {
    if (!textPicker || textPicker.documentId !== selected?.id) return;
    let insertionId = "";
    if (!changeDocument((document) => {
      const insertion = createBrLiteralInsertion(targetParagraphId, text);
      insertionId = insertion.id;
      return { ...document, literalInsertions: [...(document.literalInsertions ?? []), insertion] };
    })) return;
    setTextPicker(null); setMode("text"); setNarrowView("editor"); setQuery(""); setParagraphId(targetParagraphId); setFocusInsertion(insertionId);
  }
  function exportDocument() {
    if (disabled || !native || !selected) return;
    const document = selected;
    const pending = trackWorkspaceOperation(operation, async () => {
      setBusy(true);
      try {
        const path = await save({ title: "Зберегти БР у Word", defaultPath: brFileName(document), filters: [{ name: "Документ Word", extensions: ["docx"] }] });
        if (!path) return;
        const outputPath = /\.docx$/iu.test(path) ? path : `${path}.docx`;
        await saveQueue.enqueue(payloadRef.current); await saveQueue.flush();
        await invoke<string>("manual_document_export", { template: templateBytes, edits, outputPath });
        notifyTransient("success", "Документ Word збережено.");
      } catch (failure: unknown) { notifyTransient("error", errorMessage(failure)); throw failure; }
      finally { setBusy(false); }
    });
    void pending.catch(() => undefined);
  }
  function retryLoad() {
    readPromise.current = null; readyRef.current = false; setReady(false); setBlocked(false); setLoadAttempt((value) => value + 1);
  }
  async function retrySave() {
    setSaveStatus("saving");
    try { await saveQueue.enqueue(payloadRef.current); await saveQueue.flush(); setSaveStatus("saved"); }
    catch (failure: unknown) { setSaveStatus("error"); notifyTransient("error", errorMessage(failure)); }
  }
  function removeDocument(id: string) {
    if (disabled) return;
    try {
      const documents = workspaceRef.current.documents.filter((document) => document.id !== id);
      commit({ ...workspaceRef.current, initialized: true, documents, selectedId: workspaceRef.current.selectedId === id ? documents[0]?.id ?? null : workspaceRef.current.selectedId });
      setDeleteId(null);
    } catch (failure: unknown) { notifyTransient("error", errorMessage(failure)); }
  }

  const saveIndicator = <div className={saveStatus === "error" ? "br-save-status is-error" : "br-save-status"}><span role="status">{!ready ? "Завантаження…" : blocked ? "Дані не відкрито" : !native ? "Вебперегляд · без збереження на диск" : saveStatus === "error" ? "Зміни ще не збережено" : saveStatus === "saving" ? "Збереження…" : "Збережено"}</span>
      {blocked && <button type="button" className="crew-button" onClick={retryLoad}><RefreshCw size={15} />Повторити завантаження</button>}
      {saveStatus === "error" && !blocked && <button type="button" className="crew-button" onClick={() => void retrySave()}><RefreshCw size={15} />Повторити збереження</button>}</div>;
  const reports = archiveReports ?? journal?.reports;
  const previousDays = useRef<JournalInputs | undefined>(undefined);
  const previousDocuments = useRef<readonly BrDocument[]>([]);
  useEffect(() => {
    if (!ready || blocked || !native) return;
    const last = new Set(previousDocuments.current);
    previousDocuments.current = workspace.documents;
    for (const doc of workspace.documents) {
      if (last.has(doc)) continue;
      const date = brArchiveDate(doc);
      if (!date) continue;
      const display = brLayoutForDisplay(doc, layouts);
      archiveDocument("br:" + doc.id, () => ({
        kind: "br", id: doc.id, date, title: brFileName(display),
        template: decodeManualDocumentBytes(display.template), edits: buildBrParagraphEdits(display),
      }));
    }
  }, [blocked, layouts, native, ready, workspace.documents]);

  useEffect(() => {
    if (!ready || blocked || !reports) return;
    const inputs = { days: reports.days, entries: workspace.journal, sheets: workspace.journalSheets,
      unit: shared?.unitName, settings: shared?.documentRequisites };
    try {
      const changes = changedJournalDays(previousDays.current, inputs);
      const sheets = { ...inputs.sheets };
      let updated = false;
      for (const sheet of changes) {
        // Untouched automatic sheets can always be reconstructed. Don't duplicate
        // thousands of reports inside the encrypted manual editor workspace.
        if (sheets[sheet.date] && sheets[sheet.date] !== sheet) {
          sheets[sheet.date] = sheet;
          updated = true;
        }
        if (native && sheet.title.trim() && Object.values(sheet.fields).some((value) => value.trim())) {
          archiveDocument("journal:" + sheet.date, () => ({ kind: "journal", sheet: journalDocument(sheet) }));
        }
      }
      if (updated) commit({ ...workspaceRef.current, journalSheets: sheets });
      previousDays.current = updated ? { ...inputs, sheets } : inputs;
    } catch (failure) { notifyTransient("error", errorMessage(failure)); }
  }, [blocked, commit, native, ready, reports, shared?.documentRequisites, shared?.unitName, workspace.journal, workspace.journalSheets]);

  function changeJournalDay(sheet: JournalSheet) {
    if (disabled) return false;
    const current = workspaceRef.current;
    try {
      const original = createJournalSheet(sheet.date, reports?.days[sheet.date], current.journal, shared?.unitName,
        shared?.documentRequisites, reports?.days[shiftPbdDate(sheet.date, 1)]);
      const next = editJournalSheet(current.journalSheets?.[sheet.date], sheet, original);
      commit({ ...current, journalSheets: { ...current.journalSheets, [sheet.date]: next } });
      return true;
    } catch (failure) { notifyTransient("error", errorMessage(failure)); return false; }
  }

  function saveJournalAs(sheet: JournalSheet) {
    if (!native || disabled || operation.current) return;
    const pending = trackWorkspaceOperation(operation, async () => {
      setBusy(true);
      try {
        const path = await save({ title: "Зберегти копію ЖБД", defaultPath: "ЖБД " + displayCrewDate(sheet.date) + ".docx",
          filters: [{ name: "Документ Word", extensions: ["docx"] }] });
        if (!path) return;
        await saveQueue.enqueue(payloadRef.current);
        await saveQueue.flush();
        await invoke<void>("journal_save_as", { sheet: journalDocument(sheet), outputPath: /\.docx$/iu.test(path) ? path : path + ".docx" });
        notifyTransient("success", "Копію ЖБД збережено.");
      } catch (failure) { notifyTransient("error", errorMessage(failure)); throw failure; }
      finally { setBusy(false); }
    });
    void pending.catch(() => undefined);
  }

  function renderJournal() {
    if (!journal) return null;
    if (!ready || blocked) return <section className="jbd-workspace"><header><h2>ЖБД</h2>{saveIndicator}</header></section>;
    const pbdOptions = Object.values(journal.reports?.days ?? {}).sort((a, b) => b.date.localeCompare(a.date)).map(({ date, values }) => {
      const number = values.report_number?.trim().replace(/^№\s*/u, "");
      return { value: date, label: ["ПБД", number && "№" + number, displayCrewDate(date)].filter(Boolean).join(" ") };
    });
    return <DocumentJournal navigation={journalNavigation} onOpenCatalogSettings={onOpenCatalogSettings} directory={shared?.data} unitName={shared?.unitName} office={shared?.documentRequisites?.brKspName} entries={workspace.journal ?? []}
      daily={{ native, sheets: workspace.journalSheets, reports: journal.reports,
        settings: shared?.documentRequisites, onEdit: changeJournalDay, onSaveAs: saveJournalAs, onOpenFolder: openArchiveFolder }}
      positions={shared?.data.positions.map(({ id, name }) => ({ id, name }))} initialReference={journal.initialReference}
      disabled={disabled} status={saveIndicator} brOptions={documentOptions} pbdOptions={pbdOptions}
      onOpenBr={(id) => { if (selectDocument(id)) journal.onOpenBr(); }}
      onOpenPbd={journal.onOpenPbd} onChange={(entries) => {
        if (disabled) return false;
        try { commit({ ...workspaceRef.current, journal: entries }); return true; }
        catch (failure: unknown) { notifyTransient("error", errorMessage(failure)); return false; }
      }} />;
  }

  return <><section className="br-workspace" hidden={Boolean(journal)} aria-label="БР — ручне заповнення шаблону">
    <header className="br-heading"><h2>БР</h2><div className="br-actions">
      <button type="button" className="crew-button" disabled={disabled || !native} title={!native ? "Створення Word доступне у встановленому Редакторі." : undefined} onClick={newBuiltinDocument}><Plus size={16} />Новий БР</button>
      <button type="button" className="crew-button icon" disabled={disabled || !native} aria-label="Завантажити власний шаблон Word" title="Завантажити власний шаблон Word" onClick={importTemplate}><Upload size={16} /></button>
      {selected && !isForm && <>
        <button type="button" className="crew-button icon" disabled={disabled} aria-label="Новий із поточного шаблону" title="Новий із поточного шаблону" onClick={newFromTemplate}><CopyPlus size={16} /></button>
        <button type="button" className="crew-button" disabled={disabled || !native} onClick={openTextPicker}><Plus size={16} />Додати задачу</button>
      </>}
      {selected && onCreateJournalEntry && <button type="button" className="crew-button" disabled={disabled}
        onClick={() => onCreateJournalEntry(selected.id)}>Запис у ЖБД</button>}
      <button type="button" className="crew-button primary" disabled={disabled || !native || !selected}
        onClick={() => issues.length ? setReviewOpen(true) : exportDocument()}><Download size={16} />Експортувати Word</button>
      {busy && <LoaderCircle size={16} className="spin" aria-label="Обробка документа" />}
    </div>{saveIndicator}</header>
    {!selected ? <div className="br-empty"><FileText size={30} aria-hidden="true" /><h3>{ready && !blocked ? "Немає чернеток БР" : "БР"}</h3></div>
      : <>
        <div className="br-document-bar"><div className="br-document-picker"><CustomSelect ariaLabel="Документ БР" value={selected.id} options={documentOptions} disabled={disabled} onChange={selectDocument} portal /></div>
          <BrTitleBar document={selected} disabled={disabled} onChange={(patch) => changeDocument((document) => ({ ...document, ...patch }))} />
          <button type="button" className="crew-button icon danger" aria-label="Видалити чернетку БР" disabled={disabled} onClick={() => setDeleteId(selected.id)}><Trash2 size={17} /></button>
        </div>
        <div className="br-narrow-tabs" role="tablist" aria-label="Вигляд БР"><button role="tab" aria-selected={narrowView === "editor"} onClick={() => setNarrowView("editor")}>Заповнення</button><button role="tab" aria-selected={narrowView === "document"} onClick={() => setNarrowView("document")}>Документ</button></div>
        <div className={`br-layout br-show-${narrowView}`}>
          <aside className="br-editor" aria-label="Ручне заповнення БР"><div className="br-editor-tabs" role="tablist" aria-label="Спосіб редагування"><button role="tab" aria-selected={mode === "fields"} onClick={() => setMode("fields")}>{isForm ? "Поля БР" : "Поля шаблону"}</button><button role="tab" aria-selected={mode === "text"} onClick={() => setMode("text")}>Текст</button></div>
            <div className="br-editor-content">{mode === "fields" ? isForm ? <BrFormFields
              key={selected.id}
              values={selected.fieldValues} acknowledgements={selected.acknowledgements ?? []} disabled={disabled} active={active}
              acknowledgementSigners={shared?.documentRequisites?.acknowledgementSigners}
              signerDefaults={shared?.documentRequisites} onOpenSignerSettings={onOpenSignerSettings} availableMarkers={markers}
              onFieldsChange={(fields) => changeDocument((document) => ({ ...document, fieldValues: { ...document.fieldValues, ...fields } }))}
              personnel={shared?.data} unitName={shared?.unitName} onBlockPending={setBlockPending}
              acknowledgementPicker={shared && <BrAcknowledgementPicker active={active} current={selected.acknowledgements ?? []} data={shared.data}
                disabled={disabled} onChange={(acknowledgements) => changeDocument((document) => ({ ...document, acknowledgements }))} />}
              sectionThreeBlocks={brSectionThreeTarget(paragraphs) ? selected.sectionThreeBlocks ?? [] : undefined}
              sectionThreeTextPicker={texts.native ? { load: texts.load, render: ({ disabled: pickerDisabled, onSelect }) =>
                <BrTextCatalogBrowser {...catalogProps} disabled={pickerDisabled || catalogProps.disabled}
                  inline onInsertText={onSelect} render={(fields) => fields} />,
              } : undefined}
              onSectionThreeChange={(sectionThreeBlocks) => changeDocument((document) => ({ ...document, sectionThreeBlocks }))}
              onFieldChange={(marker, value) => changeDocument((document) => ({ ...document, fieldValues: { ...document.fieldValues, [marker]: value } }))}
              onAcknowledgementsChange={(acknowledgements) => changeDocument((document) => ({ ...document, acknowledgements }))} />
              : markers.length ? <div className="br-fields">{markers.map((marker) => <label className="br-field" key={marker}><span>{brMarkerLabel(marker)}</span><textarea aria-label={brMarkerLabel(marker)} rows={2} value={selected.fieldValues[marker] ?? ""} disabled={disabled} onChange={(event) => changeDocument((document) => ({ ...document, fieldValues: { ...document.fieldValues, [marker]: event.target.value } }))} /></label>)}</div>
              : <p className="br-muted">У цьому шаблоні немає позначених полів. Перейди до «Текст», щоб змінити потрібний абзац.</p>
              : <div className="br-text-editor"><label className="br-search"><Search size={16} /><input aria-label="Знайти абзац БР" type="search" placeholder="Знайти абзац" value={query} onChange={(event) => { setQuery(event.target.value); setParagraphId(""); }} /></label>
                <CustomSelect ariaLabel="Абзац документа БР" value={selectedParagraph?.id ?? ""} disabled={disabled || !paragraphOptions.length} options={paragraphOptions.map((paragraph) => ({ value: paragraph.id, label: paragraphLabel(paragraph) }))} onChange={setParagraphId} placeholder="Абзац не знайдено" portal />
                {visibleInsertions.map((insertion, index) => <div className="br-inserted-text" key={insertion.id}>
                  <label className="br-field"><span>Вставлений текст {index + 1}</span><textarea ref={focusInsertion === insertion.id ? insertionInput : undefined}
                    rows={5} value={insertion.text} disabled={disabled} onChange={(event) => changeDocument((document) => ({ ...document,
                      literalInsertions: document.literalInsertions?.map((item) => item.id === insertion.id ? { ...item, text: event.target.value } : item),
                    }))} /></label>
                  <button type="button" className="crew-button icon danger" disabled={disabled} aria-label={`Прибрати вставлений текст ${index + 1}`}
                    onClick={() => changeDocument((document) => ({ ...document, literalInsertions: document.literalInsertions?.filter((item) => item.id !== insertion.id) }))}><Trash2 size={16} /></button>
                </div>)}
                {selectedParagraph && <><label className="br-field br-paragraph"><span>Текст абзацу</span><textarea aria-label="Текст абзацу БР" rows={12} value={selected.paragraphEdits[selectedParagraph.id] ?? selectedParagraph.text} disabled={disabled} onChange={(event) => { setParagraphId(selectedParagraph.id); changeDocument((document) => ({ ...document, paragraphEdits: { ...document.paragraphEdits, [selectedParagraph.id]: event.target.value } })); }} /></label>
                  <button type="button" className="crew-button" disabled={disabled || !Object.hasOwn(selected.paragraphEdits, selectedParagraph.id)} onClick={() => changeDocument((document) => ({ ...document, paragraphEdits: Object.fromEntries(Object.entries(document.paragraphEdits).filter(([id]) => id !== selectedParagraph.id)) }))}><RefreshCw size={15} />Повернути текст шаблону</button></>}
              </div>}
            </div>
          </aside>
          <ManualDocumentPreview template={templateBytes} edits={edits} documentId={selected.id} active={active && ready && !blocked && (wideView || narrowView === "document")} native={native} plainText={plainText} />
        </div>
      </>}
    {reviewOpen && active && selected && <EditorDialog title="Перевірте БР перед експортом" className="br-review-dialog"
      onClose={() => setReviewOpen(false)} submitDisabled={disabled} submitLabel="Експортувати як є"
      onSubmit={(event) => { event.preventDefault(); setReviewOpen(false); exportDocument(); }}>
      <ul>{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
    </EditorDialog>}
    {active && deleteId && <EditorDialog title="Видалити чернетку БР?" className="br-delete-dialog" destructive submitLabel="Видалити" onClose={() => setDeleteId(null)} onSubmit={(event) => { event.preventDefault(); removeDocument(deleteId); }}><p>Чернетку буде видалено з Редактора. Вихідний шаблон та вже експортовані Word-файли залишаться без змін.{workspace.journal?.some((entry) => entry.brId === deleteId) && " У ЖБД збережуться записи, але посилання на цю чернетку стане недоступним."}</p></EditorDialog>}
    {active && textPicker && textPicker.documentId === selected?.id && <BrTextPicker
      {...catalogProps} data={shared?.data} unitName={shared?.unitName} office={shared?.documentRequisites?.brKspName}
      paragraphs={paragraphs.map((paragraph) => ({ value: paragraph.id, label: paragraphLabel(paragraph) }))}
      initialParagraphId={textPicker.paragraphId} onClose={() => setTextPicker(null)} onInsert={addLiteralText} />}
  </section>{renderJournal()}</>;
}
