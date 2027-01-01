import { useRef, useState, type ReactNode } from "react";
import { ArrowRightLeft, Check, FilePlus2, GripVertical, House, Plus, Search, Trash2, UserRoundSearch } from "lucide-react";
import { EditorDialog } from "./EditorDialog";
import { locationKey, MAX_LOCATION_LENGTH, MAX_LOCATIONS, normalizeLocationName, validLocationName } from "./bcsLocations";
import type { ImportPreview } from "./model";
import { addHousing, moveResident, removeEmptyHousing, type HousingBoard, type HousingDraft, type Resident } from "./summaryHousing";
import "./summaryHousing.css";

interface Props {
  preview: ImportPreview;
  board: HousingBoard;
  draft: HousingDraft;
  onUpdate: (next: HousingDraft) => void;
  busy: boolean;
  saving: boolean;
  saveFailed: boolean;
  draggingFiles: boolean;
  onAddFiles: () => void;
  exportButton: ReactNode;
  needsSettings: boolean;
}

const unassigned = "Без локації";

function HousingDialog({ board, person, close, choose, busy }: {
  board: HousingBoard;
  person: Resident | null;
  close: () => void;
  choose: (name: string, create: boolean) => void;
  busy: boolean;
}) {
  const [value, setValue] = useState("");
  const name = normalizeLocationName(value);
  const query = locationKey(name);
  const exists = board.groups.some((group) => locationKey(group.name) === query);
  const warning = board.groups.length - 1 >= MAX_LOCATIONS ? "Досягнуто ліміту локацій."
    : !name ? "" : !validLocationName(value) ? "Перевірте назву локації."
    : exists && !person ? "Така локація вже є." : "";
  const canCreate = !busy && !exists && !warning && !!name;
  return <EditorDialog title={person ? "Змінити локацію" : "Нова локація"} className="housing-dialog"
    showSubmit={!person} submitLabel="Створити" submitDisabled={!canCreate} onClose={close}
    onSubmit={(event) => { event.preventDefault(); if (!person && canCreate) choose(name, true); }}>
    {person && <div className="housing-selection">
      <strong>{person.fullName}</strong>
      <span>{person.unit} · {person.location || unassigned}</span>
      {locationKey(person.original) !== locationKey(person.location) &&
        <button type="button" className="text-button" disabled={busy} onClick={() => choose(person.original, false)}>
          Повернути як у файлі — {person.original || unassigned}
        </button>}
    </div>}
    <input aria-label="Назва локації" type="search" placeholder={person ? "Знайти або створити локацію" : "Назва локації"}
      maxLength={MAX_LOCATION_LENGTH} value={value} onChange={(event) => setValue(event.target.value)} />
    {warning && <p role="alert">{warning}</p>}
    {person && <div className="housing-destinations">
      {board.groups.filter((group) => locationKey(group.name || unassigned).includes(query)).map((group) =>
        <button key={group.name} type="button" disabled={busy || group.name === person.location}
          onClick={() => choose(group.name, false)}>
          <span>{group.name || unassigned}</span>
          {group.name === person.location ? <Check size={16} /> : <small>{group.people.length}</small>}
        </button>)}
      {canCreate && <button type="button" className="housing-create" onClick={() => choose(name, true)}>
        <Plus size={16} />Створити «{name}» і перемістити
      </button>}
    </div>}
  </EditorDialog>;
}

