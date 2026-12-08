import { FLIGHT_WEATHER_FIELDS, formatFlightWeather, type FlightWeatherValues } from "./flightWeather";

interface Props {
  value: FlightWeatherValues;
  onChange: (value: FlightWeatherValues) => void;
  showPreview?: boolean;
}

/** Shared by the data card and the plan's per-crew weather popover. */
export function FlightWeatherFields({ value, onChange, showPreview = true }: Props) {
  const preview = formatFlightWeather(value);
  return <div className="flight-weather-fields">
    <div className="flight-weather-grid">{FLIGHT_WEATHER_FIELDS.map((field) => <label key={field.key} className="bcs-data-field">
      <span>{field.label}{field.suffix ? `, ${field.suffix}` : ""}</span>
      <input type="number" step="any" min={field.min} max={field.max} value={value[field.key]}
        onChange={(event) => onChange({ ...value, [field.key]: event.target.value })} />
    </label>)}</div>
    {showPreview && <p className="flight-weather-preview" aria-live="polite">{preview || "Введіть значення прогнозу. Текст для плану сформується автоматично."}</p>}
  </div>;
}
