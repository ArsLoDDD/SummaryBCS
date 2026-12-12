import { useId, useMemo, useState, type ReactNode } from "react";
import { Eye, FileSpreadsheet, Settings, Plus } from "lucide-react";
import CustomSelect, { type CustomSelectOption } from "./CustomSelect";
import { EditorDialog } from "./EditorDialog";
import { fieldSummary, startDocumentText, missingFields } from "./documentTextFields";
import { BR_MAX_TEXT_BYTES } from "./brModel";
import DocumentTextEditor from "./DocumentTextEditor";
import type { BcsEditorData } from "./bcsEditorData";
import { newSpreadsheetPattern, spreadsheetPattern } from "./documentPlaceholders";
import type { BrTextOption } from "./brTextCatalog";
import { BR_SECTION_THREE_TEXT_LIMIT } from "./brSectionThree";

export function filterBrTextOptions(entries: BrTextOption[], query: string): BrTextOption[] {
  const terms = query.trim().toLocaleLowerCase("uk").split(/\s+/u).filter(Boolean);
  if (!terms.length) return entries;
  return entries.filter((item) => {
    const text = (item.label + " " + item.text).toLocaleLowerCase("uk");
    return terms.every((term) => text.includes(term));
  });
}

function PatternPreview({ text, date }: { text: string; date?: string }) {
  const pattern = newSpreadsheetPattern(text, date);
  const fields = fieldSummary(pattern);
  return <>
    {fields.length > 0 && <div className="dt-needed" aria-label="Поля шаблону">
      {fields.map((name) => <span key={name}>{name}</span>)}
    </div>}
    <pre className="br-catalog-body">{pattern.split(/(\{\{[^{}\r\n]{1,80}\}\})/gu).map((part, i) =>
      i % 2 && fieldSummary(part).length ? <mark key={i}>{part}</mark> : part)}</pre>
  </>;
}

export function BrReferenceText({ entry }: { entry: BrTextOption }) {
  return <>
    <PatternPreview text={entry.text} />
    {([["pbdText", "ПБД"], ["jbdText", "ЖБД"], ["note", "Примітки"]] as const).map(([field, label]) =>
      entry[field] && <details key={field} className="br-catalog-reference">
        <summary>{label}</summary>{field === "note" ? <pre className="br-catalog-body">{entry[field]}</pre> : <PatternPreview text={entry[field]} />}
      </details>)}
  </>;
}

const PAGE_SIZE = 100;
const INLINE_PAGE_SIZE = 40;
const displayTitle = (label: string): string => label.trim().replace(/^(\P{L}*)(\p{L})/u, (_, prefix: string, letter: string) => prefix + letter.toLocaleUpperCase("uk"));

export interface BrTextCatalogProps {
  catalog: { fileName: string; entries: BrTextOption[] } | null;
  disabled: boolean;
  loading: boolean; loadFailed: boolean; onOpenSettings?: () => void;
}

