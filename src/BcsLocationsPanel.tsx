import { useMemo, useState } from "react";
import { Pencil, Plus, Search, Trash2, UserMinus, UserPlus } from "lucide-react";
import { rosterBlockName } from "./BlockRoster";
import CustomSelect from "./CustomSelect";
import { EditorDialog } from "./EditorDialog";
import type { BcsEditorData, EditorPersonnelRow } from "./bcsEditorData";
import { locationKey, locationStatus, MAX_LOCATION_LENGTH, MAX_LOCATIONS, normalizeLocationName, validLocationName } from "./bcsLocations";
import "./bcsLocationsPanel.css";

const PAGE_SIZE = 100;

interface Props {
  data: BcsEditorData;
  personnel: EditorPersonnelRow[];
  selected?: string;
  onSelect: (name: string) => void;
  onSave: (data: BcsEditorData) => boolean;
  onEdit: (row: EditorPersonnelRow) => void;
}

export function HousingLocationField({ locations = [], value, onChange }: {
  locations?: string[];
  value?: string;
  onChange: (name: string | undefined) => void;
}) {
  return <div className="bcs-data-field">
    <span>Локація</span>
    <CustomSelect portal ariaLabel="Локація військовослужбовця" value={value ?? ""}
      options={[{ value: "", label: "Без локації" }, ...locations.map((name) => ({ value: name, label: name }))]}
      disabled={!locations.length} onChange={(name) => onChange(name || undefined)} />
    {!locations.length && <small>Створіть локацію в розділі «Дані → Локації».</small>}
  </div>;
}

// Membership travels with a person's card. Never change the staffing slot or
// the separate "Де знаходиться" field when editing a location.
export function setHousing(data: BcsEditorData, keys: Iterable<string>, name?: string): BcsEditorData {
  const peopleBySlot = { ...data.peopleBySlot };
  for (const key of keys) {
    if (!peopleBySlot[key]) continue;
    const person = { ...peopleBySlot[key] };
    if (name) person.housingLocation = name;
    else delete person.housingLocation;
    peopleBySlot[key] = person;
  }
  return { ...data, peopleBySlot };
}

export function changeLocation(data: BcsEditorData, before: string, name: string): BcsEditorData {
  const names = data.housingLocations ?? [];
  if (!before) return { ...data, housingLocations: [...names, name] };
  // Include disabled units too, so re-enabling one cannot restore a deleted location.
  const keys = Object.keys(data.peopleBySlot).filter((key) => data.peopleBySlot[key].housingLocation === before);
  return {
    ...setHousing(data, keys, name),
    housingLocations: names.map((item) => item === before ? name : item).filter(Boolean),
  };
}

function groupedRows(personnel: EditorPersonnelRow[]) {
  const groups = new Map<string, EditorPersonnelRow[]>();
  const roster = [];
  for (const row of personnel) {
    if (row.person.excludeFromCounts || !row.person.fullName.trim() || row.block.battalionDisabled || row.block.kind === "unassigned") continue;
    roster.push(row);
    const name = row.person.housingLocation ?? "";
    const group = groups.get(name);
    if (group) group.push(row);
    else groups.set(name, [row]);
  }
  return { groups, roster };
}

function membersOnSite(rows: EditorPersonnelRow[]) {
  return rows.filter(({ person }) => !locationStatus(person.location)).length;
}

