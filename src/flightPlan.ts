import { crewExportName } from "./crewRegister";
import { journalDate, shiftReportDate } from "./documentDate";
import { personnelByBlock, type SharedEditorBridge } from "./editorShared";
import type { EditorPersonnelRow } from "./bcsEditorData";
import { emptyFlightWeather, FLIGHT_WEATHER_FIELDS, flightWeatherIssues, formatFlightWeather, parseFlightWeather, type FlightWeatherValues } from "./flightWeather";

export const FLIGHT_PLAN_HEADERS = [
  "№ п/п", "Підрозділ", "Тип БпАК (№ борта)", "Найменування екіпажу (позиція)",
  "Смуга відповідальності (кому підпорядковано)", "Командир екіпажу БпАК, позивний",
  "ПІБ складу екіпажу БпАК", "Погодні умови польоту БпЛА",
  "Маршрут та висота польоту на ділянках маршруту", "Район виконання завдання (н.п.)",
  "Завдання польоту", "Озброєння та техніка, яка задіяна до забезпечення польотів БпАК",
  "Планований час початку завдання", "Планований час закінчення завдання",
] as const;
export const FLIGHT_PLAN_WIDTHS = [7, 13.88, 28.33, 20.33, 17.67, 39.44, 46.44, 34.33, 32.44, 38.44, 28.67, 31.67, 17, 18.44];
export const FLIGHT_TASKS = ["Розвідка противника та місцевості", "Ураження противника", "Знищення ворожих повітряних цілей"];
export interface FlightAircraft {
  id: string;
  name: string;
  serialNumbers: string[];
}
export interface CrewFlightData {
  included: boolean; boardNumber: string; responsibility: string; weather: string;
  route: string; altitudeFrom: string; altitudeTo: string; area: string;
  task: string; support: string; startTime: string; endTime: string;
  weatherValues: FlightWeatherValues;
  routePoints: string[];
  areaPoints: string[];
  dayUavCount: string;
  nightUavCount: string;
  vehicleModel: string;
  vehiclePlate: string;
  /** Undefined retains the original single-aircraft fields; [] is an explicitly cleared list. */
  aircraft?: FlightAircraft[];
}
export type FlightPlanByBlock = Record<string, CrewFlightData>;
export type FlightStringField = Exclude<keyof CrewFlightData, "included" | "weatherValues" | "routePoints" | "areaPoints" | "aircraft">;
export const LEGACY_FLIGHT_STRING_FIELDS = ["boardNumber", "responsibility", "weather", "route", "altitudeFrom", "altitudeTo", "area", "task", "support", "startTime", "endTime"] as const;
export const FLIGHT_DATA_LABELS: Record<FlightStringField, string> = {
  boardNumber: "Номер борта / серійний номер", responsibility: "Смуга відповідальності / підпорядкування",
  weather: "Погодні умови польоту", route: "Маршрут — населені пункти", altitudeFrom: "Висота від, м",
  altitudeTo: "Висота до, м", area: "Район виконання — населені пункти", task: "Завдання польоту",
  support: "Озброєння, техніка та автомобілі забезпечення", startTime: "Початок роботи", endTime: "Закінчення роботи",
  dayUavCount: "Кількість БпЛА вдень", nightUavCount: "Кількість БпЛА вночі",
  vehicleModel: "Автомобіль", vehiclePlate: "Номерний знак",
};
function pointList(points: string[] | undefined, legacy: string): string[] {
  const saved = Array.isArray(points) ? points.filter((point) => typeof point === "string").map((point) => point.trim()).filter(Boolean) : [];
  return saved.length ? saved : legacy.split(/[,;\n]+/u).map((point) => point.trim()).filter(Boolean);
}
export function validFlightAircraftList(value: unknown): value is FlightAircraft[] {
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  return value.every((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    const aircraft = item as Record<string, unknown>;
    if (typeof aircraft.id !== "string" || !aircraft.id.trim() || ids.has(aircraft.id)
      || typeof aircraft.name !== "string" || !Array.isArray(aircraft.serialNumbers)
      || aircraft.serialNumbers.some((serial: unknown) => typeof serial !== "string")) return false;
    ids.add(aircraft.id);
    return true;
  });
}
export function createFlightAircraft(name = "", serialNumbers: string[] = []): FlightAircraft {
  return { id: crypto.randomUUID(), name, serialNumbers: [...serialNumbers] };
}
export function crewFlightData(value?: Partial<CrewFlightData>, working = true): CrewFlightData {
  const next: CrewFlightData = { included: working, boardNumber: "", responsibility: "", weather: "", route: "",
    altitudeFrom: "", altitudeTo: "", area: "", task: "", support: "", startTime: "", endTime: "",
    weatherValues: emptyFlightWeather(), routePoints: [], areaPoints: [], dayUavCount: "", nightUavCount: "", vehicleModel: "", vehiclePlate: "" };
  if (!value) return next;
  for (const field of Object.keys(FLIGHT_DATA_LABELS) as FlightStringField[]) {
    if (typeof value[field] === "string") next[field] = value[field];
  }
  if (typeof value.included === "boolean") next.included = value.included;
  const weather = value.weatherValues;
  if (weather && typeof weather === "object") {
    for (const { key } of FLIGHT_WEATHER_FIELDS) if (typeof weather[key] === "string") next.weatherValues[key] = weather[key];
  }
  if (!FLIGHT_WEATHER_FIELDS.some(({ key }) => next.weatherValues[key].trim())) {
    next.weatherValues = parseFlightWeather(next.weather) ?? emptyFlightWeather();
  }
  next.routePoints = pointList(value.routePoints, next.route);
  next.areaPoints = pointList(value.areaPoints, next.area);
  if (value.aircraft !== undefined) {
    // Persisted malformed lists are rejected by restoreWorkspaceDraft. An
    // unexpected runtime shape must not silently revive the legacy aircraft.
    next.aircraft = validFlightAircraftList(value.aircraft)
      ? value.aircraft.map((item) => ({ ...item, serialNumbers: [...item.serialNumbers] })) : [];
  }
  return next;
}
export function flightAircraftText(flight: CrewFlightData, legacyName: string): string {
  if (flight.aircraft === undefined) {
    return [legacyName.trim(), flight.boardNumber.trim()].filter(Boolean).join(" ").toLocaleUpperCase("uk-UA");
  }
  return flight.aircraft.filter((item) => item.name.trim() || item.serialNumbers.some((serial) => serial.trim()))
    .map((item) => {
      const serials = item.serialNumbers.map((serial) => serial.trim()).filter(Boolean);
      return `${item.name.trim()}${serials.length ? `: ${serials.join("; ")}.` : ""}`;
    }).join("\n");
}
export function flightRouteText(flight: CrewFlightData): string {
  return flight.routePoints.length ? flight.routePoints.join(", ") : flight.route.trim();
}
export function flightAreaText(flight: CrewFlightData): string {
  return flight.areaPoints.length ? flight.areaPoints.join(", ") : flight.area.trim();
}
export function flightWeatherText(flight: CrewFlightData): string {
  return formatFlightWeather(flight.weatherValues) || flight.weather.trim();
}
export interface FlightPlanRow { crewId: string; cells: string[] }
export interface FlightPlanDocument { unitName: string; reportDate: string; rows: FlightPlanRow[] }
export type FlightSource = Pick<SharedEditorBridge, "unitName" | "reportDate" | "data" | "commanderByBlock"> & { flightPlanByBlock?: FlightPlanByBlock };

