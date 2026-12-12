import { useState } from "react";
import { attendanceRows, hoursError, type AttendanceHours } from "./attendanceHours";
import type { DirectoryPerson } from "./documentDirectory";
import "./DocumentHours.css";

interface Props {
  value: AttendanceHours;
  people: DirectoryPerson[];
  disabled: boolean;
  onChange: (next: AttendanceHours) => void;
}

export default function DocumentHours({ value, people, disabled, onChange }: Props) {
  const [expanded, setExpanded] = useState(true);
  const error = hoursError(value, people.length);
  const rows = error ? [] : attendanceRows(value, people.length);
  const overnight = rows.at(-1)?.endDate !== rows[0]?.startDate;
  const controls = [
    ["date", "Дата", "date"], ["start", "Початок", "time"], ["end", "Кінець", "time"],
    ["repeats", "Змін на особу", "number"],
  ] as const;
  return <section className="dt-hours" aria-label="Облік часу">
    <header><strong>Чергування</strong>{rows.length > 0 && <button type="button" disabled={disabled} aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? "Згорнути" : "Переглянути"} · {rows.length}</button>}</header>
    <div className="dt-hours-inputs">{controls.map(([key, label, type]) =>
      <label key={key}><span>{label}</span><input type={type} aria-label={label + " · чергування"} value={value[key] || ""}
        disabled={disabled} min={type === "number" ? 1 : type === "date" ? "2000-01-01" : undefined}
        max={type === "number" ? Math.floor(1440 / Math.max(people.length, 1)) : type === "date" ? "2200-12-31" : undefined}
        onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
        onChange={(event) => {
          const raw = event.currentTarget.value;
          if (!disabled) onChange({ ...value, [key]: key === "repeats" ? Number(raw) : raw });
        }} /></label>)}</div>
    {error ? <div role="alert">{error}</div> : !people.length ? <small>Виберіть людей для розрахунку годин.</small>
      : expanded && <div className="dt-hours-scroll"><table aria-label="Години в порядку чергування"><tbody>
        {rows.map((row, i) => <tr key={i}>
          <td>{i + 1}</td><td>{row.start} – {row.end}{overnight && <small>{row.startDate}{row.endDate !== row.startDate && " – " + row.endDate}</small>}</td>
          <td>{people[row.index].name || "Без ПІБ"}</td>
        </tr>)}
      </tbody></table></div>}
  </section>;
}