/** Browses ready-made text. The caller owns the destination and applies any edit. */
export function BrTextCatalogBrowser({ catalog, disabled, loading, loadFailed, onOpenSettings, render, inline = false, hidePreview = false, onInsertText,
  documentLabel = "БР", selectedDate, textLimit = BR_SECTION_THREE_TEXT_LIMIT }: BrTextCatalogProps & {
  render: (fields: ReactNode, selected: BrTextOption | undefined) => ReactNode;
  documentLabel?: "БР" | "ПБД" | "ЖБД"; selectedDate?: string; textLimit?: number;
  inline?: boolean; hidePreview?: boolean; onInsertText?: (text: string, label?: string, id?: string) => void;
}) {
  const [optionId, setOptionId] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const labelCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { label } of catalog?.entries ?? []) {
      const title = displayTitle(label);
      counts.set(title, (counts.get(title) ?? 0) + 1);
    }
    return counts;
  }, [catalog]);
  const matches = useMemo(() => filterBrTextOptions(catalog?.entries ?? [], search), [catalog, search]);
  const pageSize = inline ? INLINE_PAGE_SIZE : PAGE_SIZE;
  const lastPage = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const currentPage = Math.min(lastPage, page);
  const visibleEntries = useMemo(() => matches.slice(currentPage * pageSize, (currentPage + 1) * pageSize), [matches, currentPage, pageSize]);
  const entry = visibleEntries.find((item) => item.id === optionId) ?? (inline ? visibleEntries[0] : undefined);
  const visibleFields = useMemo(() => new Map(visibleEntries.map((row) =>
    [row.id, fieldSummary(spreadsheetPattern(row.text)).join(" · ")])), [visibleEntries]);
  const tooLong = (entry?.text.length ?? 0) > textLimit;
  const options = useMemo(() => visibleEntries.map((entry) => {
    const title = displayTitle(entry.label);
    const display = (labelCounts.get(title) ?? 0) > 1 ? `${title} — ${entry.sheet}, рядок ${entry.row}` : title;
    const hint = hidePreview && visibleFields.get(entry.id);
    return { value: entry.id, label: hint ? display + " — " + hint : display };
  }), [visibleEntries, labelCounts, hidePreview, visibleFields]);
  const unavailable = <div className="br-catalog-empty-state">
    <FileSpreadsheet size={24} aria-hidden="true" />
    <h4 role="status">{loading ? "Завантажуємо готові тексти…" : loadFailed ? "Не вдалося відкрити список" : catalog ? "Немає задач для " + documentLabel : "Список ще не підключено"}</h4>
    {!loading && <>
      <p>{catalog ? "Перевірте колонку " + documentLabel + " у таблиці. " : ""}Налаштувати список задач можна в «Дані → Параметри».</p>
      {onOpenSettings && <button type="button" className="bcs-data-button" disabled={disabled} onClick={onOpenSettings}><Settings size={16} aria-hidden="true" />Відкрити параметри</button>}
    </>}
  </div>;
  const pagination = lastPage > 0 && <div className="br-text-picker-pages"><button type="button" className="bcs-data-button" disabled={disabled || currentPage === 0}
    onClick={() => { setPage(currentPage - 1); setOptionId(""); }}>Назад</button><span>{currentPage + 1} / {lastPage + 1}</span>
    <button type="button" className="bcs-data-button" disabled={disabled || page >= lastPage} onClick={() => { setPage(currentPage + 1); setOptionId(""); }}>Далі</button></div>;
  if (inline) return render(<div className="br-catalog-browser">
    {catalog && (catalog.entries.length || documentLabel === "БР") ? <>
      <input type="search" className="br-catalog-search" placeholder="Пошук за назвою або текстом" aria-label="Знайти задачу" value={search}
        disabled={disabled} onChange={(event) => { setSearch(event.target.value); setOptionId(""); setPage(0); }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (entry && !disabled && !tooLong && !event.repeat) onInsertText?.(entry.text, entry.label, entry.id);
          }
        }} />
      <div className="br-catalog-columns">
        <section className="br-catalog-panel" aria-label="Готові тексти">
          <header><h4>Задачі</h4><span aria-label="Кількість знайдених текстів">{matches.length}</span></header>
          {visibleEntries.length ? <ol className="br-catalog-rows" start={currentPage * pageSize + 1}>{visibleEntries.map((record, index) => <li key={record.id}>
            <button type="button" aria-pressed={record.id === entry?.id} disabled={disabled || record.text.length > textLimit}
              onClick={() => { if (!disabled && record.text.length <= textLimit) onInsertText?.(record.text, record.label, record.id); }}
              title={record.text.length > textLimit ? "Текст перевищує ліміт" : "Додати задачу"}>
              <span className="br-catalog-row-number">{currentPage * pageSize + index + 1}.</span>
              <span className="br-catalog-row-label">{displayTitle(record.label)}</span><Plus size={15} aria-hidden="true" />
              {visibleFields.get(record.id) && <small className="dt-need-line">{visibleFields.get(record.id)}</small>}
              {(labelCounts.get(displayTitle(record.label)) ?? 0) > 1 && <small>{record.sheet} · рядок {record.row}</small>}
            </button>
            <button type="button" className="br-catalog-inspect" aria-label={"Переглянути рядок " + record.row + " · " + record.sheet}
              title={documentLabel === "БР" ? "Переглянути тексти БР, ПБД та ЖБД" : "Переглянути задачу"} disabled={disabled} onClick={() => setOptionId(record.id)}>
              <Eye size={16} aria-hidden="true" />
            </button>
          </li>)}</ol> : <p className="br-catalog-empty">{catalog.entries.length ? "Збігів немає." : "Довідник містить лише тексти звітів."}</p>}
          {pagination}
        </section>
        <section className="br-catalog-panel br-catalog-preview" aria-label="Перегляд тексту">
          <header><h4>Текст {documentLabel}</h4>{entry && <span>Рядок {entry.row}</span>}</header>
          {entry ? <div className="br-catalog-detail" key={entry.id}>{documentLabel === "БР" ? <BrReferenceText entry={entry} /> : <>
            <PatternPreview text={entry.text} date={selectedDate} />
            {entry.note && <p className="br-muted">{entry.note}</p>}
          </>}</div> : <p className="br-catalog-empty">Змініть пошуковий запит.</p>}
          <div className="br-catalog-preview-actions">{tooLong && <span className="br-section-three-picker-error">Понад {textLimit} символів</span>}<button type="button" className="bcs-data-button bcs-data-button-primary" disabled={disabled || !entry || !onInsertText || tooLong}
            onClick={() => { if (!disabled && entry && !tooLong) onInsertText?.(entry.text, entry.label, entry.id); }}><Plus size={15} />Додати задачу</button></div>
        </section>
      </div>
    </> : unavailable}
  </div>, entry);
  return render(<div className="br-text-catalog-fields">
    {catalog ? <>
    <div className="br-catalog-source br-catalog-source-legacy" title={catalog.fileName}><FileSpreadsheet size={16} aria-hidden="true" /><span>{catalog.fileName}</span></div>
    <label className="bcs-data-field"><span>Пошук</span><input type="search" placeholder="Знайти за назвою або текстом" value={search} disabled={disabled}
      onChange={(event) => { setSearch(event.target.value); setOptionId(""); setPage(0); }} /></label>
    <div className="br-field"><span>Готовий текст</span><CustomSelect ariaLabel="Готовий текст за короткою назвою" value={optionId} options={options} onChange={setOptionId}
      placeholder={matches.length ? "Оберіть текст" : "Не знайдено"} disabled={disabled || !matches.length} portal /></div>
    {pagination}
    {!hidePreview && <label className="bcs-data-field"><span>Текст із таблиці</span><textarea rows={5} value={entry?.text ?? ""} readOnly /></label>}
    </> : unavailable}
  </div>, entry);
}

