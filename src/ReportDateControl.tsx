import { ChevronLeft, ChevronRight } from "lucide-react";
import { validCrewDate } from "./crewRegister";
import "./reportDateControl.css";

export function shiftReportDate(date: string, direction: -1 | 1): string {
  if (!validCrewDate(date)) throw new Error("Вкажіть коректну дату від 2000 до 2200 року.");
  const shifted = new Date(`${date}T12:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + direction);
  const next = shifted.toISOString().slice(0, 10);
  if (!validCrewDate(next)) throw new Error("Оберіть дату від 2000 до 2200 року.");
  return next;
}

/** Shared calendar navigation: changing a date is not an attendance edit. */
export default function ReportDateControl({ value, onChange, disabled = false, label, previousLabel, nextLabel }: {
  value: string; onChange: (date: string) => void; disabled?: boolean;
  label: string; previousLabel: string; nextLabel: string;
}) {
  const valid = validCrewDate(value);
  return <div className="report-date-control" role="group" aria-label={`Перемикання: ${label}`}>
    <button type="button" aria-label={previousLabel} disabled={disabled || !valid || value === "2000-01-01"} onClick={() => onChange(shiftReportDate(value, -1))}><ChevronLeft size={18} /></button>
    <label><span>{label}</span><input aria-label={label} type="date" min="2000-01-01" max="2200-12-31" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} /></label>
    <button type="button" aria-label={nextLabel} disabled={disabled || !valid || value === "2200-12-31"} onClick={() => onChange(shiftReportDate(value, 1))}><ChevronRight size={18} /></button>
  </div>;
}
