import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { savePayReports } from "./summaryPayExport";
import { AlertTriangle, ChevronLeft, ChevronRight, FileInput, FileOutput, FileSpreadsheet, Files, FolderOpen, LoaderCircle, Plus, Settings2, UploadCloud } from "lucide-react";
import { notifyTransient } from "./notifications";
import { currentBcsPaymentDate } from "./paymentSources";
import { buildSharedTable, sharedTableName, writeSharedTable } from "./summaryPayTransfer";
import { applyPayTable, preparePayTable, removePayTable, type PayTablePlan } from "./summaryPayTable";
import { SummaryPayExportDialog, SummaryPayTableDialog } from "./SummaryPayTableDialog";
import { validPaymentMonth, shiftPaymentMonth, paymentMonthLabel } from "./paymentsModel";
import { SummaryPayCard } from "./SummaryPayCard";
import { SummaryPayReportDialog } from "./SummaryPayReportDialog";
import { saveReportSetup, type ReportPreview, type ReportSection } from "./summaryPayReport";
import { removePayRow, restorePayRow, visiblePayUnits } from "./summaryPayRemoval";
import { PayBatchDialog, PaySettingsDialog, PaySourcesDialog } from "./SummaryPayFiles";
import { PayCellDialog, SummaryPayGrid } from "./SummaryPayGrid";
import { changePayDays, indexPaySources, payDefaultStart, payMonthRows, savePayCard } from "./summaryPayModel";
import { applyPayBatch, payReviewItems, readPayBatch, readPayFile, type PayImportItem, type PayTableSource } from "./summaryPayImport";
import { paySourceKey } from "./summaryPayStorage";
import type { PayCell, PayReportHeader, PayReportSetup, PayRow, SummaryPayState } from "./summaryPayTypes";
import { useNativeFileDrop } from "./useNativeFileDrop";
import { useSummaryPayDraft } from "./useSummaryPayDraft";
import { registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";
import "./summaryPay.css";

type Dialog = { kind: "sources" | "settings" | "report" | "export" } | { kind: "person"; id: string; unit?: string; fromReport?: boolean }
  | { kind: "table"; fileName: string; plan: PayTablePlan; remaining: PayTableSource[] }
  | { kind: "day"; id: string; date: string } | { kind: "batch"; items: PayImportItem[]; remaining?: PayTableSource[] };

function failure(error: unknown) {
  notifyTransient("error", error instanceof Error ? error.message : String(error));
}

export default function SummaryPayWorkspace({ active }: { active: boolean }) {
  const { state, loaded, update, flush, storeAnalysis, status, native, retry, error } = useSummaryPayDraft(active);
  const [dialog, setDialog] = useState<Dialog>();
  const pending = useRef<Promise<void> | null>(null);
  const openPerson = useCallback((person: PayRow, unit: string) => {
    if (!pending.current) setDialog({ kind: "person", id: person.id, unit });
  }, []);
  const openDay = useCallback((person: PayRow, day: PayCell) => {
    if (!pending.current) setDialog({ kind: "day", id: person.id, date: day.date });
  }, []);
  const [dragging, setDragging] = useState(false);
  const [group, setGroup] = useState("");
  const [progress, setProgress] = useState<{ done: number; count: number }>();
  const controller = useRef<AbortController | null>(null);
  const [committing, setCommitting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const busy = committing || !!progress || exporting;
  const { files, month } = state;
  const [today, setToday] = useState(() => currentBcsPaymentDate());
  useEffect(() => {
    if (!active) return;
    const refresh = () => setToday(currentBcsPaymentDate());
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [active]);
  const table = state.editorTables?.[month];
  const removed = state.removedRows?.[month];
  const sourceCount = files.length + (table?.length ? 1 : 0);
  const index = useMemo(() => indexPaySources(files, month, table), [files, month, table]);
  const start = payDefaultStart(state, index);
  const rows = useMemo(() => payMonthRows(state, index, today), [state, index, today]);
  const configuredUnits = useMemo(() => [...new Set([...index.units, ...Object.values(state.profiles).flatMap((p) =>
    p.units?.map((item) => item.unit) ?? [])])], [index, state.profiles]);
  const units = useMemo(() => visiblePayUnits(configuredUnits, rows, removed), [configuredUnits, rows, removed]);
  const unit = units.includes(group) ? group : "";
  const sources = useMemo(() => new Set(files.map(paySourceKey)), [files]);
  const notices = files.reduce((n, f) => n + f.warnings.length, index.unmatched.length);
  const row = dialog && "id" in dialog ? rows.find((r) => r.id === dialog.id) : undefined;
  const history = row && index.people.get(row.id);
  const monthlyProfile = history?.ambiguousName ? undefined : history?.editor?.profile;
  const cell = dialog?.kind === "day" && row?.cells.find((c) => c.date === dialog.date);
  useEffect(() => registerWorkspaceFlush(async () => { await pending.current; await flush(); }), [flush]);
  const editingReportPerson = dialog?.kind === "person" && dialog.fromReport;
  function close() { setDialog(editingReportPerson ? { kind: "report" } : undefined); }

  function exportTable(version: 1 | 2) {
    if (!native || !loaded || !rows.length || dialog?.kind !== "export" || pending.current || busy) return;
    close();
    setExporting(true);
    void trackWorkspaceOperation(pending, async () => {
      await flush();
      const path = await save({ title: "Експорт усіх виплат за місяць", defaultPath: sharedTableName(month),
        filters: [{ name: "Зведені виплати", extensions: ["json"] }] });
      if (!path) return;
      const saved = await writeSharedTable(buildSharedTable(state, rows, index, version), path);
      notifyTransient("success", "Експортовано виплати за " + paymentMonthLabel(month) + ". Осіб · " + rows.length + ". Файл · " + saved);
    }).catch(failure).finally(() => setExporting(false));
  }

  // Build each preview against the last accepted state, including any earlier
  // transfers from the same drop. Never reuse choices between files.
  function reviewTables(next: SummaryPayState, tables: PayTableSource[] = []) {
    for (const [i, { fileName, table }] of tables.entries()) {
      try {
        setDialog({ kind: "table", fileName, plan: preparePayTable(next, table), remaining: tables.slice(i + 1) });
        return;
      } catch (error) {
        failure(fileName + " · " + (error instanceof Error ? error.message : String(error)));
      }
    }
    setDialog(undefined);
  }
  function importFiles(dropped?: string[], tablesOnly = false) {
    if (!native || !loaded || dialog || pending.current || busy) return;
    void trackWorkspaceOperation(pending, async () => {
      const selected = dropped ?? await open({ multiple: true, title: tablesOnly ? "Імпорт таблиць виплат" : "Виплати, БЧС та ПБД",
        filters: tablesOnly ? [{ name: "Таблиці виплат", extensions: ["json", "xlsx"] }]
          : [{ name: "Виплати та зведені документи", extensions: ["json", "xlsx", "docx", "doc"] }] });
      if (!selected) return;
      const paths = [...new Set(Array.isArray(selected) ? selected : [selected])];
      if (!paths.length) return;
      const abort = new AbortController();
      controller.current = abort;
      setProgress({ done: 0, count: paths.length });
      try {
        const { items, tables } = await readPayBatch(paths, files, (done) => setProgress({ done, count: paths.length }),
          abort.signal, (path) => readPayFile(path, tablesOnly));
        if (abort.signal.aborted) return;
        if (!items.length) { reviewTables(state, tables); return; }
        setProgress(undefined);
        setCommitting(true);
        const { next, added, duplicates, errors, conflicts } = await storeAnalysis(items);
        if (added) setGroup("");
        if (conflicts || errors.length) setDialog({ kind: "batch", items: [...errors, ...payReviewItems(next)], remaining: tables });
        else reviewTables(next, tables);
        if (added || duplicates) notifyTransient("success", [
          added ? "Додано й збережено файлів · " + added : "",
          duplicates ? "Пропущено повторів · " + duplicates : "",
        ].filter(Boolean).join(". "));
      } finally {
        setCommitting(false);
        setProgress(undefined);
        controller.current = null;
      }
    }).catch(failure);
  }
  useNativeFileDrop(active && native && loaded && !busy && !dialog, (event) => {
    setDragging(event.type === "enter" || event.type === "over");
    if (event.type === "drop") importFiles(event.paths);
  });

  function change(next: () => SummaryPayState) {
    if (pending.current || busy) return;
    try { update(next()); close(); } catch (cause) { failure(cause); }
  }
  function replaceFiles(next: () => SummaryPayState, notice: string) {
    if (pending.current || committing) return;
    setCommitting(true);
    void trackWorkspaceOperation(pending, async () => {
      const value = next();
      update(value);
      close();
      if (dialog?.kind !== "person") setGroup("");
      await flush();
      if (dialog?.kind === "table" || dialog?.kind === "batch") reviewTables(value, dialog.remaining);
      notifyTransient("success", notice);
    }).catch(failure).finally(() => setCommitting(false));
  }
  function saveSetup(setup: PayReportSetup) {
    if (busy || pending.current) return;
    setExporting(true);
    void trackWorkspaceOperation(pending, async () => {
      update(saveReportSetup(state, setup));
      await flush();
      close();
      notifyTransient("success", "Параметри рапорту збережено.");
    }).catch(failure).finally(() => setExporting(false));
  }
  function exportReport(setup: PayReportSetup, header: PayReportHeader, sections: ReportSection[], preview: ReportPreview,
    additional: { header: PayReportHeader; preview: ReportPreview }[] = []) {
    if (!native || busy || pending.current) return;
    setExporting(true);
    void trackWorkspaceOperation(pending, async () => {
      update(saveReportSetup(state, setup));
      await flush();
      const paths = await savePayReports(month, [{ header, preview }, ...additional], sections, setup.approvals);
      if (paths.length) notifyTransient("success", paths.length === 1
        ? "Рапорт збережено · " + paths[0] : "Збережено рапортів · " + paths.length);
    }).catch(failure).finally(() => setExporting(false));
  }
  function moveMonth(value: string) {
    if (!validPaymentMonth(value) || busy) return;
    change(() => ({ ...state, month: value }));
  }
  if (!active && !loaded) return null;
  return <section hidden={!active} className={"sp-workspace" + (dragging ? " sp-drag" : "")} role="tabpanel" aria-label="Виплати">
    <div className="sp-toolbar">
      <div className="sp-calendar">
        <button className="sp-btn" disabled={!loaded || busy || month === "2000-01"} aria-label="Попередній місяць" onClick={() => moveMonth(shiftPaymentMonth(month, -1))}><ChevronLeft size={17} /></button>
        <input type="month" aria-label="Місяць обліку" min="2000-01" max="2200-12" value={month} disabled={!loaded || busy} onChange={(e) => moveMonth(e.target.value)} />
        <button className="sp-btn" disabled={!loaded || busy || month === "2200-12"} aria-label="Наступний місяць" onClick={() => moveMonth(shiftPaymentMonth(month, 1))}><ChevronRight size={17} /></button>
      </div>
      <span className="sp-autosave" role="status">{status === "loading" ? "Відкриття…" : status === "saving" ? "Збереження…" :
        status === "failed" ? "Помилка збереження" : native ? "Збережено" : "Перегляд"}</span>
      <button className="sp-btn" disabled={busy || !loaded} onClick={() => setDialog({ kind: "settings" })}><Settings2 size={16} />Налаштування</button>
      {!!state.review?.length && <button className="sp-btn" disabled={busy}
        onClick={() => setDialog({ kind: "batch", items: payReviewItems(state) })}>
        <AlertTriangle size={16} />Вибрати версії · {state.review.length}
      </button>}
      <button className="sp-btn" disabled={busy || (!sourceCount && !removed)} onClick={() => setDialog({ kind: "sources" })}>
        <Files size={16} />Джерела · {sourceCount}{!!notices && <span className="sp-warning-number"><AlertTriangle size={13} />{notices}</span>}
      </button>
      {!!rows.length && <button className="sp-btn" disabled={!loaded || busy} onClick={() => setDialog({ kind: "report" })}>
        <FileSpreadsheet size={16} />Рапорт на ДВ
      </button>}
      <button className="sp-btn" disabled={busy || !loaded || !native || !rows.length} onClick={() => setDialog({ kind: "export" })}
        title="Усі люди й підрозділи за вибраний місяць у JSON, незалежно від фільтрів">
        <FileOutput size={16} />Експорт таблиці
      </button>
      <button className="sp-btn" disabled={busy || !loaded || !native} onClick={() => importFiles(undefined, true)} title="Завантажити зведені виплати JSON або таблиці XLSX з Редактора">
        <FileInput size={16} />Імпорт виплат
      </button>
      <button className="sp-btn sp-primary" disabled={busy || !loaded || !native} onClick={() => importFiles()}><Plus size={17} />Додати файли</button>
    </div>
    {error && <div className="sp-failure" role="alert">{error}<button className="sp-btn" onClick={retry}>Повторити</button></div>}
    {!error && !loaded && <div className="sp-empty"><LoaderCircle className="spin" />Завантаження даних…</div>}
    {loaded && !rows.length && removed && <div className="sp-empty">
      <p>За цей місяць немає видимих рядків. Видалені рядки можна відновити в джерелах.</p>
      <button className="sp-btn" disabled={busy} onClick={() => setDialog({ kind: "sources" })}>Видалені рядки</button>
    </div>}
    {loaded && !rows.length && !removed && <div className="sp-empty">
      <div className="sp-drop"><UploadCloud size={33} strokeWidth={1.5} />
        <h2>{files.length ? "Опрацьовано ПБД · " + files.length : "Облік виплат за місяць"}</h2>
        <p>{files.length ? "Додайте зведений БЧС у XLSX. Таблиця з’явиться після зіставлення ПІБ. Повторно додавати опрацьовані ПБД не потрібно."
          : "Перетягніть зведені БЧС у XLSX та ПБД у DOCX або DOC. Нові документи збережуться після аналізу. Можна додавати файли за весь місяць або по днях."}</p>
        <p>Перетягніть сюди таблиці виплат зі Зведення БЧС (JSON) або Редактора (XLSX). Їх можна додати разом із документами або через «Імпорт виплат».</p>
        <button className="sp-btn sp-primary" disabled={busy || !native} onClick={() => importFiles()}><FolderOpen size={17} />Вибрати документи</button>
        <small>{native ? "Дні без даних залишаються порожніми. Дату створення підрозділу можна вказати в налаштуваннях." : "Для імпорту відкрийте настільну програму Summary."}</small>
      </div>
    </div>}
    {loaded && !!rows.length && <>
      {!table?.length && !files.some((f) => f.date.startsWith(month)) && <div className="sp-scope">За {paymentMonthLabel(month)} файлів ще немає. Показано наявний список людей.</div>}
      <SummaryPayGrid month={month} rows={rows} units={units} unit={unit} setUnit={setGroup} sources={sources}
        onPerson={openPerson} onCell={openDay} />
    </>}
    {active && busy && !exporting && <div className="sp-overlay" role="status"><LoaderCircle className="spin" size={22} />
      {progress ? <>Опрацьовано {progress.done} з {progress.count}
        <progress aria-label="Опрацьовано файлів" value={progress.done} max={progress.count} />
        <button className="sp-btn" onClick={() => controller.current?.abort()}>Скасувати</button></> : "Збереження змін…"}
    </div>}
    {active && dragging && <div className="sp-overlay">Відпустіть таблиці виплат, БЧС або ПБД для перевірки</div>}
    {active && dialog?.kind === "export" && <SummaryPayExportDialog month={month} count={rows.length} onClose={close} onExport={exportTable} />}
    {active && dialog?.kind === "table" && <SummaryPayTableDialog key={dialog.remaining.length} plan={dialog.plan} fileName={dialog.fileName} onClose={close}
      remaining={dialog.remaining.length} onSkip={() => reviewTables(state, dialog.remaining)}
      onApply={(selection, plan) => replaceFiles(() => {
        if (state !== dialog.plan.state) throw new Error("Дані виплат змінилися. Відкрийте таблицю для перевірки ще раз.");
        return applyPayTable(plan, selection);
      }, "Імпортовано виплати за " + paymentMonthLabel(dialog.plan.month) + ".")} />}
    {active && dialog?.kind === "batch" && <PayBatchDialog items={dialog.items} onClose={close}
      onContinue={dialog.remaining?.length ? () => reviewTables(state, dialog.remaining) : undefined}
      onDiscard={() => replaceFiles(() => ({ ...state, review: undefined }), "Відкладені версії відхилено. Чинні джерела збережено.")}
      onApply={(selected) => replaceFiles(() => applyPayBatch(state, dialog.items, selected), "Застосовано й збережено версій · " + selected.size)} />}
    {active && dialog?.kind === "settings" && <PaySettingsDialog defaultStart={state.defaultStart}
      effective={((index.earliest || state.month).slice(0, 7) + "-01")} onClose={close}
      onSave={(value) => change(() => ({ ...state, defaultStart: value }))} />}
    {active && dialog?.kind === "sources" && <PaySourcesDialog files={files} index={index} onClose={close}
      removed={removed ? { month, rows: removed, restore: (id, name) => replaceFiles(() => restorePayRow(state, id, name), "Рядок відновлено.") } : undefined}
      table={table?.length ? { month, count: table.length, remove: () => replaceFiles(() => removePayTable(state, month), "Імпортовані виплати вилучено за вибраний місяць.") } : undefined}
      onRemove={(file) => replaceFiles(() => ({ ...state, files: files.filter((f) => f !== file) }), "Джерело вилучено з обліку.")} />}
    {active && (dialog?.kind === "report" || editingReportPerson) && <SummaryPayReportDialog state={state} rows={rows} units={units}
      onPerson={(id) => setDialog({ kind: "person", id, fromReport: true })}
      index={index} filter={unit} native={native} busy={exporting} onSave={saveSetup} onClose={close} onExport={exportReport} />}
    {active && dialog?.kind === "person" && row && <SummaryPayCard key={row.id} row={row} defaultStart={start} profile={monthlyProfile ?? state.profiles[row.id]} monthly={!!monthlyProfile}
      reportPerson={state.reportPeople?.[row.id]} units={units} rowUnit={dialog.unit} onClose={close}
      onRemove={(name) => replaceFiles(() => removePayRow(state, row, name), "Рядок видалено. Його можна відновити в джерелах.")}
      onSave={(value, person) => change(() => savePayCard(state, row.id, value, person))} />}
    {active && dialog?.kind === "day" && row && cell && <PayCellDialog row={row} cell={cell} onClose={close}
      onPerson={() => openPerson(row, cell.unit)}
      onSave={(from, through, value) => change(() => changePayDays(state, row.id, from, through, value, cell.unit || null, index))} />}
  </section>;
}
