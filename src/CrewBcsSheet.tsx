import { useState } from "react";
import { ArrowRightLeft } from "lucide-react";
import { readinessByPosition, type CrewBcsModel, type CrewEntry, type CrewSection } from "./crewBcs";
import { NOTE_LIMIT, validRotationTime, type CrewDayChange } from "./crewBcsDays";
import { useEditorScroll, type EditorScrollMemory } from "./useEditorScroll";
import { validCrewDate } from "./crewRegister";
import { EditorDialog } from "./EditorDialog";
import ReportDateControl from "./ReportDateControl";
import CrewPersonnelCell from "./CrewPersonnelCell";
import CustomSelect from "./CustomSelect";
import "./crewBcs.css";

interface Props {
  model: CrewBcsModel;
  reportDate: string;
  setReportDate: (date: string) => void;
  setUnit: (unit: string) => void;
  setWithPersonnel: (withPersonnel: boolean) => void;
  battalion: boolean;
  disabled: boolean;
  memory: EditorScrollMemory;
  onChange: (edit: CrewDayChange) => void;
}

function RotationDialog({ crew, working, onClose, onChange }: {
  crew: CrewEntry; working: CrewEntry[]; onClose: () => void; onChange: Props["onChange"];
}) {
  const [partner, setPartner] = useState(crew.rotation?.partner ?? "");
  const [time, setTime] = useState(crew.rotation?.time ?? "");
  const samePosition = (e: CrewEntry) => Number(!!e.positionId && e.positionId === crew.positionId);
  const options = working.filter((e) => e.id !== crew.id).sort((a, b) => samePosition(b) - samePosition(a))
    .map((e) => {
      const busy = !!e.rotation && e.rotation.partner !== crew.id;
      return { value: e.id, label: [e.name, e.unit, e.positionName, busy ? "У ротації" : ""].filter(Boolean).join(" · "), disabled: busy };
    });
  const valid = validRotationTime(time) && options.some((e) => e.value === partner && !e.disabled);
  return <EditorDialog title={"Ротація · " + crew.name} className="crew-bcs-dialog" onClose={onClose}
    submitDisabled={!valid} submitLabel="Зберегти ротацію"
    onSubmit={(event) => {
      event.preventDefault();
      if (valid) { onChange({ id: crew.id, partner, time }); onClose(); }
    }}
    secondaryActions={crew.rotation && <button type="button" className="bcs-data-button bcs-data-button-danger"
      onClick={() => { onChange({ id: crew.id, partner: "", time: "" }); onClose(); }}>Прибрати ротацію</button>}>
    <div className="bcs-data-field"><span>Другий екіпаж</span>
      <CustomSelect portal value={partner} ariaLabel="Другий екіпаж" onChange={setPartner} options={options} />
    </div>
    <label className="bcs-data-field"><span>Час ротації</span>
      <input type="time" value={time} aria-label="Час ротації" onChange={(event) => setTime(event.target.value)} required />
    </label>
    <p>{options.some((option) => !option.disabled)
      ? "Ротація відобразиться в обох екіпажів на обрану дату БЧС. План польотів залишиться без змін."
      : "Для ротації потрібен ще один працюючий екіпаж без ротації на цей день."}</p>
  </EditorDialog>;
}

function Readiness({ value }: { value?: string }) {
  if (!value) return <small className="crew-bcs-missing" title="Оберіть БГ або Не БГ у БЧС ОС або в Даних">БГ не вказано</small>;
  return <span className={value.startsWith("Не") ? "crew-bcs-readiness negative" : "crew-bcs-readiness"}>{value}</span>;
}

