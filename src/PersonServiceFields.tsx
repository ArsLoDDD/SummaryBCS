import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import CustomSelect from "./CustomSelect";
import { displayCrewDate } from "./crewRegister";
import { serviceFields, type ServiceEvent } from "./serviceHistory";
import { LOCATIONS, type PersonInput } from "./structure";
import "./personServiceFields.css";

interface Props {
  person: PersonInput;
  onChange: (person: PersonInput) => void;
  reportDate: string;
}

interface Editing {
  id: string;
  original?: ServiceEvent;
  legacy?: boolean;
  deleting?: boolean;
}

const pageSize = 6;
const sources = { manual: "Вручну", import: "Імпорт", bcs: "БЧС" };

function validationIssue(person: PersonInput) {
  try {
    serviceFields(person);
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "Перевірте дані про службу.";
  }
}

function eventDate(event: ServiceEvent) {
  const start = [displayCrewDate(event.date), event.time].filter(Boolean).join(" ");
  return event.through && event.through !== event.date ? start + " – " + displayCrewDate(event.through) : start;
}

function HistoryList({ person, day, limit, showMore, edit }: {
  person: PersonInput;
  day: string;
  limit: number;
  showMore: () => void;
  edit: (event: ServiceEvent) => void;
}) {
  // Admission follows the editable date in the card. Never persist it as a second record.
  const rows: { date: string; event?: ServiceEvent }[] = (person.serviceHistory ?? []).map((event) => ({ date: event.date, event }));
  if (person.staffSince) rows.push({ date: person.staffSince });
  if (!rows.length) return <p>Записів ще немає.</p>;
  const visible = day ? rows.filter(({ date, event }) => date <= day && day <= (event?.through ?? date)) : rows;
  if (!visible.length) return <p>За вибраний день записів немає.</p>;
  visible.sort((a, b) => b.date.localeCompare(a.date) || (b.event?.time ?? "").localeCompare(a.event?.time ?? ""));

  return <>
    <ol className="person-service-list">
      {visible.slice(0, limit).map(({ date, event }) => {
        const when = event ? eventDate(event) : displayCrewDate(date);
        return <li key={event ? "event-" + event.id : "admission"}>
          <span className="person-service-when">{when}<small>{event ? sources[event.source] : "Картка"}</small></span>
          {event ? <>
            <div className="person-service-summary">
              {event.location && <strong>{event.location}</strong>}
              {event.territory && <span>{event.territory}</span>}
              {event.note && <span>{event.note}</span>}
            </div>
            <button type="button" className="bcs-data-icon-button" aria-label={"Редагувати подію за " + when}
              onClick={() => edit(event)}><Pencil size={15} aria-hidden="true" /></button>
          </> : <strong>Зараховано до штату</strong>}
        </li>;
      })}
    </ol>
    {visible.length > limit && <button type="button" className="bcs-data-button" onClick={showMore}>
      Показати ще {Math.min(pageSize, visible.length - limit)} (залишилося {visible.length - limit})
    </button>}
  </>;
}