// The same display rules as RaportGen's flight-plan model, not the BCS functional UAV type.
const FLIGHT_PLAN_SHORT_RANKS: Record<string, string> = {
  "рядовий": "ряд.",
  "солдат": "сол.", "старший солдат": "ст. сол.", "молодший сержант": "мол. серж.",
  "сержант": "серж.", "старший сержант": "ст. серж.", "головний сержант": "гол. серж.",
  "штаб-сержант": "штаб-серж.", "майстер-сержант": "майстер-серж.",
  "молодший лейтенант": "мол. лейт.", "лейтенант": "лейт.", "старший лейтенант": "ст. лейт.",
  "капітан": "кап.", "підполковник": "підполк.", "полковник": "полк.",
};
const FLIGHT_PLAN_RANK_GROUPS = [
  ["генерал армії україни"], ["генерал", "адмірал"], ["генерал-полковник"],
  ["генерал-лейтенант", "віце-адмірал"], ["генерал-майор", "контр-адмірал"],
  ["бригадний генерал", "коммодор"], ["полковник", "капітан 1 рангу"],
  ["підполковник", "капітан 2 рангу"], ["майор", "капітан 3 рангу"],
  ["капітан", "капітан-лейтенант"], ["старший лейтенант"], ["лейтенант"], ["молодший лейтенант"],
  ["старший прапорщик"], ["прапорщик"], ["головний майстер-сержант", "головний майстер-старшина"],
  ["старший майстер-сержант", "старший майстер-старшина"], ["майстер-сержант", "майстер-старшина"],
  ["штаб-сержант", "штаб-старшина"], ["головний сержант", "головний корабельний старшина"],
  ["старшина"], ["старший сержант", "головний старшина"], ["сержант", "старшина 1 статті"],
  ["молодший сержант", "старшина 2 статті"], ["старший солдат", "старший матрос"], ["солдат", "матрос", "рядовий"],
];
const flightPlanRankWeight = new Map(FLIGHT_PLAN_RANK_GROUPS.flatMap((group, weight) => group.map((rank) => [rank, weight] as const)));
const flightPlanRankAliases = new Map(Object.entries(FLIGHT_PLAN_SHORT_RANKS).map(([rank, short]) => [short, rank]));
function rankWeight(rank: string): number {
  const key = rank.trim().toLocaleLowerCase("uk-UA").replace(/\s+/gu, " ");
  return flightPlanRankWeight.get(flightPlanRankAliases.get(key) ?? key) ?? FLIGHT_PLAN_RANK_GROUPS.length;
}
function flightPlanPersonName(fullName: string): string {
  const [surname = "", ...names] = fullName.trim().split(/\s+/u);
  const initials = names.slice(0, 2).map((name) => {
    const letters = name.match(/\p{L}/gu) ?? [];
    return (name.includes(".") ? letters : letters.slice(0, 1)).map((letter) => `${letter.toLocaleUpperCase("uk-UA")}.`).join("");
  }).join("");
  return [surname.toLocaleUpperCase("uk-UA"), initials].filter(Boolean).join(" ");
}
export function flightPlanMembers(rows: EditorPersonnelRow[]) {
  return rows.filter((row) => row.person.fullName.trim()).sort((left, right) =>
    rankWeight(left.person.rank) - rankWeight(right.person.rank)
    || left.person.fullName.localeCompare(right.person.fullName, "uk") || left.index - right.index);
}

