import { useEffect } from "react";
import { presentFields } from "./documentTextFields";
import { spreadsheetPattern } from "./documentPlaceholders";
import { FileSpreadsheet, FolderOpen, LoaderCircle, RotateCw } from "lucide-react";
import { useBrTextCatalogState } from "./brTextCatalogWorkspace";
import "./BrTextCatalogSettings.css";

export type BrTextCatalogSettingsState = ReturnType<typeof useBrTextCatalogState>;

/** A single settings location owns choosing/replacing the shared local text catalogue. */
export function BrTextCatalogSettingsView({ state }: { state: BrTextCatalogSettingsState }) {
  const { catalog, status, saving, native, load, chooseFile } = state;
  const busy = status === "loading" || saving;
  const canChoose = native && !busy;
  const rows = [...(catalog?.entries ?? []), ...(catalog?.reportEntries ?? [])];
  const pbdCount = rows.filter((entry) => entry.pbdText).length;
  const jbdCount = rows.filter((entry) => entry.jbdText).length;
  const dynamicCount = rows.reduce((count, entry) =>
    count + [entry.text, entry.pbdText, entry.jbdText].filter((text) => text && presentFields(spreadsheetPattern(text)).length).length, 0);
  const noteCount = rows.filter((entry) => entry.note).length;
  return <section className="br-catalog-settings" aria-label="Довідник задач БР, ПБД і ЖБД" aria-busy={busy}>
    <header><h3>Задачі для БР, ПБД і ЖБД</h3></header>
    <div className="br-catalog-settings-file"><span className="br-catalog-settings-icon"><FileSpreadsheet size={22} aria-hidden="true" /></span>
      <div>{catalog ? <><strong title={catalog.fileName}>{catalog.fileName}</strong><span>БР {catalog.entries.length} · ПБД {pbdCount} · ЖБД {jbdCount} · Приміток {noteCount}</span></>
        : <><strong>Довідник не підключено</strong><span>Оберіть таблицю з готовими текстами.</span></>}</div>
    </div>
    {catalog && <p className="br-catalog-settings-note">{dynamicCount
      ? "Текстів зі змінними · " + dynamicCount
      : "У текстах немає розпізнаних змінних. Виділіть фрагмент у редакторі, вставте поле й збережіть шаблон."}</p>}
    {!!catalog?.reportEntries?.length && <p className="br-catalog-settings-note">Окремих рядків для звітів · {catalog.reportEntries.length}</p>}
    {canChoose && catalog && status === "ready" && !pbdCount && !jbdCount &&
      <p className="br-catalog-settings-note">Якщо в Excel є тексти ПБД або ЖБД, оберіть файл повторно через «Змінити джерело».</p>}
    {catalog && canChoose && <p className="br-catalog-settings-note">Зміна джерела замінить локальні правки шаблонів. Збережені документи залишаться без змін.</p>}
    <div className="br-catalog-settings-actions"><button type="button" className={catalog ? "br-catalog-settings-link" : "bcs-data-button bcs-data-button-primary"} disabled={!canChoose}
      onClick={() => { if (canChoose) chooseFile(); }}>{!catalog && <FolderOpen size={16} aria-hidden="true" />}{catalog ? "Змінити джерело" : "Підключити таблицю"}</button>
      {status === "error" && <button type="button" className="bcs-data-button" disabled={!native || busy} onClick={() => { if (native && !busy) load(); }}><RotateCw size={15} aria-hidden="true" />Повторити відкриття</button>}
      {busy && <span className="br-catalog-settings-status" role="status"><LoaderCircle size={16} className="spin" aria-hidden="true" />{saving ? "Зберігаємо довідник…" : "Відкриваємо довідник…"}</span>}
    </div>
    {status === "error" && <p className="br-catalog-settings-error" role="status">Не вдалося відкрити або оновити довідник. Раніше збережені дані не змінено.</p>}
    {!native && <p className="br-catalog-settings-note">Підключення таблиці доступне в десктопній програмі.</p>}
  </section>;
}

export default function BrTextCatalogSettings() {
  const state = useBrTextCatalogState();
  const { status, load } = state;
  useEffect(() => { if (status === "idle") load(); }, [status, load]);
  return <BrTextCatalogSettingsView state={state} />;
}