export function PersonServiceFields({ person, onChange, reportDate }: Props) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const [limit, setLimit] = useState(pageSize);
  const [day, setDay] = useState("");
  const history = person.serviceHistory ?? [];
  const current = editing && history.find((event) => event.id === editing.id);
  const issue = validationIssue(person);
  const newBlank = current && !editing.original && !current.location && !current.territory && !current.note;

  function add() {
    const event: ServiceEvent = { id: crypto.randomUUID(), date: reportDate, source: "manual" };
    onChange({ ...person, serviceHistory: [...history, event] });
    setEditing({ id: event.id, legacy: person.serviceHistory === undefined });
  }

  function replace(next?: ServiceEvent) {
    const serviceHistory = next
      ? history.map((event) => event.id === editing?.id ? next : event)
      : history.filter((event) => event.id !== editing?.id);
    // Deleting the final record leaves explicit empty history. Cancelling a first
    // addition to a legacy card must instead restore its absent history.
    onChange({ ...person, serviceHistory: editing?.legacy && !serviceHistory.length ? undefined : serviceHistory });
  }

  function update(patch: Partial<ServiceEvent>) {
    if (current) replace({ ...current, ...patch, source: "manual" });
  }

  return <section className="bcs-data-wide person-service" aria-label="Облік служби">
    <div className="bcs-data-form-grid">
      <label className="bcs-data-field">
        <span>У штаті з</span>
        <input type="date" value={person.staffSince ?? ""}
          onChange={(e) => onChange({ ...person, staffSince: e.target.value || undefined })} />
      </label>
      <label className="bcs-data-field">
        <span>Територіальне місце перебування</span>
        <input maxLength={250} value={person.territory ?? ""} placeholder="Населений пункт або район"
          onChange={(e) => onChange({ ...person, territory: e.target.value || undefined })} />
      </label>
    </div>
    <p>Зміни стану та місця в картці буде записано за {displayCrewDate(reportDate)}. Для інших дат додайте подію.</p>
    <div className="person-service-heading">
      <h4>Історія служби</h4>
      {!current && (day || history.length + Number(!!person.staffSince) > pageSize) && <div className="person-service-actions">
        <label className="bcs-data-field"><span>За день</span>
          <input type="date" value={day} onChange={(e) => { setDay(e.target.value); setLimit(pageSize); }} />
        </label>
        {day && <button type="button" className="bcs-data-button" onClick={() => setDay("")}>Усі дати</button>}
      </div>}
      {current ? <span>{editing.original ? "Редагування події" : "Нова подія"}</span> :
        <button type="button" className="bcs-data-button" onClick={add}><Plus size={16} aria-hidden="true" />Додати подію</button>}
    </div>
    {current ? <div className="person-service-editor">
      <div className="person-service-dates">
        <label className="bcs-data-field"><span>Дата події</span>
          <input type="date" autoFocus required value={current.date} onChange={(e) => update({ date: e.target.value })} />
        </label>
        <label className="bcs-data-field"><span>Час (необов’язково)</span>
          <input type="time" value={current.time ?? ""} onChange={(e) => update({ time: e.target.value || undefined })} />
        </label>
        <label className="bcs-data-field"><span>До дати включно</span>
          <input type="date" value={current.through ?? ""} min={current.date || undefined} disabled={!current.location}
            onChange={(e) => update({ through: e.target.value || undefined })} />
        </label>
      </div>
      <div className="bcs-data-form-grid">
        <div className="bcs-data-field"><span>Стан у БЧС</span>
          <CustomSelect portal ariaLabel="Стан у БЧС для події" value={current.location ?? ""}
            options={[{ value: "", label: "Лише запис" }, ...LOCATIONS.map((value) => ({ value, label: value }))]}
            onChange={(location) => update(location ? { location } : { location: undefined, through: undefined })} />
        </div>
        <label className="bcs-data-field"><span>Місце події</span>
          <input maxLength={250} value={current.territory ?? ""} onChange={(e) => update({ territory: e.target.value || undefined })} />
        </label>
      </div>
      <p>Стан підтверджує лише вибраний день. Для періоду оберіть стан і вкажіть кінцеву дату. За день можна вказати один стан і кілька окремих записів.</p>
      <label className="bcs-data-field"><span>Опис події</span>
        <textarea rows={2} maxLength={1000} placeholder="Наприклад, прибув до підрозділу або вибув у відрядження"
          value={current.note ?? ""} onChange={(e) => update({ note: e.target.value || undefined })} />
      </label>
      <p>Сам текст події та назва місця не визначають виплату.</p>
      {newBlank && <p>Оберіть стан, укажіть місце або опишіть подію.</p>}
      <div className="person-service-actions">
        {editing.deleting ? <>
          <strong>Видалити цю подію?</strong>
          <button type="button" className="bcs-data-button" onClick={() => setEditing({ ...editing, deleting: false })}>Залишити</button>
          <button type="button" className="bcs-data-button bcs-data-button-danger" onClick={() => { replace(); setEditing(null); }}>Видалити</button>
        </> : <>
          {editing.original && <button type="button" className="bcs-data-button bcs-data-delete"
            onClick={() => setEditing({ ...editing, deleting: true })}><Trash2 size={15} aria-hidden="true" />Видалити подію</button>}
          <button type="button" className="bcs-data-button" onClick={() => { replace(editing.original); setEditing(null); }}>Скасувати зміни події</button>
          <button type="button" className="bcs-data-button" disabled={!!issue} onClick={() => {
            if (day && (day < current.date || day > (current.through ?? current.date))) setDay(current.date);
            setEditing(null);
          }}>Готово</button>
        </>}
      </div>
    </div> : <HistoryList person={person} day={day} limit={limit} showMore={() => setLimit(limit + pageSize)}
      edit={(event) => setEditing({ id: event.id, original: event })} />}
    {issue && !newBlank && <p role="alert">{issue}</p>}
  </section>;
}
