import JournalDayEditor, { type DailyJournal } from "./JournalDayEditor";
import { editReportFragments } from "./reportFragments";
import type { BcsEditorData } from "./bcsEditorData";
import ReportTextPicker from "./ReportTextPicker";
import { useEffect, useMemo, useState, type MutableRefObject, type ReactNode } from "react";
import { ArrowLeft, ArrowUpRight, BookOpen, Pencil, Plus, Search, Trash2 } from "lucide-react";
import CustomSelect, { type CustomSelectOption } from "./CustomSelect";
import { registerWorkspaceFlush } from "./workspaceClose";
import { EditorDialog } from "./EditorDialog";
import { displayCrewDate, validCrewDate } from "./crewRegister";
import {
  filterJournal, journalDate, JOURNAL_LIMIT, JOURNAL_TEXT_LIMIT,
  sameEntry, updateJournal, validJournalText, validJournalPlace, type JournalEntry,
} from "./documentJournalModel";
import { useEditorScroll, type EditorScrollMemory } from "./useEditorScroll";
import "./DocumentJournal.css";

type References = Pick<JournalEntry, "brId" | "pbdDate">;
type Options = readonly CustomSelectOption[];
export interface JournalNavigation {
  dayDate: string;
  showEntries: boolean;
  date: string;
  query: string;
  page: number;
  scroll: EditorScrollMemory;
  narrowView: "editor" | "document";
}
export interface DocumentJournalProps {
  navigation?: MutableRefObject<JournalNavigation | null>;
  entries: readonly JournalEntry[];
  brOptions: Options;
  pbdOptions: Options;
  directory?: BcsEditorData;
  unitName?: string; office?: string;
  positions?: readonly { id: string; name: string }[];
  disabled: boolean;
  onChange: (next: JournalEntry[]) => boolean;
  onOpenCatalogSettings?: () => void;
  onOpenBr: (id: string) => void;
  onOpenPbd: (date: string) => void;
  initialReference?: References;
  status?: ReactNode;
  daily?: DailyJournal;
}

const pageSize = 40;
function newDraft(date: string, reference?: References) {
  const entry = { id: globalThis.crypto.randomUUID(), date: date || reference?.pbdDate || journalDate(), text: "", ...reference };
  return { initial: entry, entry, creating: true };
}
interface Draft { initial: JournalEntry; entry: JournalEntry; creating: boolean }

function optionsWithClear(options: Options, value: string | undefined, empty: string, missing: string): Options {
  const unavailable = value && !options.some((option) => option.value === value);
  return [{ value: "", label: empty }, ...(unavailable ? [{ value, label: missing, disabled: true }] : []), ...options];
}