function MemberPicker({ rows, name, onSave, onClose }: {
  rows: EditorPersonnelRow[];
  name: string;
  onSave: (keys: Set<string>) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const [limit, setLimit] = useState(PAGE_SIZE);
  const candidates = useMemo(() => rows.filter(({ person }) => person.housingLocation !== name)
    .sort((a, b) => Number(Boolean(a.person.housingLocation)) - Number(Boolean(b.person.housingLocation))), [name, rows]);
  const choices = useMemo(() => {
    const words = locationKey(query).split(" ");
    return candidates.filter(({ block, person }) => {
      const text = locationKey([person.fullName, person.callsign, rosterBlockName(block), person.housingLocation].join(" "));
      return words.every((part) => text.includes(part));
    });
  }, [candidates, query]);
  const moving = candidates.filter(({ key, person }) => selected.has(key) && person.housingLocation).length;
  return <EditorDialog title={`Додати людей до «${name}»`} className="housing-dialog" onClose={onClose}
    submitDisabled={!selected.size} submitLabel={selected.size ? `Додати (${selected.size})` : "Додати"}
    onSubmit={(event) => { event.preventDefault(); if (selected.size) onSave(selected); }}>
    <label className="bcs-data-search"><Search size={17} aria-hidden="true" />
      <input type="search" aria-label="Пошук людей для локації" placeholder="ПІБ, позивний, підрозділ або локація"
        value={query} onChange={(event) => { setQuery(event.target.value); setLimit(PAGE_SIZE); }}
        onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />
    </label>
    <div className="housing-picker" key={query}>
      {choices.slice(0, limit).map(({ key, person, block }) => <label key={key}>
        <input type="checkbox" checked={selected.has(key)} onChange={() => {
          const next = new Set(selected);
          if (next.has(key)) next.delete(key); else next.add(key);
          setSelected(next);
        }} />
        <span>{person.fullName}<small>{rosterBlockName(block)}</small></span>
        <span className={person.housingLocation ? "bcs-data-incomplete" : "bcs-data-empty"}>{person.housingLocation || "Без локації"}</span>
      </label>)}
      {!choices.length && <p>{candidates.length ? "Нічого не знайдено" : "Немає інших людей у БЧС."}</p>}
      {choices.length > limit && <button type="button" className="bcs-data-button" onClick={() => setLimit(limit + PAGE_SIZE)}>Показати ще</button>}
    </div>
    {moving > 0 && <p className="bcs-data-incomplete" role="status">З інших локацій буде переміщено осіб — {moving}. Їхні підрозділи в БЧС залишаться без змін.</p>}
  </EditorDialog>;
}

export default function BcsLocationsPanel({ data, personnel, selected, onSelect, onSave, onEdit }: Props) {
  const { roster, groups } = useMemo(() => groupedRows(personnel), [personnel]);
  const names = data.housingLocations ?? [];
  const current = selected !== undefined && (!selected || names.includes(selected)) ? selected : names[0] ?? "";
  const members = groups.get(current) ?? [];
  const [dialog, setDialog] = useState<"new" | "rename" | "delete" | "add" | null>(null);
  const [draft, setDraft] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const name = normalizeLocationName(draft);
  const before = dialog === "new" ? "" : current;
  const error = Array.from(name).length > MAX_LOCATION_LENGTH ? `У назві може бути до ${MAX_LOCATION_LENGTH} символів.`
    : name && !validLocationName(draft) ? "Вкажіть назву одним рядком без службових символів."
    : names.some((item) => item !== before && locationKey(item) === locationKey(name)) ? "Локація з такою назвою вже є." : "";
  function select(next: string) {
    setLimit(PAGE_SIZE);
    onSelect(next);
  }
  function saveName(next: string) {
    if (onSave(changeLocation(data, before, next))) {
      select(next || names.find((item) => item !== current) || "");
      setDialog(null);
    }
  }

  return <section className="housing-panel" aria-label="Розподіл за локаціями">
    <div className="housing-toolbar">
      <button type="button" className="bcs-data-button bcs-data-button-primary" disabled={names.length >= MAX_LOCATIONS}
        onClick={() => { setDraft(""); setDialog("new"); }}><Plus size={17} />Створити локацію</button>
      <span>За локаціями <b>{roster.length - (groups.get("")?.length ?? 0)}</b> з {roster.length}</span>
      {names.length >= MAX_LOCATIONS && <span>Досягнуто ліміту в {MAX_LOCATIONS} локацій.</span>}
    </div>
    <div className="housing-layout">
      <aside aria-label="Список локацій">
        <div><span>Локація</span><span>Загалом</span><span>На місці</span></div>
        {[...names, ""].map((item) => {
          const rows = groups.get(item) ?? [];
          return <button type="button" key={item} aria-pressed={item === current} onClick={() => select(item)}>
            <span>{item || "Без локації"}</span><strong>{rows.length}</strong><strong>{item ? membersOnSite(rows) : "—"}</strong>
          </button>;
        })}
      </aside>
      <section className="housing-members">
        <header>
          <div><h3>{current || "Без локації"}</h3>
            <span>Загалом <b>{members.length}</b>{current && <> · На місці <b>{membersOnSite(members)}</b></>}</span>
          </div>
          {current && <div className="bcs-data-row-actions">
            <button className="bcs-data-button" type="button" onClick={() => setDialog("add")} disabled={roster.length <= members.length}><UserPlus size={17} />Додати людей</button>
            <button className="bcs-data-icon-button" type="button" title="Перейменувати локацію" aria-label="Перейменувати локацію"
              onClick={() => { setDraft(current); setDialog("rename"); }}><Pencil size={17} /></button>
            <button className="bcs-data-icon-button bcs-data-delete" type="button" title="Видалити локацію" aria-label="Видалити локацію"
              onClick={() => setDialog("delete")}><Trash2 size={17} /></button>
          </div>}
        </header>
        {!current && <p>{names.length ? "Відкрийте картку, щоб обрати локацію, або додайте людей зі списку потрібної локації." : "Створіть першу локацію, щоб додати до неї людей із БЧС."}</p>}
        {members.length ? <div className="bcs-data-table-scroll" key={current}>
          <table className="bcs-data-table"><thead><tr><th>Військовослужбовець</th><th>Підрозділ</th><th>Статус</th><th>Дії</th></tr></thead>
            <tbody>{members.slice(0, limit).map((row) => {
              const { key, block, person } = row;
              const status = locationStatus(person.location);
              return <tr key={key}>
                <td>{person.fullName}</td><td>{rosterBlockName(block)}</td>
                <td>{status ? <span className="bcs-data-incomplete">{status}</span> : current ? "На місці" : "—"}</td>
                <td><div className="bcs-data-row-actions">
                  <button type="button" className="bcs-data-icon-button" title="Картка військовослужбовця"
                    aria-label={`Редагувати ${person.fullName}`} onClick={() => onEdit(row)}><Pencil size={17} /></button>
                  {current && <button type="button" className="bcs-data-icon-button bcs-data-delete" title="Прибрати з локації"
                    aria-label={`Прибрати з локації ${person.fullName}`} onClick={() => onSave(setHousing(data, [key]))}><UserMinus size={17} /></button>}
                </div></td>
              </tr>;
            })}</tbody>
          </table>
          {members.length > limit && <button type="button" className="bcs-data-button" onClick={() => setLimit(limit + PAGE_SIZE)}>Показати ще</button>}
        </div> : <p className="bcs-data-empty">{current ? "До локації ще нікого не додано." : "Немає людей без локації."}</p>}
      </section>
    </div>
    {dialog === "add" && <MemberPicker rows={roster} name={current} onClose={() => setDialog(null)}
      onSave={(keys) => { if (onSave(setHousing(data, keys, current))) setDialog(null); }} />}
    {(dialog === "new" || dialog === "rename") && <EditorDialog title={before ? "Перейменувати локацію" : "Створити локацію"} className="housing-dialog editor-confirm-dialog"
      onClose={() => setDialog(null)} submitLabel={before ? "Зберегти" : "Створити"} submitDisabled={!name || !!error}
      onSubmit={(event) => { event.preventDefault(); if (name && !error) saveName(name); }}>
      <label className="bcs-data-field">Назва локації
        <input value={draft} aria-label="Назва локації" aria-invalid={!!error} onChange={(event) => setDraft(event.target.value)} />
      </label>
      {error && <p className="bcs-data-incomplete" role="alert">{error}</p>}
    </EditorDialog>}
    {dialog === "delete" && <EditorDialog title="Видалити локацію?" className="housing-dialog editor-confirm-dialog" destructive submitLabel="Видалити"
      onClose={() => setDialog(null)} onSubmit={(event) => { event.preventDefault(); saveName(""); }}>
      <p>Локацію «{current}» буде видалено. Закріплені за нею люди залишаться у своїх підрозділах без локації.</p>
    </EditorDialog>}
  </section>;
}