export default function SummaryHousing({ preview, board, draft, onUpdate, busy, saving, saveFailed,
  draggingFiles, onAddFiles, exportButton, needsSettings }: Props) {
  const [search, setSearch] = useState("");
  const [compact, setCompact] = useState(false);
  const [dialog, setDialog] = useState<{ person: Resident | null } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const dragged = useRef<Resident | null>(null);
  const query = locationKey(search);
  const without = board.unassigned.people.length;
  const totalsOnly = compact && !query;
  const shown = board.groups.flatMap((group) => {
    if (!query || locationKey(group.name || unassigned).includes(query)) return [{ group, people: group.people }];
    const people = group.people.filter((person) => locationKey(person.fullName + " " + person.unit).includes(query));
    return people.length ? [{ group, people }] : [];
  });
  function stopDrag() {
    dragged.current = null;
    setDropTarget(null);
  }
  function choose(name: string, create: boolean, person: Resident | null) {
    if (busy) return;
    const next = create ? addHousing(draft, preview, name) : draft;
    onUpdate(person ? moveResident(next, preview.date, person, name) : next);
    setDialog(null);
    if (create) { setSearch(""); setCompact(false); }
  }

  return <section className={`housing-workspace${draggingFiles ? " dragging" : ""}`} aria-label="Схема розміщення людей">
    <header className="housing-overview">
      <div className="panel-header">
        <div>
          <h2>Розміщення людей · {preview.date}</h2>
          <p>{draggingFiles ? "Відпустіть файли, щоб додати їх до зведення."
            : totalsOnly ? "Для зміни локації відкрийте списки або знайдіть людину через пошук."
            : "Натисніть на людину або перетягніть її до іншого блоку."}</p>
        </div>
        <div className="housing-actions">
          <button type="button" className="icon-button" aria-label="Додати файли" title="Додати файли" onClick={onAddFiles} disabled={busy}><FilePlus2 size={17} /></button>
          <button type="button" className="secondary-button" disabled={busy || board.groups.length - 1 >= MAX_LOCATIONS}
            onClick={() => setDialog({ person: null })}><Plus size={16} />Нова локація</button>
          {exportButton}
        </div>
      </div>
      <div className="summary-line">
        <span>Локацій <b>{board.groups.length - 1}</b></span>
        <span>Розподілено <b>{board.assigned} з {board.assigned + without}</b></span>
        <span>На місці <b>{board.present}</b></span>
        <span className={without ? "housing-warning" : ""}>Без локації <b>{without}</b></span>
      </div>
      <div className="housing-tools">
        <label><Search size={16} /><input type="search" aria-label="Пошук людей і локацій" placeholder="ПІБ, підрозділ або локація"
          value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <button type="button" className="secondary-button" aria-pressed={totalsOnly} disabled={!!query}
          onClick={() => setCompact(!compact)}>{totalsOnly ? "Показати списки" : "Згорнути списки"}</button>
        <span role="status">{saveFailed ? "Правки не збережено" : saving ? "Збереження…" : board.request
          ? "Правки збережено для цієї дати. Їх буде враховано в XLSX."
          : "Правки зберігаються у Зведенні за датою БЧС."}</span>
      </div>
    </header>
    {needsSettings && <p className="comparison-warning">Перед експортом перевірте штатну чисельність і назву батальйону у «Зведенні».</p>}
    {!!board.superseded && <p className="comparison-warning">У файлах змінилося розміщення людей ({board.superseded}). Для них показано нові дані з файлів.</p>}
    {!shown.length && <p className="housing-empty">За запитом нічого не знайдено.</p>}
    <div className={totalsOnly ? "housing-grid compact" : "housing-grid"}>
      {shown.map(({ group, people }) => <article key={group.name}
        className={`housing-group${group.name ? "" : " housing-unassigned"}${dropTarget === group.name ? " housing-drop" : ""}`}
        onDragOver={(event) => {
          if (!dragged.current || busy || dragged.current.location === group.name) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDropTarget(group.name);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null);
        }}
        onDrop={(event) => {
          const person = dragged.current;
          if (!person) return;
          event.preventDefault();
          stopDrag();
          if (person.location !== group.name) choose(group.name, false, person);
        }}>
        <header>
          <h3>{group.name ? <House size={17} /> : <UserRoundSearch size={17} />}{group.name || unassigned}</h3>
          {group.local && !group.people.length && <button className="housing-delete" type="button" aria-label={"Видалити порожню локацію " + group.name}
            disabled={busy} onClick={() => onUpdate(removeEmptyHousing(draft, preview, group))}><Trash2 size={15} /></button>}
          <div className="housing-counts"><span>Загалом <b>{group.people.length}</b></span>
            {group.name && <span>На місці <b>{group.present}</b></span>}
            {people.length !== group.people.length && <span>Знайдено <b>{people.length}</b></span>}
          </div>
        </header>
        {!totalsOnly && !people.length && <p className="housing-empty">{group.name ? "Немає закріплених людей" : "Усіх розподілено"}</p>}
        {!totalsOnly && <div className="housing-people">
          {people.map((person) => <button key={person.key} type="button" className="housing-person" disabled={busy}
            aria-label={"Змінити локацію для " + person.fullName}
            draggable={!busy} onDragStart={(event) => {
              dragged.current = person;
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("application/x-bcs-resident", "move");
            }} onDragEnd={stopDrag} onClick={() => setDialog({ person })}>
            <GripVertical size={15} />
            <span><strong>{person.fullName}</strong><small>{person.unit}
              {locationKey(person.location) !== locationKey(person.original) && <em title={"У файлі — " + (person.original || unassigned)}> · Змінено</em>}
            </small></span>
            {person.away && <span className="housing-status">{person.away}</span>}
            <ArrowRightLeft size={15} />
          </button>)}
        </div>}
      </article>)}
    </div>
    {dialog && <HousingDialog board={board} person={dialog.person} close={() => setDialog(null)}
      busy={busy} choose={(name, create) => choose(name, create, dialog.person)} />}
  </section>;
}
