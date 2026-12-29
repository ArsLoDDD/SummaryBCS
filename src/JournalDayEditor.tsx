import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, BookOpen, Download, FileText, FolderOpen, Settings2 } from "lucide-react";
import { displayCrewDate, validCrewDate } from "./crewRegister";
import type { JournalEntry } from "./documentJournalModel";
import type { DocumentRequisites } from "./documentRequisites";
import { hasReportContent } from "./documentArchive";
import { buildJournalDay, syncJournalSheet, type JournalSheet } from "./journalSheet";
import headings from "./journalHeadings.json";
import { shiftPbdDate, type PbdWorkspaceState } from "./pbdModel";
import { registerWorkspaceFlush } from "./workspaceClose";
import ReportDateControl from "./ReportDateControl";
import type { EditorScrollMemory, useEditorScroll } from "./useEditorScroll";
import ManualDocumentPreview from "./ManualDocumentPreview";
import "./pbd.css";
import "./br.css";
import "./JournalDayEditor.css";

export interface DailyJournal {
  native: boolean;
  sheets?: Record<string, JournalSheet>;
  reports: PbdWorkspaceState | null;
  settings?: DocumentRequisites;
  onEdit: (sheet: JournalSheet) => boolean;
  onSaveAs: (sheet: JournalSheet) => void;
  onOpenFolder: () => void;
  status?: ReactNode;
}
interface DayProps extends DailyJournal {
  scrollMemory?: EditorScrollMemory;
  fieldsViewport?: ReturnType<typeof useEditorScroll>["bindings"];
  initialView?: "editor" | "document";
  onViewChange?: (view: "editor" | "document") => void;
  entries: readonly JournalEntry[];
  unitName?: string;
  disabled: boolean;
  date: string;
  onDate: (date: string) => void;
  onShowEntries: () => void;
  onOpenPbd: (date: string) => void;
}

function plainText(sheet: JournalSheet) {
  return [sheet.title, displayCrewDate(sheet.date) + " · " + sheet.time, sheet.note,
    ...headings.flatMap(({ id, title }) => [title, sheet.fields[id]]),
    sheet.position, [sheet.rank, sheet.signer].filter(Boolean).join("\t")].join("\n");
}