export function flightPlanRankAndName({ person }: EditorPersonnelRow) {
  const rank = person.rank.trim();
  return [FLIGHT_PLAN_SHORT_RANKS[rank.toLocaleLowerCase("uk-UA")] ?? rank, flightPlanPersonName(person.fullName)]
    .filter(Boolean).join(" ");
}

function flightTaskText(task: string): string {
  const value = task.trim();
  if (!value || /^Бойове\s+чергування(?:[,\s]|$)/iu.test(value)) return value;
  return `Бойове чергування, ${value.toLocaleLowerCase("uk-UA")}`;
}

/** New plans always cover tomorrow in Kyiv, even when browsing another BCS date. */
export function flightPlanDate(now = new Date()): string {
  return shiftReportDate(journalDate(now), 1);
}

export function flightPlanExportName(plan: FlightPlanDocument): string {
  return crewExportName(plan).replace(/\.xlsx$/u, " — План польотів.xlsx");
}

/** The same values feed the on-screen sheet and XLSX. Never change the BCS roster here. */
export function projectFlightPlan(source: FlightSource, reportDate = flightPlanDate()): FlightPlanDocument {
  const people = personnelByBlock(source.data);
  const rows = source.data.blocks.filter((block) => block.kind === "crew").flatMap((block): FlightPlanRow[] => {
    const flight = crewFlightData(source.flightPlanByBlock?.[block.id], block.status === "Працюючий");
    if (!flight.included) return [];
    const members = flightPlanMembers(people.get(block.id) ?? []);
    const personText = (row: EditorPersonnelRow) => [
      flightPlanRankAndName(row),
      row.person.callsign?.trim() ? `(${row.person.callsign.trim()})` : "",
    ].filter(Boolean).join(" ");
    const commander = members.find((row) => row.key === source.commanderByBlock[block.id]);
    return [{ crewId: block.id, cells: ["", source.unitName.trim(),
      flightAircraftText(flight, block.uavName),
      [block.name.trim().toLocaleUpperCase("uk-UA"), block.positionName.trim() ? `(${block.positionName.trim().toLocaleUpperCase("uk-UA")})` : ""].filter(Boolean).join("\n"),
      block.workSector.trim(), commander ? personText(commander) : "",
      members.map(personText).join("\n"), flightWeatherText(flight),
      [flightRouteText(flight).toLocaleUpperCase("uk-UA"), flight.altitudeFrom.trim() && flight.altitudeTo.trim() ? `${flight.altitudeFrom.trim()}-${flight.altitudeTo.trim()}м` : ""].filter(Boolean).join("\n"),
      flightAreaText(flight).toLocaleUpperCase("uk-UA"), flightTaskText(flight.task),
      [
        ...[["БпЛА денні", flight.dayUavCount], ["БпЛА нічні", flight.nightUavCount]].flatMap(([label, count]) => Number.isInteger(Number(count)) && Number(count) > 0 ? [`${label} - ${count.trim()} шт`] : []),
        flight.vehicleModel.trim().toLocaleUpperCase("uk-UA"), flight.vehiclePlate.trim().toLocaleUpperCase("uk-UA"),
      ].filter(Boolean).join("\n"), flight.startTime, flight.endTime] }];
  }).map((row, index) => ({ ...row, cells: row.cells.map((cell, column) => column === 0 ? String(index + 1) : cell) }));
  return { unitName: source.unitName, reportDate, rows };
}

