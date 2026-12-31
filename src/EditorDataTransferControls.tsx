import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Download, LoaderCircle, RotateCcw, Upload } from "lucide-react";
import { EditorDialog } from "./EditorDialog";
import CustomSelect from "./CustomSelect";
import { STRUCTURE_TYPES, type StructureType } from "./structure";
import { createEditorResetBundle, editorDataBundleSummary, parseEditorDataBundle, parseEditorDataImport, runEditorDataBarrier, serializeEditorDataBundle, type EditorDataBundle, type EditorTransferMode } from "./editorDataTransfer";
import { notifyTransient } from "./notifications";
import { battalionNames, battalionOverview } from "./battalion";
import type { BcsEditorData } from "./bcsEditorData";
import { unitDataBundle } from "./unitDataBundle";

const message = (cause: unknown) => cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "Не вдалося перенести дані. Початкові файли не змінено.";
interface Props {
  battalionData?: BcsEditorData;
  disabled?: boolean;
  showReset?: boolean;
  unitName?: string;
  beforeTransfer: (mode: EditorTransferMode) => Promise<void>;
  afterTransfer: (mode: EditorTransferMode, changed: boolean) => Promise<void> | void;
}

/** Keep mounted outside the editor generation that the parent replaces. */
export default function EditorDataTransferControls({ battalionData, disabled = false, showReset = false, unitName, beforeTransfer, afterTransfer }: Props) {
  const [unit, setUnit] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exportConfirm, setExportConfirm] = useState(false);
  const [resetType, setResetType] = useState<StructureType | null>(null);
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
    if (unit !== null && (!battalionData || !battalionNames.has(unit))) return;
    setExportConfirm(false);
    await run(async () => {
      const name = unit ? battalionNames.get(unit) : null;
      const path = await save({ title: name ? `Експортувати дані: ${name}` : "Експортувати всі дані редактора", defaultPath: name ? `Дані SummaryBCS — ${name}.json` : "Дані SummaryBCS.json", filters: [{ name: "Дані редактора SummaryBCS", extensions: ["json"] }] });
      if (!path) return;
      const saved = await runEditorDataBarrier("export", beforeTransfer, afterTransfer, async () => {
        const raw = await invoke<string>("editor_data_export_bundle", { createdAt: new Date().toISOString() });
        const bundle = parseEditorDataBundle(raw);
        return invoke<string>("editor_data_write_file", { path, payload: serializeEditorDataBundle(unit ? unitDataBundle(bundle, unit) : bundle) });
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
  async function resetData() {
    if (!resetType || !showReset) return;
    setResetType(null);
    await run(async () => {
      const payload = JSON.stringify(createEditorResetBundle(resetType));
      // Native import backs up and replaces every editor draft in one transaction.
      await runEditorDataBarrier("reset", beforeTransfer, afterTransfer,
        () => invoke("editor_data_import_bundle", { payload }));
      const structure = STRUCTURE_TYPES.find((item) => item.value === resetType)?.label;
      notifyTransient("success", `Дані скинуто. Відкрито порожню структуру «${structure}».`);
    });
  }
  async function importData() {
    if (!preview) return;
    const payload = serializeEditorDataBundle(preview);
    setPreview(null);
    await run(async () => {
      const imported = await runEditorDataBarrier("import", beforeTransfer, afterTransfer,
        () => invoke<{ backupPaths: string[] }>("editor_data_import_bundle", { payload }));
      notifyTransient("success", `Дані редактора імпортовано. Попередні дані збережено у резервних копіях (${imported.backupPaths.length}).`);
    });
  }
  return <>
    <button type="button" className="bcs-data-button" disabled={unavailable} onClick={() => { setUnit(null); setExportConfirm(true); }}>{busy ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}Експортувати дані</button>
    {battalionData && <button type="button" className="bcs-data-button" disabled={unavailable} onClick={() => { setUnit(""); setExportConfirm(true); }}><Download size={16} />Експортувати підрозділ</button>}
    <button type="button" className="bcs-data-button" disabled={unavailable} onClick={() => void readImport()}><Upload size={16} />Імпортувати дані</button>
    {showReset && <button type="button" className="bcs-data-button editor-reset-button" disabled={unavailable}
      onClick={() => setResetType("battalion")}><RotateCcw size={16} />Скинути дані</button>}
    {showReset && resetType && <EditorDialog title="Скинути дані редактора?" className="editor-reset-dialog" destructive
      submitLabel="Скинути й почати" submitDisabled={unavailable} onClose={() => setResetType(null)}
      onSubmit={(event) => { event.preventDefault(); void resetData(); }}>
      <p>Редактор очистить {unitName?.trim() ? <>дані підрозділу <strong>«{unitName.trim()}»</strong></> : "поточні дані"} та відкриє порожній БЧС на сьогодні.</p>
      <div className="bcs-data-field"><span>Нова структура</span>
        <CustomSelect portal ariaLabel="Нова структура" value={resetType} options={STRUCTURE_TYPES} onChange={setResetType} />
      </div>
      <p>Буде очищено особовий склад, підрозділи, екіпажі, позиції, плани польотів, реквізити, підписантів, виплати та чернетки БР, ПБД і ЖБД.</p>
      <p>Програма збереже зашифровані резервні копії. Файли в архіві й довідник готових текстів залишаться.</p>
      <p className="editor-reset-hint">Щоб самостійно повернути ці дані пізніше, спершу скористайтеся «Експортувати дані». Закрийте інші вікна редактора на цьому ПК перед скиданням.</p>
    </EditorDialog>}
    {exportConfirm && <EditorDialog title={unit === null ? "Експортувати всі дані редактора?" : "Експортувати один підрозділ"} submitDisabled={unavailable || unit === ""} onClose={() => setExportConfirm(false)} onSubmit={(event) => { event.preventDefault(); void exportData(); }} submitLabel="Експортувати">
      {unit !== null && battalionData ? <>
        <div className="bcs-data-field"><span>Підрозділ</span>
          <CustomSelect portal ariaLabel="Підрозділ для експорту" value={unit} options={[{ value: "", label: "Оберіть підрозділ" }, ...battalionOverview(battalionData).groups.map(({ id, name, count }) => ({ value: id, label: `${name} · ОС: ${count}` }))]} onChange={setUnit} />
        </div>
        <p>У файлі будуть повні картки ОС, історія служби, структура, позиції, екіпажі, плани польотів, пов’язані виплати та записи ПБД вибраного підрозділу.</p>
        <p>Спільні БР, ЖБД, підписанти й записи без однозначної прив’язки не переносяться. Перевірте примітки й ручні тексти перед передаванням. Імпорт замінить усі дані редактора отримувача.</p>
      </> : <p>До файла потраплять картки людей, дати зарахування, територіальні місця й історія служби, підрозділи, позиції, екіпажі, параметри польотів, ПБД, записи ЖБД, виплати та збережені БР із шаблонами Word.</p>}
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