/** Only the user creates entries. Document links open the explicitly selected source. */
export default function DocumentJournal({ navigation, entries, brOptions, pbdOptions, positions = [], directory, unitName, office, disabled, onChange, onOpenCatalogSettings, onOpenBr, onOpenPbd, initialReference, status, daily }: DocumentJournalProps) {
  // Following a specific BR/PBD link takes priority over the last journal visit.
  const [previous] = useState(() => initialReference ? null : navigation?.current);
  const [scroll] = useState<EditorScrollMemory>(() => previous?.scroll ?? new Map());
  const [narrowView, setNarrowView] = useState(previous?.narrowView ?? "editor");
  const [dayDate, setDayDate] = useState(() => {
    if (previous) return previous.dayDate;
    const linked = initialReference?.pbdDate;
    const selected = daily?.reports?.selectedDate;
    if (linked && validCrewDate(linked)) return linked;
    return selected && validCrewDate(selected) ? selected : journalDate();
  });
  const [showEntries, setShowEntries] = useState(previous?.showEntries ?? Boolean(initialReference?.brId));
  const [date, setDate] = useState(previous?.date ?? "");
  const entryDate = date || (daily ? dayDate : "");
  const [query, setQuery] = useState(previous?.query ?? "");
  const [page, setPage] = useState(previous?.page ?? 0);
  const full = entries.length >= JOURNAL_LIMIT;
  const [draft, setDraft] = useState<Draft | null>(() => initialReference && !(daily && initialReference.pbdDate) && !full ? newDraft(daily ? dayDate : "", initialReference) : null);
  const [deleting, setDeleting] = useState<JournalEntry | null>(null);
  const [discard, setDiscard] = useState(false);
  const [error, setError] = useState("");
  const brNames = useMemo(() => new Map(brOptions.map(({ value, label }) => [value, label])), [brOptions]);
  const pbdNames = useMemo(() => new Map(pbdOptions.map(({ value, label }) => [value, label])), [pbdOptions]);
  const results = useMemo(() => filterJournal(entries, date, query, brNames, pbdNames), [entries, date, query, brNames, pbdNames]);
  const lastPage = Math.max(0, Math.ceil(results.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const entryScroll = useEditorScroll(scroll, "entries-" + currentPage);
  const dayScroll = useEditorScroll(scroll, "fields-" + dayDate);
  useEffect(() => {
    if (navigation) navigation.current = { dayDate, showEntries, date, query, page: currentPage, scroll, narrowView };
  }, [navigation, dayDate, showEntries, date, query, currentPage, scroll, narrowView]);
  const locked = disabled || Boolean(draft || deleting);
  const dirty = draft && !sameEntry(draft.initial, draft.entry);
  useEffect(() => {
    if (!dirty) return;
    return registerWorkspaceFlush(async () => { throw new Error("Спочатку збережіть або скасуйте запис ЖБД."); });
  }, [dirty]);
  const place = draft?.entry.place;
  const placeNames = [...new Set(positions.map((row) => row.name.trim()).filter((name) => validJournalPlace({ kind: "position", name })))];
  if (place?.kind === "position" && place.name && !placeNames.includes(place.name)) placeNames.push(place.name);
  const valid = draft && validCrewDate(draft.entry.date) && validJournalText(draft.entry.text) && (!place || validJournalPlace(place));
  function resetFilters() { setDate(""); setQuery(""); setPage(0); }
  function close() { setDeleting(null); setDraft(null); setDiscard(false); setError(""); }
  function change(fields: Partial<JournalEntry>) {
    if (!draft || disabled) return;
    setError("");
    setDraft({ ...draft, entry: { ...draft.entry, ...fields } });
  }
  function save(previous: JournalEntry | null, next: JournalEntry | null) {
    if (disabled) return;
    const updated = updateJournal(entries, previous, next);
    if (!updated) { setError("Перелік записів змінився. Відкрийте запис знову."); return; }
    if (!onChange(updated)) { setError("Не вдалося зберегти зміни. Спробуйте ще раз."); return; }
    if (next) {
      if (daily) setDayDate(next.date);
      const isSaved = (entry: JournalEntry) => entry.id === next.id;
      let index = filterJournal(updated, date, query, brNames, pbdNames).findIndex(isSaved);
      if (index < 0) {
        resetFilters();
        index = filterJournal(updated, "", "", brNames, pbdNames).findIndex(isSaved);
      }
      setPage(Math.floor(index / pageSize));
    }
    close();
  }
  if (daily && !showEntries) {
    return <JournalDayEditor key={dayDate} {...daily} entries={entries} unitName={unitName} disabled={locked}
      scrollMemory={scroll} fieldsViewport={dayScroll.bindings} initialView={narrowView} onViewChange={setNarrowView}
      date={dayDate} onDate={setDayDate} onOpenPbd={onOpenPbd} status={daily.status ?? status}
      onShowEntries={() => { setDate(dayDate); setQuery(""); setPage(0); setShowEntries(true); }} />;
  }
  return <section className="editor-document-body jbd-workspace" aria-label="Журнал документів">
    <header className="journal-toolbar">
      {daily ? <button className="crew-button" type="button" disabled={locked}
        onClick={() => { if (validCrewDate(date)) setDayDate(date); setShowEntries(false); }}>
        <ArrowLeft size={16} />До ЖБД за {displayCrewDate(validCrewDate(date) ? date : dayDate)}
      </button> : <h2>ЖБД</h2>}
      <label className="bcs-data-search"><Search size={17} aria-hidden="true" /><input type="search" aria-label="Пошук у ЖБД"
        placeholder="Текст або назва документа" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} /></label>
      <label className="journal-date">Дата<input type="date" aria-label="Дата записів ЖБД" min="2000-01-01" max="2200-12-31"
        value={date} onChange={(event) => { setDate(event.target.value); setPage(0); }} /></label>
      {(query || date) && <button className="text-button" type="button" onClick={resetFilters}>Скинути</button>}
      <span className="journal-count" role="status">{query || date ? results.length + " з " : ""}{entries.length} у журналі</span>
      {daily?.status ?? status}
      <ReportTextPicker data={directory} unitName={unitName} office={office} column="jbdText"
        value="" date={entryDate} disabled={locked || full} onOpenSettings={onOpenCatalogSettings}
        onChange={(text, fragments) => {
          const fresh = newDraft(entryDate);
          setDraft({ ...fresh, entry: { ...fresh.entry, text, fragments } });
        }} />
      <button type="button" className="bcs-data-button bcs-data-button-primary" disabled={locked || full}
        onClick={() => setDraft(newDraft(entryDate))}><Plus size={16} aria-hidden="true" />Додати запис</button>
    </header>
    {full && <div className="bcs-storage-warning" role="status">Досягнуто ліміту записів ЖБД ({JOURNAL_LIMIT}).</div>}
    <div className="journal-scroll" key={currentPage} {...entryScroll.bindings}>
      {results.length === 0 ? <div className="journal-empty"><BookOpen size={28} aria-hidden="true" />
        <strong>{entries.length ? "Записів за цим запитом немає" : daily ? "Окремих записів ще немає" : "У журналі ще немає записів"}</strong>
        {!entries.length && <span>{daily ? "Записи за вибрану дату можна переглянути в пункті 6.2 ЖБД." : "Додайте текст і за потреби виберіть БР або ПБД."}</span>}
      </div> : <ol className="journal-list">{results.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map((entry) => {
        const br = entry.brId && brNames.get(entry.brId);
        const pbd = entry.pbdDate && pbdNames.get(entry.pbdDate);
        const title = displayCrewDate(entry.date);
        return <li key={entry.id}>
          <time dateTime={entry.date}>{title}</time>
          <div className="journal-body">
            {entry.place && <div className="journal-place-label">{entry.place.kind === "area" ? "Район" : "Позиція"} · {entry.place.name}</div>}
            <p>{entry.text}</p>
            {(entry.brId || entry.pbdDate) && <div className="journal-links">
              {entry.brId && (br ? <button type="button" disabled={locked} onClick={() => onOpenBr(entry.brId!)}>
                <span>{br}</span><ArrowUpRight size={15} aria-hidden="true" /></button> : <span>БР недоступний</span>)}
              {entry.pbdDate && (pbd ? <button type="button" disabled={locked} onClick={() => onOpenPbd(entry.pbdDate!)}>
                <span>{pbd}</span><ArrowUpRight size={15} aria-hidden="true" /></button> : <span>ПБД за {displayCrewDate(entry.pbdDate)} недоступне</span>)}
            </div>}
          </div>
          <div className="journal-actions">
            <button type="button" className="bcs-data-icon-button" title="Редагувати" aria-label={"Редагувати запис за " + title} disabled={locked}
              onClick={() => setDraft({ initial: entry, entry, creating: false })}><Pencil size={15} aria-hidden="true" /></button>
            <button type="button" className="bcs-data-icon-button bcs-data-delete" title="Видалити" aria-label={"Видалити запис за " + title} disabled={locked}
              onClick={() => setDeleting(entry)}><Trash2 size={15} aria-hidden="true" /></button>
          </div>
        </li>;
      })}</ol>}
    </div>
    {lastPage > 0 && <div className="journal-pages">
      <button type="button" className="bcs-data-button" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>Назад</button>
      <span>{currentPage + 1} / {lastPage + 1}</span>
      <button type="button" className="bcs-data-button" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>Далі</button>
    </div>}
    {draft && !discard && <EditorDialog title={draft.creating ? "Новий запис ЖБД" : "Редагувати запис ЖБД"}
      className="journal-dialog" submitDisabled={disabled || !valid || !dirty} onClose={() => dirty ? setDiscard(true) : close()}
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && dirty) save(draft.creating ? null : draft.initial, draft.entry);
      }}>
      <label className="bcs-data-field">Дата запису<input type="date" min="2000-01-01" max="2200-12-31" value={draft.entry.date}
        disabled={disabled} onChange={(event) => change({ date: event.target.value })} /></label>
      <label className="bcs-data-field">Текст запису<textarea rows={6} value={draft.entry.text} maxLength={JOURNAL_TEXT_LIMIT} disabled={disabled}
        onChange={(event) => change({ text: event.target.value,
          fragments: editReportFragments(draft.entry.text, event.target.value, draft.entry.fragments, JOURNAL_TEXT_LIMIT) })} /></label>
      <ReportTextPicker data={directory} unitName={unitName} office={office} column="jbdText" value={draft.entry.text} disabled={disabled}
        fragments={draft.entry.fragments} date={draft.entry.date} onOpenSettings={dirty ? undefined : onOpenCatalogSettings}
        onChange={(text, fragments) => change({ text, fragments })} />
      <div className="journal-place">
        <div className="bcs-data-field">Місце в записі<CustomSelect portal ariaLabel="Тип місця запису" value={place?.kind ?? ""}
          options={[{ value: "", label: "Без місця" }, { value: "position", label: "Позиція" }, { value: "area", label: "Район вручну" }]}
          disabled={disabled} onChange={(kind) => {
            if (kind !== place?.kind) change({ place: kind === "position" || kind === "area" ? { kind, name: "" } : undefined });
          }} /></div>
        {place?.kind === "position" && <div className="bcs-data-field">Назва позиції<CustomSelect portal ariaLabel="Назва позиції в ЖБД"
          placeholder={placeNames.length ? "Оберіть назву" : "У «Даних» немає назв"} value={place.name} disabled={disabled || !placeNames.length}
          options={placeNames.map((name) => ({ value: name, label: name }))}
          onChange={(name) => change({ place: { kind: "position", name } })} /></div>}
        {place?.kind === "area" && <label className="bcs-data-field">Район<input aria-label="Район у ЖБД" value={place.name}
          disabled={disabled} maxLength={250} onChange={(event) => change({ place: { kind: "area", name: event.target.value } })} /></label>}
      </div>
      <div className="bcs-data-field">БР<CustomSelect portal ariaLabel="Пов’язаний БР" value={draft.entry.brId ?? ""}
        options={optionsWithClear(brOptions, draft.entry.brId, "Без БР", "БР недоступний")} disabled={disabled}
        onChange={(value) => change({ brId: value || undefined })} /></div>
      <div className="bcs-data-field">ПБД<CustomSelect portal ariaLabel="Пов’язане ПБД" value={draft.entry.pbdDate ?? ""}
        options={optionsWithClear(pbdOptions, draft.entry.pbdDate, "Без ПБД", "ПБД недоступне")} disabled={disabled}
        onChange={(value) => change({ pbdDate: value || undefined })} /></div>
      {(!validCrewDate(draft.entry.date) || draft.entry.text && !validJournalText(draft.entry.text)) &&
        <p className="journal-error" role="alert">Вкажіть коректну дату й заповніть текст без службових символів.</p>}
      {error && <p className="journal-error" role="alert">{error}</p>}
    </EditorDialog>}
    {discard && <EditorDialog title="Відкинути зміни?" className="editor-confirm-dialog" destructive submitLabel="Відкинути"
      onClose={() => setDiscard(false)} onSubmit={(event) => { event.preventDefault(); close(); }}>
      <p>Незбережені зміни в записі ЖБД буде втрачено.</p>
    </EditorDialog>}
    {deleting && <EditorDialog title="Видалити запис ЖБД?" className="editor-confirm-dialog" destructive submitLabel="Видалити"
      submitDisabled={disabled} onClose={close} onSubmit={(event) => { event.preventDefault(); save(deleting, null); }}>
      <p>Запис за {displayCrewDate(deleting.date)} буде видалено. Пов’язані документи залишаться без змін.</p>
      <blockquote className="journal-excerpt">{deleting.text}</blockquote>
      {error && <p className="journal-error" role="alert">{error}</p>}
    </EditorDialog>}
  </section>;
}
