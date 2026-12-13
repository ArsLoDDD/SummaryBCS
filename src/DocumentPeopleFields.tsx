import { useId, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Pencil, Plus, X } from "lucide-react";
import type { DirectoryPerson } from "./documentDirectory";
import { ATTACHED_FROM_MAX_LENGTH } from "./structure";
import "./DocumentPeopleFields.css";

interface Props {
  people: DirectoryPerson[];
  fullDirectory?: DirectoryPerson[];
  selected: DirectoryPerson[];
  disabled: boolean;
  onChange: (rows: DirectoryPerson[]) => void;
  minimum: number;
  indexed: boolean;
  showJob: boolean;
  showRank: boolean;
}

const labels = { name: "ПІБ", rank: "Звання", job: "Посада" };
type Field = keyof typeof labels;
type Panel = "search" | "edit" | "closed";

function difference(row: DirectoryPerson, current?: DirectoryPerson) {
  if (!current) return row.id.startsWith("manual-") ? "" : "Цього запису вже немає в «Даних».";
  return row.name === current.name && row.rank === current.rank && row.job === current.job && row.attachedFrom === current.attachedFrom
    ? "" : "Реквізити відрізняються від запису в «Даних».";
}

export default function DocumentPeopleFields({ people, fullDirectory = people, selected, disabled, onChange, minimum, indexed, showJob, showRank }: Props) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [panel, setPanel] = useState<Panel>(selected.length < minimum ? "search" : "closed");
  const focusNew = useRef("");
  const directory = useMemo(() => new Map(fullDirectory.map((row) => [row.id, row])), [fullDirectory]);
  const chosen = new Set(selected.map((row) => row.id));
  const fields: Field[] = ["name"];
  if (showRank) fields.push("rank");
  if (showJob) fields.push("job");
  const incomplete = (row: DirectoryPerson) => fields.some((key) => !row[key].trim()) || (row.attachedFrom !== undefined && !row.attachedFrom.trim());
  const missing = selected.some(incomplete);
  const fixedCount = indexed && minimum > 0;
  const limit = fixedCount ? Math.min(100, minimum) : 100;
  const full = selected.length >= limit;
  const matches = useMemo(() => {
    if (panel !== "search") return [];
    const words = query.toLocaleLowerCase("uk").split(/\s+/u).filter(Boolean);
    return people.filter(({ name, rank, job, attachedFrom }) => {
      const text = [name, rank, job, attachedFrom].join(" ").toLocaleLowerCase("uk");
      return words.every((word) => text.includes(word));
    });
  }, [people, panel, query]);

  function open(next: Panel) {
    setQuery("");
    setPanel(next);
  }

  function remove(rowId: string) {
    if (disabled) return;
    onChange(selected.filter((row) => row.id !== rowId));
    if ((fixedCount || selected.length === 1) && panel !== "search") open("search");
  }

  function add(person?: DirectoryPerson) {
    if (disabled || full || (person && chosen.has(person.id))) return;
    const row = person ? { ...person } : { id: "manual-" + crypto.randomUUID(), name: "", job: "", rank: "" };
    const next = [...selected, row];
    onChange(next);
    if (!person) {
      focusNew.current = row.id;
      open("edit");
    } else if (fixedCount && next.length === minimum) {
      open(next.some(incomplete) ? "edit" : "closed");
    }
  }

  function update(index: number, patch: Partial<Pick<DirectoryPerson, Field | "attachedFrom">>) {
    if (!disabled) onChange(selected.map((row, i) => i === index ? { ...row, ...patch } : row));
  }

  function move(index: number, shift: -1 | 1) {
    const to = index + shift;
    if (disabled || !selected[to]) return;
    const next = [...selected];
    [next[index], next[to]] = [next[to], next[index]];
    onChange(next);
  }

  return <div className="dt-people dt-people-fields" onBlur={(event) => {
    if (panel === "search" && selected.length && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) open("closed");
  }}>
    <div className="dt-people-tools">
      <span role="status" className={selected.length < minimum ? "dt-people-warning" : undefined}>
        Обрано {selected.length}{minimum > 0 && (fixedCount ? " з " : " · мінімум ") + minimum}
      </span>
      <button type="button" aria-expanded={panel === "search"} aria-controls={id + "-search"} disabled={disabled}
        onClick={() => open(panel === "search" ? "closed" : "search")}>
        Вибрати осіб<ChevronDown size={13} aria-hidden="true" />
      </button>
      <button type="button" disabled={disabled || full} onClick={() => add()}><Plus size={13} aria-hidden="true" />Вписати вручну</button>
      {selected.length > 0 && <button type="button" disabled={disabled} aria-expanded={panel === "edit"} aria-controls={id + "-edit"}
        className={missing ? "dt-needs-input" : undefined} onClick={() => open(panel === "edit" ? "closed" : "edit")}>
        <Pencil size={13} aria-hidden="true" />{panel === "edit" ? "Згорнути" : missing ? "Доповнити реквізити" : "Реквізити"}
      </button>}
    </div>
    {full && (!fixedCount || panel === "search") && <small role="status">
      {fixedCount ? "Усі поля зайнято. Щоб замінити особу, приберіть її зі списку." : "Додано максимальну кількість осіб · " + limit + "."}
    </small>}
    <div className="dt-chips" hidden={panel === "edit"}>{selected.map((row, index) => {
      const note = difference(row, directory.get(row.id));
      const label = row.name.trim() || "Без ПІБ";
      const unit = row.attachedFrom?.trim();
      return <button type="button" key={row.id} disabled={disabled} onClick={() => remove(row.id)}
        title={note || [row.rank, row.job].filter(Boolean).join(" · ")} aria-label={"Прибрати з тексту " + label}>
        <span>{indexed && (index + 1) + ". "}{label}{unit && " (" + unit + ")"}</span><X size={13} aria-hidden="true" />
      </button>;
    })}</div>
    {panel !== "edit" && selected.some((row) => difference(row, directory.get(row.id))) &&
      <small className="dt-people-warning">Є розбіжності з «Даними». Перевірте реквізити перед збереженням.</small>}
    <div id={id + "-search"} hidden={panel !== "search"}>
      <input type="search" value={query} placeholder="ПІБ, звання або посада" aria-label="Знайти особу для тексту" disabled={disabled}
        onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (!event.repeat && !event.nativeEvent.isComposing && matches.length === 1 && !chosen.has(matches[0].id) && !full) {
            add(matches[0]); setQuery("");
          }
        }} />
      <div className="dt-person-list">
        {matches.slice(0, 80).map((person) => {
          const checked = chosen.has(person.id);
          return <label key={person.id}><input type="checkbox" checked={checked} disabled={disabled || (!checked && full)}
            onChange={() => checked ? remove(person.id) : add(person)} />
            <span>{person.name}<small>{[person.rank, person.job, person.attachedFrom].filter(Boolean).join(" · ")}</small></span>
          </label>;
        })}
        {!matches.length && <small>{people.length ? "Збігів немає" : "У «Даних» немає заповнених ПІБ."}</small>}
        {matches.length > 80 && <small>Показано перші 80. Уточніть пошук.</small>}
      </div>
    </div>
    <div id={id + "-edit"} hidden={panel !== "edit"} className="dt-people-edit">
      {panel === "edit" && selected.map((row, index) => {
        const number = index + 1;
        const current = directory.get(row.id);
        const note = difference(row, current);
        return <div key={row.id} role="group" className="dt-person-card" aria-label={"Особа " + number}>
          <div className="dt-person-actions">
            <strong>Особа {number}</strong>
            {selected.length > 1 && <>
              <button type="button" aria-label={"Перемістити особу " + number + " вгору"} disabled={disabled || index === 0}
                onClick={() => move(index, -1)}><ArrowUp size={14} /></button>
              <button type="button" aria-label={"Перемістити особу " + number + " вниз"} disabled={disabled || index === selected.length - 1}
                onClick={() => move(index, 1)}><ArrowDown size={14} /></button>
            </>}
            <button type="button" aria-label={"Прибрати особу " + number} disabled={disabled} onClick={() => remove(row.id)}><X size={14} /></button>
          </div>
          <div className="dt-person-inputs">{fields.map((field) =>
            <label key={field}>{labels[field]}
              <input type="text" value={row[field]} maxLength={500} aria-label={labels[field] + " особи " + number}
                disabled={disabled} aria-invalid={!row[field].trim()} ref={(input) => {
                  if (input && field === "name" && focusNew.current === row.id) {
                    focusNew.current = "";
                    input.focus();
                  }
                }} onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
                onChange={(event) => update(index, { [field]: event.target.value })} />
            </label>)}
          </div>
          <div className="dt-person-unit">
            <label><input type="checkbox" aria-label={"Прикомандирування особи " + number}
              disabled={disabled} checked={row.attachedFrom !== undefined}
              onChange={(event) => update(index, { attachedFrom: event.target.checked ? current?.attachedFrom ?? "" : undefined })} />
              З іншого підрозділу</label>
            {row.attachedFrom !== undefined && <input type="text" maxLength={ATTACHED_FROM_MAX_LENGTH}
              value={row.attachedFrom} placeholder="Рота або батальйон" disabled={disabled}
              aria-invalid={!row.attachedFrom.trim()} aria-label={"Рідний підрозділ особи " + number}
              onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
              onChange={(event) => update(index, { attachedFrom: event.target.value })} />}
          </div>
          {note && <div className="dt-person-difference"><small>{note}</small>
            {current && <button type="button" disabled={disabled} aria-label={"Взяти з Даних реквізити особи " + number}
              onClick={() => update(index, { ...current, attachedFrom: current.attachedFrom })}>Взяти з «Даних»</button>}
          </div>}
        </div>;
      })}
    </div>
  </div>;
}