// A screen row always describes one crew. The separate XLSX layout keeps
// shared cells merged and may leave values blank below their anchors.
function SectionTable({ section, items, disabled, onChange, onRotation }: {
  section: CrewSection; items: CrewEntry[]; disabled: boolean;
  onChange: Props["onChange"]; onRotation: (id: string) => void;
}) {
  const { title, compact, totals, personnel } = section;
  const positions = readinessByPosition(items);
  return <section className={"crew-bcs-group" + (personnel ? " with-personnel" : "")}>
    <div className="crew-bcs-heading">
      <h3>{title}</h3>
      <div className="crew-bcs-totals">
        {totals.map((total) => <span key={total.crewLabel}>{total.crewLabel} <b>{total.crewCount}</b></span>)}
        {!compact && totals.map((total) => <span key={total.label}>{total.label} <b>{total.count}</b></span>)}
      </div>
    </div>
    <table className={compact ? "crew-bcs-table compact" : "crew-bcs-table"} aria-label={title}>
      <thead><tr>
        <th scope="col">Екіпаж і підрозділ</th>
        {personnel && <th scope="col">Особовий склад</th>}
        <th scope="col">{compact ? "Статус" : "Позиція"}</th>
        {!compact && <th scope="col">Чергування</th>}
        <th scope="col">Засіб</th>
        {!compact && <th scope="col">Район і напрямок роботи</th>}
        <th scope="col">Примітки</th>
      </tr></thead>
      <tbody>
        {items.map((entry, index) => <tr key={entry.id}>
          <th scope="row">
            <strong>{entry.name || "Без назви"}</strong>
            <small>{entry.unitLabel || "Підрозділ не вказано"}</small>
            <Readiness value={entry.readiness} />
          </th>
          {personnel && <CrewPersonnelCell members={personnel[index]} />}
          {compact ? <td>{entry.status}</td> : <>
            <td>
              <strong>{entry.positionName || "—"}</strong>
              <small>{entry.coordinates || "Координати не вказано"}</small>
              {entry.positionId && <Readiness value={positions.get(entry.positionId)} />}
            </td>
            <td>
              <button type="button" className="crew-bcs-duty" disabled={disabled}
                aria-label={"Ротація · " + entry.name} title="Вказати або змінити ротацію"
                onClick={() => onRotation(entry.id)}>
                {entry.duty}<ArrowRightLeft size={14} aria-hidden="true" />
              </button>
            </td>
          </>}
          <td className="crew-bcs-models">{entry.aircraft || "—"}</td>
          {!compact && <td>
            <strong>{entry.area || "Район не вказано"}</strong>
            <div>{entry.direction || "—"}</div>
            {entry.bro && <small title="БРО піхотного батальйону">{entry.bro}</small>}
          </td>}
          <td className="crew-bcs-note">
            <textarea value={entry.note} rows={2} maxLength={NOTE_LIMIT} disabled={disabled} placeholder="Додати примітку…"
              aria-label={"Примітки · " + entry.name} onChange={(event) => onChange({ id: entry.id, note: event.target.value })} />
          </td>
        </tr>)}
      </tbody>
    </table>
  </section>;
}

export default function CrewBcsSheet({ model, reportDate, setReportDate, setUnit, setWithPersonnel, battalion, disabled, memory, onChange }: Props) {
  const scroll = useEditorScroll(memory, "crew-bcs-" + model.filter);
  const [dialog, setDialog] = useState<{ id: string; date: string }>();
  const cannotEdit = disabled || !validCrewDate(reportDate);
  const selected = dialog?.date === reportDate ? model.working.find((e) => e.id === dialog.id) : undefined;
  return <>
    <div className="crew-bcs-toolbar">
      <div className="crew-bcs-unit">
        {battalion ? <label>Підрозділ
          <select value={model.filter} aria-label="Підрозділ для БЧС екіпажів" disabled={disabled}
            onChange={(e) => setUnit(e.target.value)}>
            <option value="">Усі включені підрозділи</option>
            {model.filter && !model.units.includes(model.filter) && <option disabled value={model.filter}>{model.filter} · немає екіпажів</option>}
            {model.units.map((unit) => <option value={unit} key={unit}>{unit}</option>)}
          </select>
        </label> : <strong>{model.unitName || "Підрозділ не вказано"}</strong>}
      </div>
      <ReportDateControl label="Дата БЧС" value={reportDate} onChange={setReportDate} disabled={disabled}
        previousLabel="Попередня дата БЧС" nextLabel="Наступна дата БЧС" />
      <label className="report-option" title="Додати скорочені звання та ПІБ у таблицю й Excel">
        <input type="checkbox" checked={model.withPersonnel} disabled={disabled}
          onChange={(event) => setWithPersonnel(event.target.checked)} />З ОС
      </label>
      <div className="crew-bcs-counts">
        <span>Екіпажів <b>{model.entries.length}</b></span>
        <span>Працюють <b>{model.active}</b></span>
        <span>У плані з них <b>{model.planned}</b></span>
        <span>Позицій <b>{model.positions}</b></span>
      </div>
    </div>
    {model.sections.length > 0 && <p className="crew-bcs-help">
      Для ротації натисніть на чергування. Примітки й ротації зберігаються за датою. Excel формується за шаблоном.
      {model.missingFooterNames && <span> Для підсумку заповніть короткі назви батальйону й полку в «Дані → Параметри».</span>}
      {model.missingReadiness > 0 && <span> Не вказано БГ у «БЧС ОС» для екіпажів — {model.missingReadiness}.</span>}
      {model.missing > 0 && <span> Неповні дані у рядках основної таблиці — {model.missing}.</span>}
    </p>}
    <div className="crew-bcs-scroll" key={model.filter} {...scroll.bindings} role="region" aria-label="Таблиця БЧС екіпажів" tabIndex={0}>
      {model.sections.length ? model.sections.map((section, index) =>
        <SectionTable key={section.title} section={section} items={model.groups[index]} disabled={cannotEdit} onChange={onChange}
          onRotation={(id) => setDialog({ id, date: reportDate })} />)
        : <div className="crew-bcs-empty">
          <b>Екіпажів ще немає</b>
          <span>{model.filter ? "Оберіть інший підрозділ або перевірте його включення у БЧС ОС." :
            "Додайте екіпаж у «Даних» або в «БЧС ОС». Таблиця заповниться автоматично."}</span>
        </div>}
      {model.sections.length > 0 && <strong className="crew-bcs-footer">{model.footerLabel}</strong>}
    </div>
    {selected && !cannotEdit && <RotationDialog crew={selected} working={model.working} onClose={() => setDialog(undefined)} onChange={onChange} />}
  </>;
}
