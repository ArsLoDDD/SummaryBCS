import { useMemo, useState } from "react";
import { validCrewDate } from "./crewRegister";
import { changeSampleDate, dateFields, fieldValue } from "./sampleCalendar";
import "./DocumentSampleDates.css";

export { changeSampleDate, defaultSampleDates, sampleDates } from "./sampleCalendar";

export default function DocumentSampleDates({ pattern, disabled, onChange }: {
  pattern: string; disabled: boolean; onChange: (pattern: string) => void;
}) {
  const [together, setTogether] = useState(false);
  const fields = useMemo(() => dateFields(pattern), [pattern]);
  if (!fields.length) return null;
  const counts = new Map<string, number>();
  for (const { stamp } of fields) counts.set(stamp, (counts.get(stamp) ?? 0) + 1);
  const repeated = fields.length > counts.size;
  const seen = new Set<string>();
  return <div className="dt-stamps dt-date-fields" role="group" aria-label="Дати й час у тексті">
    <div className="dt-date-tools">
      <strong>Дати й час у тексті</strong>
      {(repeated || together) && <label>
        <input type="checkbox" checked={together} disabled={disabled} onChange={(event) => setTogether(event.target.checked)} />
        Однакові разом
      </label>}
    </div>
    <div className="dt-stamp-grid">{fields.map(({ stamp, start, isDate, label }) => {
      if (together && seen.has(stamp)) return null;
      seen.add(stamp);
      const count = counts.get(stamp) ?? 1;
      const value = fieldValue(stamp);
      const invalid = isDate && !validCrewDate(value);
      return <label key={start} className="dt-date-cell">
        <span>{label}{together && count > 1 && " · " + count + "×"}</span>
        <input type={isDate ? "date" : "time"} disabled={disabled} aria-label={label + " у тексті"}
          min={isDate ? "2000-01-01" : undefined} max={isDate ? "2200-12-31" : undefined}
          value={invalid ? "" : value} aria-invalid={invalid}
          onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
          onChange={(event) => {
            const next = changeSampleDate(pattern, stamp, event.target.value, together ? undefined : start);
            if (!disabled && next !== pattern) onChange(next);
          }} />
        {invalid && <small role="alert">Перевірте {stamp}</small>}
      </label>;
    })}</div>
  </div>;
}
