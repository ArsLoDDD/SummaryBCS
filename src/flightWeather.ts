export interface FlightWeatherValues {
  temperature: string;
  windFrom: string;
  windTo: string;
  gustFrom: string;
  gustTo: string;
  cloudCover: string;
  cloudBase: string;
  precipitation: string;
}

export const FLIGHT_WEATHER_FIELDS: ReadonlyArray<{
  key: keyof FlightWeatherValues;
  label: string;
  suffix: string;
  min?: number;
  max?: number;
}> = [
  { key: "temperature", label: "Температура", suffix: "°C" },
  { key: "windFrom", label: "Вітер від", suffix: "м/с", min: 0 },
  { key: "windTo", label: "Вітер до", suffix: "м/с", min: 0 },
  { key: "gustFrom", label: "Пориви від", suffix: "м/с", min: 0 },
  { key: "gustTo", label: "Пориви до", suffix: "м/с", min: 0 },
  { key: "cloudCover", label: "Хмарність", suffix: "%", min: 0, max: 100 },
  { key: "cloudBase", label: "Висота хмар", suffix: "м", min: 0 },
  { key: "precipitation", label: "Вірогідність опадів", suffix: "%", min: 0, max: 100 },
];

export function emptyFlightWeather(): FlightWeatherValues {
  return { temperature: "", windFrom: "", windTo: "", gustFrom: "", gustTo: "", cloudCover: "", cloudBase: "", precipitation: "" };
}

/** Values are text while editing so zero and a temporarily empty input are distinct. */
export function formatFlightWeather(values: FlightWeatherValues): string {
  if (!FLIGHT_WEATHER_FIELDS.some(({ key }) => values[key].trim())) return "";
  const text = (key: keyof FlightWeatherValues) => values[key].trim() || "—";
  return `Згідно прогнозу UAV Forecast ${text("temperature")} С, вітер від ${text("windFrom")} до ${text("windTo")} м/с, пориви від ${text("gustFrom")} до ${text("gustTo")} м/с. Хмарність ${text("cloudCover")} % ${text("cloudBase")} м. Вірогідність опадів ${text("precipitation")} %`;
}

/** Migrate only the known template; unrecognised historical text must stay intact. */
export function parseFlightWeather(text: string): FlightWeatherValues | null {
  const number = "([-+]?\\d+(?:[.,]\\d+)?)";
  const pattern = new RegExp(
    "^Згідно\\s+(?:з\\s+)?прогнозу\\s+UAV\\s+Forecast\\s+" + number
    + "\\s*°?\\s*[CС],\\s*вітер\\s+від\\s+" + number + "\\s+до\\s+" + number
    + "\\s*м/с,\\s*пориви\\s+від\\s+" + number + "\\s+до\\s+" + number
    + "\\s*м/с\\.\\s*Хмарність\\s+" + number + "\\s*%\\s*" + number
    + "\\s*м\\.\\s*В[іи]рогідність\\s+опадів\\s+" + number + "\\s*%\\.?$",
    "iu",
  );
  const match = text.trim().match(pattern);
  if (!match) return null;
  return Object.fromEntries(FLIGHT_WEATHER_FIELDS.map(({ key }, index) => [key, match[index + 1].replace(",", ".")])) as unknown as FlightWeatherValues;
}

export function flightWeatherIssues(values: FlightWeatherValues): string[] {
  if (!FLIGHT_WEATHER_FIELDS.some(({ key }) => values[key].trim())) return [];
  const issues = FLIGHT_WEATHER_FIELDS.flatMap(({ key, label, min, max }) => {
    const raw = values[key].trim();
    const value = Number(raw);
    return !raw || !Number.isFinite(value) || (min !== undefined && value < min) || (max !== undefined && value > max)
      ? [label.toLocaleLowerCase("uk-UA")] : [];
  });
  if (issues.length) return [`заповніть коректно погоду: ${issues.join(", ")}`];
  if (Number(values.windFrom) > Number(values.windTo)) issues.push("вітер «від» не може перевищувати «до»");
  if (Number(values.gustFrom) > Number(values.gustTo)) issues.push("пориви «від» не можуть перевищувати «до»");
  return issues;
}
