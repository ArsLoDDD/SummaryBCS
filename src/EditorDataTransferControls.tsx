import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Download, LoaderCircle, Upload } from "lucide-react";
import { EditorDialog } from "./EditorDialog";
import { editorDataBundleSummary, parseEditorDataBundle, parseEditorDataImport, runEditorDataBarrier, type EditorDataBundle, type EditorTransferMode } from "./editorDataTransfer";
import { notifyTransient } from "./notifications";

const message = (cause: unknown) => cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "Не вдалося перенести дані. Початкові файли не змінено.";
interface Props {
  disabled?: boolean;
  beforeTransfer: (mode: EditorTransferMode) => Promise<void>;
  afterTransfer: (mode: EditorTransferMode, changed: boolean) => Promise<void> | void;
}

/** Keep mounted outside the editor generation that the parent replaces. */
export default function EditorDataTransferControls({ disabled = false, beforeTransfer, afterTransfer }: Props) {
  const [busy, setBusy] = useState(false);
  const [exportConfirm, setExportConfirm] = useState(false);
  const [preview, setPreview] = useState<EditorDataBundle | null>(null);
  const operation = useRef(false);
  const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const unavailable = disabled || busy || !native;
  const summary = preview ? editorDataBundleSummary(preview) : null;
  async function run(action: () => Promise<void>) {
    if (operation.current || disabled || !native) return;
    operation.current = true; setBusy(true);
    try { await action(); } catch (cause) { notifyTransient("error", message(cause)); }
    finally { operation.current = false; setBusy(false); }
  }
  async function exportData() {
    setExportConfirm(false);
    await run(async () => {
      const path = await save({ title: "Експортувати всі дані редактора", defaultPath: "Дані SummaryBCS.json", filters: [{ name: "Дані редактора SummaryBCS", extensions: ["json"] }] });
      if (!path) return;
      const saved = await runEditorDataBarrier("export", beforeTransfer, afterTransfer, async () => {
        const raw = await invoke<string>("editor_data_export_bundle", { createdAt: new Date().toISOString() });
        const bundle = parseEditorDataBundle(raw);
        return invoke<string>("editor_data_write_file", { path, payload: JSON.stringify(bundle) });
      });
      notifyTransient("success", `Дані редактора експортовано: ${saved}`);
    });
  }
  async function readImport() {
    await run(async () => {
      const path = await open({ title: "Імпортувати дані редактора", multiple: false, filters: [{ name: "Дані редактора SummaryBCS", extensions: ["json"] }] });
      if (typeof path !== "string") return;
      const raw = await invoke<string>("editor_data_read_file", { path });
      setPreview(parseEditorDataImport(raw));
    });
  }
  async function importData() {
    if (!preview) return;
    const payload = JSON.stringify(preview);
    setPreview(null);
    await run(async () => {
      const imported = await runEditorDataBarrier("import", beforeTransfer, afterTransfer,
        () => invoke<{ backupPaths: string[] }>("editor_data_import_bundle", { payload }));
      notifyTransient("success", `Дані редактора імпортовано. Попередні дані збережено у резервних копіях (${imported.backupPaths.length}).`);
    });
  }
  return <>
    <button type="button" className="bcs-data-button" disabled={unavailable} onClick={() => setExportConfirm(true)}>{busy ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}Експортувати дані</button>
    <button type="button" className="bcs-data-button" disabled={unavailable} onClick={() => void readImport()}><Upload size={16} />Імпортувати дані</button>
    {exportConfirm && <EditorDialog title="Експортувати всі дані редактора?" onClose={() => setExportConfirm(false)} onSubmit={(event) => { event.preventDefault(); void exportData(); }} submitLabel="Експортувати">
      <p>До файла потраплять ОС, підрозділи, позиції, екіпажі, параметри польотів, ПБД, записи ЖБД, виплати та збережені БР із шаблонами Word.</p>
      <p>JSON не зашифрований і міститиме персональні дані. Зберігайте його у захищеному місці та передавайте лише уповноваженим особам.</p>
    </EditorDialog>}
    {preview && summary && <EditorDialog title="Замінити всі дані редактора?" onClose={() => setPreview(null)} onSubmit={(event) => { event.preventDefault(); void importData(); }} submitLabel="Імпортувати та замінити">
      <p><strong>{summary.unitName || "Підрозділ без назви"}</strong>: військовослужбовців — {summary.people}, блоків — {summary.blocks}, позицій — {summary.positions}.</p>
      <p>Днів ПБД — {summary.pbdDays ?? "немає даних"}; місяців виплат — {summary.paymentMonths ?? "немає даних"}; попередніх окремих екіпажів — {summary.legacyCrews ?? "немає даних"}.</p>
      <p>Документів БР — {summary.brDocuments ?? "немає даних"}. Записів ЖБД — {summary.journalEntries}.</p>
      <p>Це повна заміна, а не дозавантаження. Розділи, відсутні у файлі, буде очищено. Перед заміною програма збереже резервні копії поточних файлів; якщо заміна не завершиться, початкові дані буде відновлено. Перед імпортом закрийте інші копії Редактора на цьому ПК, щоб вони не зберегли поверх імпорту свої старі зміни.</p>
    </EditorDialog>}
  </>;
}
