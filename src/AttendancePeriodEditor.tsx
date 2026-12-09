import { Plus, Trash2 } from "lucide-react";
import CustomSelect from "./CustomSelect";
import { LOCATIONS } from "./structure";
import { attendancePeriodsIssues, type AttendancePeriod, type AttendanceStatus } from "./attendancePeriods";
import "./attendancePeriods.css";

export function AttendancePeriodEditor({ value, onChange, defaultDate, current, legacy = false }: {
  value: AttendancePeriod[]; onChange: (periods: AttendancePeriod[]) => void;
  defaultDate: string; current: AttendanceStatus; legacy?: boolean;
}) {
  const issues = attendancePeriodsIssues(value);
  const update = (id: string, patch: Partial<AttendancePeriod>) => onChange(value.map((period) => period.id === id ? { ...period, ...patch } : period));
  return <section className="attendance-period-editor" aria-label="Періоди місцезнаходження">
    <div className="attendance-period-heading"><h4>Періоди місцезнаходження</h4><button type="button" className="bcs-data-button" onClick={() => onChange([...value, { id: crypto.randomUUID(), location: current.location, startDate: defaultDate, ...(current.location === "НАВЧ" && current.trainingLocation ? { trainingLocation: current.trainingLocation } : {}) }])}><Plus size={15} />Додати період</button></div>
    <p className="bcs-data-form-note">«До дати» — включно. Порожня дата завершення означає дію до наступної зміни стану. Майбутні дні не нараховуються. Початок давніх станів не вгадується — уточніть реальні дати.</p>
    {legacy && <p className="attendance-period-warning">Попередня дата початку невідома. Вказано лише відомий день БЧС; задайте реальний початок і завершення періоду, якщо стан тривав довше.</p>}
    {!value.length && <p className="bcs-data-form-note">Періодів немає. Без дат програма не поширює поточний стан на весь місяць.</p>}
    <div className="attendance-period-list">{value.map((period, index) => <div className="attendance-period-row" key={period.id}>
      <label className="bcs-data-field"><span>Стан</span><CustomSelect portal ariaLabel={`Стан періоду ${index + 1}`} value={period.location} options={[{ value: "", label: "Оберіть стан" }, ...Array.from(new Set([...LOCATIONS, ...(period.location ? [period.location] : [])])).map((location) => ({ value: location, label: location }))]} onChange={(location) => update(period.id, { location })} /></label>
      <label className="bcs-data-field"><span>З дати</span><input type="date" aria-label={`З дати, період ${index + 1}`} value={period.startDate} onChange={(event) => update(period.id, { startDate: event.target.value })} /></label>
      <label className="bcs-data-field"><span>До дати включно</span><input type="date" aria-label={`До дати включно, період ${index + 1}`} value={period.endDate ?? ""} min={period.startDate || undefined} onChange={(event) => update(period.id, { endDate: event.target.value || undefined })} /></label>
      <button type="button" className="bcs-data-icon-button bcs-data-delete" aria-label={`Видалити період ${index + 1}`} onClick={() => onChange(value.filter((item) => item.id !== period.id))}><Trash2 size={17} /></button>
      {period.location === "НАВЧ" && <label className="bcs-data-field attendance-period-training"><span>Місце навчання</span><CustomSelect portal ariaLabel={`Місце навчання, період ${index + 1}`} value={period.trainingLocation ?? ""} options={[{ value: "", label: "Оберіть місце навчання" }, { value: "unit", label: "Навчання у В/Ч — без ДВ" }, { value: "external", label: "Навчання у ТОВ — 10" }]} onChange={(trainingLocation) => update(period.id, { trainingLocation: trainingLocation === "unit" || trainingLocation === "external" ? trainingLocation : undefined })} /></label>}
    </div>)}</div>
    {issues.length > 0 && <div className="attendance-period-warning" role="status">{issues.slice(0, 3).map((issue) => <p key={issue}>{issue}</p>)}</div>}
  </section>;
}