/** The selected day is keyed by date so temporary input never travels to another day. */
export default function JournalDayEditor({ date, sheets, entries, reports, settings, unitName, native, status,
  scrollMemory, fieldsViewport, initialView, onViewChange, disabled, onEdit, onSaveAs, onOpenFolder, onDate, onOpenPbd, onShowEntries }: DayProps) {
  const report = reports?.days[date];
  const tomorrow = shiftPbdDate(date, 1);
  const following = reports?.days[tomorrow];
  const { sheet: source, review } = useMemo(() => buildJournalDay(date, report, entries, unitName, settings, following),
    [date, report, entries, unitName, settings, following]);
  const stored = sheets?.[date] ? syncJournalSheet(sheets[date], source) : source;
  const sources = [
    { period: "00:00–18:00", date, report },
    { period: "18:01–23:59", date: tomorrow, report: following },
  ].map((item) => ({ ...item, available: hasReportContent(item.report) }));
  const incomplete = sources.some((item) => !item.available);
  const reviewSections = [...new Set(review.map((item) => item.section))];
  const [failed, setFailed] = useState<JournalSheet | null>(null);
  const [partialTime, setPartialTime] = useState<string | null>(null);
  const [narrowView, setNarrowView] = useState<"editor" | "document">(initialView ?? "editor");
  function chooseView(view: "editor" | "document") {
    setNarrowView(view);
    onViewChange?.(view);
  }
  const sheet = failed ?? stored;
  const pending = !!failed || partialTime !== null;
  const printable = !!sheet.title.trim() && Object.values(sheet.fields).some((value) => value.trim());
  const count = entries.filter((entry) => entry.date === date).length;
  const unit = report?.values.unit_short_name?.trim() || unitName;
  useEffect(() => {
    if (!pending) return;
    return registerWorkspaceFlush(async () => {
      throw new Error("Завершіть редагування ЖБД за " + displayCrewDate(date) + ".");
    });
  }, [date, pending]);

  function change(next: JournalSheet) {
    if (!disabled) setFailed(onEdit(next) ? null : next);
  }
  function changeTime(value: string) {
    // A native time input can emit an empty string between the hour and minute.
    if (!/^([01]\d|2[0-3]):[0-5]\d$/u.test(value)) { setPartialTime(value); return; }
    setPartialTime(null);
    change({ ...sheet, time: value });
  }
  function changeField(id: string, text: string) {
    change({ ...sheet, fields: { ...sheet.fields, [id]: text } });
  }

  return <section className="editor-document-body pbd-workspace jbd-workspace" aria-label="Журнал бойових дій">
    <header className="pbd-heading">
      <div><h2>ЖБД</h2><p>Журнал бойових дій{unit ? " · " + unit : ""}</p></div>
      <ReportDateControl value={date} label="Дата ЖБД" previousLabel="Попередня дата ЖБД" nextLabel="Наступна дата ЖБД"
        disabled={disabled || pending} onChange={(next) => { if (validCrewDate(next) && next !== date) onDate(next); }} />
    </header>
    <div className="pbd-toolbar">
      <span className="pbd-period">00:00–23:59{incomplete && " · Бракує даних ПБД"}
        {reviewSections.length > 0 && " · Пунктів для звірки — " + reviewSections.length}</span>
      <button type="button" className="crew-button" disabled={disabled || pending} onClick={onShowEntries}>
        <BookOpen size={16} />Записи · {count}</button>
      <button type="button" className="crew-button" disabled={disabled || !native} onClick={onOpenFolder}>
        <FolderOpen size={16} />Відкрити папку</button>
      <button type="button" className="crew-button primary" disabled={disabled || pending || !native || !printable}
        title={!native ? "Збереження Word доступне у встановленій програмі." : !printable ? "Вкажіть заголовок та заповніть хоча б один пункт." : undefined}
        onClick={() => onSaveAs(sheet)}><Download size={16} />Зберегти як…</button>
      {pending ? <div className="br-save-status is-error" role="alert">
        {partialTime !== null ? <>Укажіть час<button className="crew-button" type="button" disabled={disabled}
          onClick={() => setPartialTime(null)}>Повернути {sheet.time}</button></> :
          <>Зміни не збережено<button className="crew-button" type="button" disabled={disabled}
            onClick={() => change(sheet)}>Повторити збереження</button></>}
      </div> : status}
    </div>
    <div className="pbd-narrow-tabs" role="tablist" aria-label="Відображення ЖБД">
      <button type="button" role="tab" aria-selected={narrowView === "editor"} onClick={() => chooseView("editor")}><Settings2 size={15} />Заповнення</button>
      <button type="button" role="tab" aria-selected={narrowView === "document"} onClick={() => chooseView("document")}><FileText size={15} />Документ</button>
    </div>
    <div className={"pbd-layout journal-day-layout pbd-show-" + narrowView}>
      <aside className="pbd-controls" {...fieldsViewport} aria-label="Заповнення ЖБД">
        <section className="pbd-section journal-sources" aria-label="Джерела ЖБД">
          <header><h3>Підсумкові донесення</h3></header>
          <div className="pbd-section-content">
            {sources.map((item) => {
              const number = item.report?.values.report_number?.trim().replace(/^№\s*/u, "");
              return <div key={item.date}>
                <strong>{item.period}</strong>
                {item.available ? <button type="button" className="journal-source-link" disabled={disabled || pending}
                  onClick={() => onOpenPbd(item.date)}>ПБД{number && " №" + number} за {displayCrewDate(item.date)}
                  <ArrowUpRight size={14} /></button> : <span>Немає ПБД за {displayCrewDate(item.date)}</span>}
              </div>;
            })}
            {incomplete && <small>Коли з’явиться ПБД, журнал доповниться автоматично. Пункти з ручними правками збережуться.</small>}
            {reviewSections.length > 0 && <div className="journal-review-links">Звірити пункти
              {reviewSections.map((id) => <button key={id} type="button" onClick={() => {
                const detail = document.getElementById("journal-review-" + id) as HTMLDetailsElement | null;
                if (!detail) return;
                detail.open = true;
                detail.scrollIntoView({ block: "center", behavior: "smooth" });
                detail.querySelector("summary")?.focus({ preventScroll: true });
              }}>{id}</button>)}
            </div>}
          </div>
        </section>
        <section className="pbd-section">
          <header><h3>Реквізити ЖБД</h3></header>
          <div className="pbd-section-content journal-day-heading">
            <label className="pbd-field pbd-field-wide"><span>Заголовок</span><textarea rows={2} disabled={disabled} value={sheet.title}
              onChange={(e) => change({ ...sheet, title: e.target.value })} /></label>
            <label className="pbd-field"><span>Час</span><input type="time" disabled={disabled} value={partialTime ?? sheet.time}
              aria-invalid={partialTime !== null} onChange={(e) => changeTime(e.target.value)} /></label>
            <label className="pbd-field"><span>Примітка</span><textarea rows={2} disabled={disabled} value={sheet.note}
              onChange={(e) => change({ ...sheet, note: e.target.value })} /></label>
          </div>
        </section>
        {headings.map(({ id, title, defaultText }) => {
          const withheld = review.filter((item) => item.section === id);
          const text = sheet.fields[id];
          const from = source.fields[id];
          const same = from && text === from;
          const fromTemplate = from === defaultText;
          return <section key={id} className="pbd-section journal-section">
            <div className="pbd-section-content">
              <label className="pbd-field"><strong>{title}</strong>
                {same && !sheet.manual?.includes(id) && <small>{fromTemplate ? "З шаблону" : id === "6.2" ? "З документів дня" : "З ПБД"}</small>}
                <textarea rows={Math.min(12, Math.max(2, text.split("\n").length + 1, Math.ceil(text.length / 48)))}
                  aria-label={title} disabled={disabled} value={text} onChange={(e) => changeField(id, e.target.value)}
                  placeholder={id === "6" || id === "10" ? "Вступ до підпунктів за потреби" : "Введіть текст"} /></label>
              {withheld.length > 0 && <details className="journal-review" id={"journal-review-" + id}>
                <summary>Звірити з ПБД · {withheld.length}</summary>
                <small>За цими записами не вдалося точно визначити дані за календарну добу. Внесіть у пункт лише те, що стосується {displayCrewDate(date)}.</small>
                {withheld.map((item, index) => <p key={index}><b>ПБД за {displayCrewDate(item.reportDate)}</b>{"\n"}{item.text}</p>)}
              </details>}
              {from && !same && <details><summary>{fromTemplate ? "Порівняти з шаблоном" : "Порівняти з текстом за цю дату"}</summary>
                <p>{from}</p><button type="button" className="crew-button" disabled={disabled}
                  onClick={() => changeField(id, from)}>Замінити лише цей пункт</button></details>}
            </div>
          </section>;
        })}
        <section className="pbd-section">
          <header><h3>Підписант</h3></header>
          <div className="pbd-section-content pbd-field-grid">
            <label className="pbd-field pbd-field-wide"><span>Посада підписанта</span><textarea rows={2} disabled={disabled} value={sheet.position}
              onChange={(e) => change({ ...sheet, position: e.target.value })} /></label>
            <label className="pbd-field"><span>Звання</span><input disabled={disabled} value={sheet.rank}
              onChange={(e) => change({ ...sheet, rank: e.target.value })} /></label>
            <label className="pbd-field"><span>Ім’я та прізвище</span><input disabled={disabled} value={sheet.signer}
              onChange={(e) => change({ ...sheet, signer: e.target.value })} /></label>
          </div>
        </section>
      </aside>
      {printable ? <ManualDocumentPreview scrollMemory={scrollMemory} documentId={date} active native={native} journalSheet={sheet} plainText={native ? "" : plainText(sheet)} />
        : <section className="pbd-preview-panel journal-empty" aria-label="Перегляд Word">
          <FileText size={28} aria-hidden="true" />
          <strong>ЖБД за {displayCrewDate(date)}</strong>
          <span>{sheet.title.trim() ? "Заповніть хоча б один пункт для перегляду документа." : "Вкажіть заголовок для перегляду документа."}</span>
        </section>}
    </div>
  </section>;
}
