import { editableDocumentText } from "./editableDocumentText";
import { TransientNotification } from "./notifications";
import { registerWorkspaceFlush } from "./workspaceClose";
import { validCrewDate } from "./crewRegister";
import { writeReportFragment, type ReportFragment } from "./reportFragments";
import type { BcsEditorData } from "./bcsEditorData";
import { newSpreadsheetPattern } from "./documentPlaceholders";
import { startDocumentText, missingFields, type FieldText } from "./documentTextFields";
import DocumentTextEditor, { type PatternSource } from "./DocumentTextEditor";
import { useEffect, useId, useMemo, useState } from "react";
import { ArrowLeft, Pencil, Plus } from "lucide-react";
import { BrTextCatalogBrowser } from "./BrTextPicker";
import { EditorDialog } from "./EditorDialog";
import { useBrTextCatalogState } from "./brTextCatalogWorkspace";
import type { BrTextOption } from "./brTextCatalog";
import { JOURNAL_TEXT_LIMIT, validJournalText } from "./documentJournalModel";
import { PBD_TEXT_LIMIT } from "./pbdModel";

type Column = "pbdText" | "jbdText";
type Catalog = { fileName: string; entries: BrTextOption[]; reportEntries?: BrTextOption[] };

/** A missing report cell must never fall back to a different document's text. */
export function reportCatalog(catalog: Catalog, column: Column): Catalog {
  return { fileName: catalog.fileName, entries: [...catalog.entries, ...(catalog.reportEntries ?? [])].flatMap((entry) => {
    const text = entry[column];
    return text?.trim() ? [{ ...entry, text }] : [];
  }) };
}

export function appendReportText(value: string, fragment: string) {
  return value + (value && !value.endsWith("\n") ? "\n" : "") + fragment;
}

interface Props {
  data?: BcsEditorData;
  unitName?: string; office?: string; buttonLabel?: string;
  value: string;
  column: Column;
  disabled: boolean;
  date?: string;
  fragments?: ReportFragment[];
  onOpenSettings?: () => void;
  onChange: (value: string, fragments: ReportFragment[]) => void;
}

interface Draft {
  initial: FieldText;
  value: FieldText;
  label: string;
  index?: number;
  source?: PatternSource;
  note?: string;
}

export default function ReportTextPicker({ value, column, disabled, onChange, data, unitName, office,
  buttonLabel = "Додати задачу", date, fragments, onOpenSettings }: Props) {
  const id = useId();
  const { native, status, load, saving, catalog } = useBrTextCatalogState();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [discard, setDiscard] = useState<"close" | "back" | null>(null);
  const texts = useMemo(() => open && catalog ? reportCatalog(catalog, column) : null, [open, catalog, column]);
  const journal = column === "jbdText";
  const documentLabel = journal ? "ЖБД" : "ПБД";
  const limit = journal ? JOURNAL_TEXT_LIMIT : PBD_TEXT_LIMIT;
  const selectedDate = date && validCrewDate(date) ? date : undefined;
  const busy = disabled || saving || status === "loading";
  const editing = draft?.index !== undefined;
  const dirty = !!draft && JSON.stringify(draft.value) !== JSON.stringify(draft.initial);
  useEffect(() => {
    if (!dirty) return;
    return registerWorkspaceFlush(async () => { throw new Error("Спочатку збережіть або скасуйте зміни в задачі."); });
  }, [dirty]);
  function leave(target: "close" | "back") {
    setDiscard(null);
    setDraft(null);
    setOpen(target === "back");
  }
  function requestLeave(target: "close" | "back") {
    if (dirty) setDiscard(target);
    else leave(target);
  }
  const result = useMemo(() => {
    if (!draft?.value.text.trim() || (draft.value.fill && missingFields(draft.value.fill).length)) return null;
    try {
      const next = writeReportFragment(value, fragments, draft.value, draft.label, draft.index);
      if (next.text.length > limit) return { error: "Після вставлення текст перевищить ліміт у " + limit + " символів." };
      if (journal && !validJournalText(next.text)) return { error: "Текст містить недопустимі символи." };
      return { next };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Не вдалося перевірити текст задачі." };
    }
  }, [draft, value, fragments, limit, journal]);
  if (!native) return null;
  return <>
    <button type="button" className="crew-button report-add-task" disabled={busy || open}
      onClick={() => { setOpen(true); if (status !== "ready") load(); }}>
      <Plus size={15} aria-hidden="true" />{buttonLabel}
    </button>
    {fragments?.map(({ label, text, fill }, index) =>
      <button className="crew-button report-edit-task" type="button" key={index} disabled={busy || open}
        aria-label={"Редагувати задачу " + (index + 1) + " · " + label} title={"Редагувати задачу · " + label} onClick={() => {
          const initial = { text, fill };
          setOpen(true);
          setDraft({ label, index, initial, value: editableDocumentText(initial, limit, data) });
        }}><Pencil size={14} aria-hidden="true" /><span>{label}</span></button>)}
    {open && !draft && <BrTextCatalogBrowser inline catalog={texts} documentLabel={documentLabel}
      selectedDate={selectedDate} textLimit={limit} disabled={busy} loading={status === "loading" || status === "idle"}
      loadFailed={status === "error"} onOpenSettings={onOpenSettings && (() => { leave("close"); onOpenSettings(); })}
      onInsertText={(text, name, sourceId) => {
        const initial = startDocumentText(newSpreadsheetPattern(text, selectedDate), limit, unitName, office, selectedDate);
        const label = Array.from(name?.replace(/\s+/gu, " ").trim() || "Задача").slice(0, 125).join("");
        setDraft({ label, initial, value: initial, note: texts?.entries.find((row) => row.id === sourceId)?.note,
          source: sourceId ? { id: sourceId, column, original: text } : undefined });
      }}
      render={(fields) => <EditorDialog key="choose" className="br-section-three-dialog br-section-three-dialog-picker"
        title={"Додати задачу · " + documentLabel} showSubmit={false} onClose={() => leave("close")}
        onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); }}>
        <div className="br-section-three-picker"><div className="br-section-three-picker-body">{fields}</div></div>
      </EditorDialog>} />}
    {draft && <EditorDialog key="fill" className="br-text-picker" title={documentLabel + " · " + draft.label}
      submitLabel={editing ? "Зберегти зміни" : "Додати задачу"} submitDisabled={busy || !result?.next || (editing && !dirty)}
      onClose={() => requestLeave("close")} onSubmit={(event) => {
        event.preventDefault(); event.stopPropagation();
        if (busy || !result?.next || (editing && !dirty)) return;
        onChange(result.next.text, result.next.fragments);
        leave("close");
      }}>
      {!editing && <div><button type="button" className="crew-button" disabled={busy} onClick={() => requestLeave("back")}>
        <ArrowLeft size={15} aria-hidden="true" />До списку</button></div>}
      <DocumentTextEditor id={id} label={"Фрагмент " + documentLabel} value={draft.value} data={data}
        source={draft.source} selectedDate={selectedDate} disabled={busy} max={limit} onChange={(value) => setDraft({ ...draft, value })} />
      {draft.note && <small className="br-muted">Примітка · {draft.note}</small>}
      {result?.error && <TransientNotification kind="error" message={result.error} />}
    </EditorDialog>}
    {discard && <EditorDialog key="discard" title="Відкинути зміни в задачі?" className="editor-confirm-dialog" destructive
      submitLabel="Відкинути" onClose={() => setDiscard(null)}
      onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); leave(discard); }}>
      <p>Незбережені зміни в цій задачі буде втрачено.</p>
    </EditorDialog>}
  </>;
}