export function flightPlanIssues(source: FlightSource, projected?: FlightPlanDocument | null): string[] {
  if (!source.unitName.trim()) return ["Вкажіть коротку назву підрозділу у Даних."];
  const document = projected ?? projectFlightPlan(source);
  if (!document.rows.length) return ["Оберіть хоча б один екіпаж для плану польотів."];
  const people = personnelByBlock(source.data);
  const blocks = new Map(source.data.blocks.map((block) => [block.id, block]));
  return document.rows.flatMap((row) => {
    const block = blocks.get(row.crewId)!;
    const flight = crewFlightData(source.flightPlanByBlock?.[block.id]);
    const missing: string[] = [];
    if (flight.aircraft === undefined ? !block.uavName.trim() : !flight.aircraft.some((item) => item.name.trim())) missing.push("назва БпАК");
    flight.aircraft?.forEach((item, index) => {
      if (!item.name.trim() && item.serialNumbers.some((serial) => serial.trim())) missing.push(`назва БпАК ${index + 1}`);
    });
    if (!row.cells[5]) missing.push("командир екіпажу");
    if (!row.cells[6]) missing.push("склад екіпажу");
    const withoutCallsign = (people.get(row.crewId) ?? []).filter((person) => person.person.fullName.trim() && !person.person.callsign?.trim());
    if (withoutCallsign.length) missing.push(`позивні: ${withoutCallsign.map((person) => person.person.fullName).join(", ")}`);
    if (!flightRouteText(flight)) missing.push(FLIGHT_DATA_LABELS.route.toLocaleLowerCase("uk-UA"));
    if (!flightAreaText(flight)) missing.push(FLIGHT_DATA_LABELS.area.toLocaleLowerCase("uk-UA"));
    for (const field of ["task", "startTime", "endTime"] as const) {
      if (!flight[field].trim()) missing.push(FLIGHT_DATA_LABELS[field].toLocaleLowerCase("uk-UA"));
    }
    for (const field of ["altitudeFrom", "altitudeTo"] as const) {
      if (!flight[field].trim() || !Number.isFinite(Number(flight[field])) || Number(flight[field]) < 0) missing.push(FLIGHT_DATA_LABELS[field].toLocaleLowerCase("uk-UA"));
    }
    if (missing.length) return [`«${block.name}»: заповніть ${missing.join(", ")}.`];
    if (Number(flight.altitudeFrom) > Number(flight.altitudeTo)) return [`«${block.name}»: висота «від» не може перевищувати висоту «до».`];
    if (![flight.startTime, flight.endTime].every((time) => /^([01]\d|2[0-3]):[0-5]\d$/u.test(time))) return [`«${block.name}»: вкажіть коректний час роботи (ГГ:ХХ).`];
    const weatherIssues = flightWeatherIssues(flight.weatherValues);
    if (weatherIssues.length) return weatherIssues.map((issue) => `«${block.name}»: ${issue}.`);
    for (const field of ["dayUavCount", "nightUavCount"] as const) {
      if (flight[field].trim() && (!Number.isInteger(Number(flight[field])) || Number(flight[field]) < 0)) return [`«${block.name}»: ${FLIGHT_DATA_LABELS[field].toLocaleLowerCase("uk-UA")} має бути цілим невід’ємним числом.`];
    }
    return [];
  });
}