interface ParagraphTarget {
  paragraphs: ReadonlyArray<CustomSelectOption>; initialParagraphId: string;
  onClose: () => void; onInsert: (paragraphId: string, text: string) => void;
  data?: BcsEditorData; unitName?: string; office?: string;
}

/** A custom Word document receives a completed text snapshot at the chosen paragraph. */
export default function BrTextPicker(props: BrTextCatalogProps & ParagraphTarget) {
  const [paragraphId, setParagraphId] = useState(props.initialParagraphId);
  return <BrTextCatalogBrowser {...props} hidePreview render={(fields, entry) =>
    <ParagraphInsertDialog key={entry?.id ?? "empty"} {...props} fields={fields} entry={entry}
      paragraphId={paragraphId} onParagraph={setParagraphId} />} />;
}

function ParagraphInsertDialog({ data, unitName, office, catalog, disabled, onClose, onInsert, fields, entry, paragraphs, paragraphId, onParagraph }:
  BrTextCatalogProps & ParagraphTarget & { fields: ReactNode; entry?: BrTextOption; paragraphId: string; onParagraph: (id: string) => void }) {
  const id = useId();
  const [fragment, setFragment] = useState(() =>
    startDocumentText(newSpreadsheetPattern(entry?.text ?? ""), BR_MAX_TEXT_BYTES, unitName, office));
  const tooLong = new TextEncoder().encode(fragment.text).length > BR_MAX_TEXT_BYTES;
  const canInsert = !disabled && !!entry && !tooLong && !!fragment.text.trim()
    && !(fragment.fill && missingFields(fragment.fill).length) && paragraphs.some(({ value }) => value === paragraphId);
  return <EditorDialog title="Додати задачу" className={catalog ? "br-text-picker" : "br-text-picker br-text-picker-unloaded"}
    submitLabel="Вставити" submitDisabled={!canInsert} onClose={onClose}
    onSubmit={(event) => { event.preventDefault(); if (canInsert) onInsert(paragraphId, fragment.text); }}>
    {fields}
    {entry && <DocumentTextEditor id={id} label="Фрагмент БР" value={fragment} data={data} disabled={disabled}
      source={{ id: entry.id, column: "text", original: entry.text }} max={BR_MAX_TEXT_BYTES} onChange={setFragment} />}
    {tooLong && <p className="br-form-warning" role="alert">Скоротіть фрагмент до 32 КБ.</p>}
    {catalog && <div className="br-field"><span>Додати після тексту абзацу</span><CustomSelect ariaLabel="Абзац для вставки" value={paragraphId}
      options={paragraphs} onChange={onParagraph} disabled={disabled} placeholder="Оберіть абзац" portal /></div>}
  </EditorDialog>;
}
