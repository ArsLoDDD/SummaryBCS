import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { FileInput, FileText, LoaderCircle, Search } from "lucide-react";
import { EditorDialog } from "./EditorDialog";
import { notifyTransient } from "./notifications";
import { parseEditorPbd, type EditorPbdImport } from "./pbdEditorImport";
import { sourceWarningLinks, type ImportedPbdText } from "./pbdSummaryParse";
import { buildPbdPreview, fillImportedPbdParameters, pbdDisplayDate, pbdDocumentPages, pbdValidationIssues, type PbdDay, type PbdIssueTarget, type PbdWorkspaceState } from "./pbdModel";
import { highlightPbdRow, PbdEditorTextPages, previewRows } from "./PbdPreviewPages";
import { locatePbdPreviewRow } from "./pbdPreviewNavigation";
import { nativeFileDropAction } from "./summaryFiles";
import { useNativeFileDrop } from "./useNativeFileDrop";
import { copyPbdDayToDate } from "./pbdDateCopy";
import { PbdReportDate, usePbdReportDate } from "./PbdReportDate";

type ImportTarget = PbdIssueTarget | { section: string };
type Preview = EditorPbdImport & { path: string; filled?: boolean };
const input = [{ name: "ПБД у Word", extensions: ["doc", "docx"] }];

export async function readEditorWord(paths: string[], read: (path: string) => Promise<ImportedPbdText>): Promise<Preview> {
  if (paths.length !== 1) throw new Error("Для редагування перетягніть один файл ПБД.");
  const [path] = paths;
  if (!/\.docx?$/iu.test(path) || /(?:^|[\\/])~\$/u.test(path)) {
    throw new Error("Виберіть документ Word у форматі DOC або DOCX.");
  }
  return { ...parseEditorPbd(await read(path)), path };
}

