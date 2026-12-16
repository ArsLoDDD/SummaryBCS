import { ChevronLeft, ChevronRight } from "lucide-react";
import { validCrewDate } from "./crewRegister";
import { shiftReportDate } from "./documentDate";
import "./reportDateControl.css";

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
