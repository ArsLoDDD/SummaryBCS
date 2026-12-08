import { Plus, Trash2 } from "lucide-react";

interface Props {
  label: string;
  value: string[];
  onChange: (value: string[]) => void;
}

/** A visible empty first row lets users start typing without an extra add action. */
export function FlightPointList({ label, value, onChange }: Props) {
  const displayed = value.length ? value : [""];
  return <section className="flight-point-list" aria-label={label}>
    <div className="flight-point-list-heading"><h5>{label}</h5>
      <button type="button" className="bcs-data-icon-button" aria-label={`Додати пункт: ${label}`} title="Додати пункт"
        onClick={() => onChange([...displayed, ""])}><Plus size={16} /></button>
    </div>
    {displayed.map((point, index) => <div key={index} className="flight-point-row bcs-data-field">
      <span aria-hidden="true">{index + 1}</span>
      <input aria-label={`${label}: пункт ${index + 1}`} placeholder="Населений пункт" value={point}
        onChange={(event) => onChange(displayed.map((item, itemIndex) => itemIndex === index ? event.target.value : item))} />
      <button type="button" className="bcs-data-icon-button bcs-data-delete" aria-label={`Видалити пункт ${index + 1}: ${label}`} title="Видалити пункт"
        disabled={displayed.length === 1 && !point} onClick={() => onChange(displayed.filter((_, itemIndex) => itemIndex !== index))}><Trash2 size={15} /></button>
    </div>)}
  </section>;
}