export function PbdWordImport({ active, windowDrop = false, disabled, workspace, unitName, apply }: {
  active: boolean; windowDrop?: boolean; disabled: boolean; workspace: PbdWorkspaceState; unitName: string;
  apply: (day: PbdDay, path: string, replace: boolean) => Promise<void>;
}) {
  const [preview, setPreview] = useState<Preview>();
  const choice = usePbdReportDate(workspace, preview?.day.date ?? "", "import");
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const eligible = (active || windowDrop) && !disabled && !preview && !busy;
  const otherFile = useRef(false);

  useEffect(() => { if (!eligible) setDragging(false); }, [eligible]);

  async function choose(paths?: string[]) {
    if (!eligible || pending.current || document.querySelector('[aria-modal="true"]')) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setDragging(false);
    try {
      const selected = paths ?? await open({ multiple: false, directory: false, filters: input, title: "Імпортувати ПБД у редактор" });
      if (!selected) return;
      choice.select();
      const imported = await readEditorWord(typeof selected === "string" ? [selected] : selected,
        (path) => invoke("pbd_summary_import", { path }));
      const day = fillImportedPbdParameters(workspace, unitName, imported.day);
      setPreview({ ...imported, day, filled: day !== imported.day });
    } catch (cause) {
      notifyTransient("error", cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  useNativeFileDrop(eligible, (event) => {
    if (event.type === "enter" || event.type === "drop") {
      otherFile.current = !active && !event.paths.some((path) => /\.docx?$/iu.test(path));
    }
    const drop = nativeFileDropAction(event, otherFile.current || pending.current || !!document.querySelector('[aria-modal="true"]'));
    setDragging(drop.dragging);
    if (drop.paths?.length) void choose(drop.paths);
  });

  async function confirm() {
    if (!preview || pending.current || disabled || !choice.canSubmit) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const target = choice.changed ? copyPbdDayToDate(preview.day, choice.date) : preview.day;
      await apply(target, preview.path, choice.replace);
      setPreview(undefined);
      notifyTransient("success", "ПБД за " + pbdDisplayDate(target.date) + " збережено в редакторі.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const day = preview?.day;

  return <>
    <button type="button" className="crew-button" disabled={!eligible} onClick={() => void choose()}
      title="Виберіть ротний ПБД у DOC або DOCX чи перетягніть його у вікно редактора">
      {busy ? <LoaderCircle size={16} className="spin"/> : <FileInput size={16}/>}Імпортувати ПБД
    </button>
    {dragging && eligible && createPortal(<div className="pbd-import-overlay" role="status">
      <FileInput size={32}/>Відпустіть файл ПБД для імпорту<small>Один ротний ПБД у форматі DOC або DOCX</small>
    </div>, document.body)}
    {(active || windowDrop) && day && preview && <EditorDialog title={"Імпорт ПБД за " + pbdDisplayDate(day.date)}
      className="pbd-import-dialog" onClose={() => { if (!busy) setPreview(undefined); }}
      submitLabel={busy ? "Збереження…" : choice.previous ? "Замінити й відкрити" : choice.changed ? "Створити копію й відкрити" : "Імпортувати й відкрити"}
      closeOnBackdrop={false} destructive={choice.replace} submitDisabled={disabled || busy || !choice.canSubmit}
      onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
      <div className="pbd-import-file"><FileText size={21}/><div><strong>{preview.fileName}</strong>
        <div>{[day.values.unit_short_name, day.values.report_number && "№ " + day.values.report_number.replace(/^№\s*/u, "")].filter(Boolean).join(" · ")}</div>
      </div></div>
      <PbdReportDate choice={choice} disabled={disabled || busy} />
      <p>Текст відкриється в полях редактора без прив’язки до довідників. Для Word діятиме шаблон програми. Денний файл в архіві ПБД оновиться автоматично.</p>
      {preview.filled && <p>Порожні реквізити доповнено зі збережених параметрів ПБД вашого підрозділу. Перевірте їх після імпорту.</p>}
      <PbdImportChecks preview={preview} date={choice.valid ? choice.date : day.date} />
      {error && <p className="pbd-import-warning" role="alert">{error}</p>}
    </EditorDialog>}
  </>;
}

// Do not replace the open draft just to inspect a problem in an incoming file.
function PbdImportChecks({ preview, date }: { preview: Preview; date: string }) {
  const area = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<ImportTarget>();
  const day = useMemo(() => date === preview.day.date ? preview.day : copyPbdDayToDate(preview.day, date), [date, preview]);
  const missing = useMemo(() => pbdValidationIssues(day), [day]);
  useEffect(() => {
    if (!focus || !area.current) return;
    const { rows, elements } = previewRows(area.current, false);
    const row = elements[locatePbdPreviewRow(rows, buildPbdPreview(day), focus)];
    if (row) return highlightPbdRow(row);
    notifyTransient("warning", "Не вдалося знайти цей рядок у перегляді документа.");
  }, [focus, day]);
  const link = (message: string, target?: ImportTarget) => target
    ? <button type="button" className="pbd-show-issue" title="Показати у перегляді" onClick={() => setFocus({ ...target })}>
      <Search size={14} aria-hidden /><span>{message}</span>
    </button> : message;
  return <>
    {!!preview.warnings.length && <ul className="pbd-import-warning">
      {preview.warnings.flatMap(sourceWarningLinks).map(({ message, section, field }, i) =>
        <li key={i}>{link(message, section ? { section } : field ? { field } : preview.targets.get(message))}</li>)}
    </ul>}
    {!!missing.length && <details><summary>Перед експортом треба перевірити · {missing.length}</summary>
      <ul>{missing.map((issue, i) => <li key={i}>{link(issue.message, issue)}</li>)}</ul></details>}
    {focus && <div className="pbd-preview-viewport pbd-import-preview" ref={area} role="region"
      aria-label="Перегляд перед імпортом" tabIndex={0}>
      <PbdEditorTextPages pages={pbdDocumentPages(day)} fontSize={15} />
    </div>}
  </>;
}
