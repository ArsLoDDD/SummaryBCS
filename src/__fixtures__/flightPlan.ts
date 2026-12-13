import { editorPersonnelRows, normalizeEditorData, type BcsEditorData, type BcsPosition } from "../bcsEditorData";
import { crewFlightData, FLIGHT_TASKS, type CrewFlightData, type FlightPlanByBlock } from "../flightPlan";
import { formatFlightWeather, type FlightWeatherValues } from "../flightWeather";
import { createBlock, emptyPerson, personKey, type PersonInput, type StructureBlock } from "../structure";

export function createTestCompanyBlocks(): StructureBlock[] {
  const crews = Array.from({ length: 6 }, (_, index) => ({
    ...createBlock("crew"),
    name: `ЕКІПАЖ ${index + 1}`,
  }));
  const department = createBlock("department");
  return [
    ...crews,
    createBlock("companyManagement"),
    createBlock("platoonManagement"),
    { ...department, name: "Відділення 1" },
    createBlock("custom"),
  ];
}

export interface FlightPlanTestSnapshot {
  unitName: string;
  reportDate: string;
  data: BcsEditorData;
  commanderByBlock: Record<string, string>;
  flightPlanByBlock?: FlightPlanByBlock;
}

export interface FilledFlightPlanTestSnapshot extends FlightPlanTestSnapshot {
  flightPlanByBlock: FlightPlanByBlock;
}

const TEST_WEATHER: FlightWeatherValues = {
  temperature: "20", windFrom: "2", windTo: "4", gustFrom: "5", gustTo: "7",
  cloudCover: "10", cloudBase: "2000", precipitation: "0",
};

function missing(value: string | undefined): boolean {
  return !value?.trim();
}

function keep(value: string, fallback: string): string {
  return missing(value) ? fallback : value;
}

function filledFlight(existing: CrewFlightData | undefined, block: StructureBlock, index: number): CrewFlightData {
  const flight = crewFlightData(existing, block.status === "Працюючий");
  const next: CrewFlightData = {
    ...flight,
    weatherValues: { ...flight.weatherValues },
    routePoints: [...flight.routePoints],
    areaPoints: [...flight.areaPoints],
    boardNumber: keep(flight.boardNumber, `ТЕСТ-БОРТ-${String(index + 1).padStart(3, "0")}`),
    responsibility: block.workSector,
    task: keep(flight.task, FLIGHT_TASKS[index % FLIGHT_TASKS.length]),
    startTime: keep(flight.startTime, "06:00"),
    endTime: keep(flight.endTime, "18:00"),
    dayUavCount: keep(flight.dayUavCount, "3"),
    nightUavCount: keep(flight.nightUavCount, index % 2 === 0 ? "2" : "0"),
    vehicleModel: keep(flight.vehicleModel, `ТЕСТОВЕ АВТО ${index + 1}`),
    vehiclePlate: keep(flight.vehiclePlate, `ТЕСТ-${String(index + 1).padStart(4, "0")}`),
  };
  if (missing(flight.route) && !flight.routePoints.some((point) => point.trim())) {
    next.routePoints = [`ТЕСТОВИЙ ПУНКТ ${index + 1}А`, `ТЕСТОВИЙ ПУНКТ ${index + 1}Б`];
    next.route = next.routePoints.join(", ");
  }
  if (missing(flight.area) && !flight.areaPoints.some((point) => point.trim())) {
    next.areaPoints = [`ТЕСТОВИЙ РАЙОН ${index + 1}`];
    next.area = next.areaPoints.join(", ");
  }
  // Unrecognised legacy prose is intentionally retained. Never replace a user's forecast.
  const hasStructuredWeather = Object.values(flight.weatherValues).some((value) => value.trim());
  if (missing(flight.weather) || hasStructuredWeather && Object.values(flight.weatherValues).some((value) => !value.trim())) {
    for (const field of Object.keys(TEST_WEATHER) as Array<keyof FlightWeatherValues>) {
      next.weatherValues[field] = keep(next.weatherValues[field], TEST_WEATHER[field]);
    }
    for (const [from, to] of [["windFrom", "windTo"], ["gustFrom", "gustTo"]] as const) {
      const existingFrom = Number(flight.weatherValues[from]);
      const existingTo = Number(flight.weatherValues[to]);
      if (missing(flight.weatherValues[from]) && !missing(flight.weatherValues[to]) && Number.isFinite(existingTo) && existingTo >= 0) {
        next.weatherValues[from] = String(Math.min(Number(TEST_WEATHER[from]), existingTo));
      }
      if (missing(flight.weatherValues[to]) && !missing(flight.weatherValues[from]) && Number.isFinite(existingFrom) && existingFrom >= 0) {
        next.weatherValues[to] = String(Math.max(Number(TEST_WEATHER[to]), existingFrom));
      }
    }
    next.weather = formatFlightWeather(next.weatherValues);
  }
  const from = Number(flight.altitudeFrom);
  const to = Number(flight.altitudeTo);
  if (missing(flight.altitudeFrom)) next.altitudeFrom = String(!missing(flight.altitudeTo) && Number.isFinite(to) && to >= 0 ? Math.min(100, to) : 100);
  if (missing(flight.altitudeTo)) next.altitudeTo = String(!missing(flight.altitudeFrom) && Number.isFinite(from) && from >= 0 ? Math.max(200, from) : 200);
  return crewFlightData(next, block.status === "Працюючий");
}

/**
 * Explicitly requested, synthetic test data; never runs on load.
 * Fill empty fields only, keep roster sizes and statuses, and never touch storage.
 */
export function fillFlightPlanTestData(input: FlightPlanTestSnapshot): FilledFlightPlanTestSnapshot {
  const positions = input.data.positions.map((position) => ({ ...position }));
  const positionByBlock = { ...input.data.positionByBlock };
  const usedPositionIds = new Set(positions.map((position) => position.id));
  let crewNumber = 0;
  const blocks = input.data.blocks.map((source) => {
    if (source.kind !== "crew") return { ...source };
    const number = ++crewNumber;
    const block = {
      ...source,
      name: keep(source.name, `ТЕСТОВИЙ ЕКІПАЖ ${number}`),
      uavName: keep(source.uavName, `ТЕСТОВИЙ БпАК ${number}`),
      uavType: keep(source.uavType, "ФПВ"),
    };
    let position = positions.find((item) => item.id === positionByBlock[block.id]);
    if (!position) {
      const baseId = `flight-test-position-${encodeURIComponent(block.id)}`;
      let id = baseId;
      for (let suffix = 2; usedPositionIds.has(id); suffix++) id = `${baseId}-${suffix}`;
      position = { id, name: block.positionName, bro: block.bro, workSector: block.workSector };
      positions.push(position);
      usedPositionIds.add(id);
      positionByBlock[block.id] = id;
    }
    const filled: BcsPosition = {
      ...position,
      name: keep(position.name, `ТЕСТОВА ПОЗИЦІЯ ${number}`),
      bro: keep(position.bro, "ТЕСТОВЕ БРО"),
      workSector: keep(position.workSector, `ТЕСТОВИЙ СЕКТОР ${number % 2 === 0 ? 2 : 1}`),
    };
    positions[positions.findIndex((item) => item.id === position.id)] = filled;
    return { ...block, positionName: filled.name, bro: filled.bro, workSector: filled.workSector };
  });
  const peopleBySlot = Object.fromEntries(Object.entries(input.data.peopleBySlot).map(([key, person]) => [key, { ...person }]));
  let personNumber = 0;
  for (const block of blocks) {
    for (let index = 0; index < block.slots; index++) {
      const number = String(++personNumber).padStart(3, "0");
      const key = personKey(block.id, index);
      const person = peopleBySlot[key] ?? emptyPerson(block.id);
      const next: PersonInput = {
        ...person,
        blockId: block.id,
        fullName: keep(person.fullName, `ТЕСТОВИЙ${number} Воїн Прикладович`),
        rank: keep(person.rank, block.kind === "crew" && index === 0 ? "сержант" : "солдат"),
        position: keep(person.position, block.kind === "crew" ? index === 0 ? "Командир екіпажу (тест)" : "Оператор БпЛА (тест)" : "Військовослужбовець (тест)"),
        callsign: keep(person.callsign ?? "", `ТЕСТ-${number}`),
        location: keep(person.location, block.kind === "crew" ? block.status === "Працюючий" ? "На позиції" : "ОХ" : block.kind === "companyManagement" || block.kind === "platoonManagement" ? "ПУ" : "ЗАБ"),
      };
      peopleBySlot[key] = next;
    }
  }
  const data = normalizeEditorData(blocks, peopleBySlot, positions, positionByBlock);
  const commanderByBlock = { ...input.commanderByBlock };
  const flightPlanByBlock: FlightPlanByBlock = Object.fromEntries(Object.entries(input.flightPlanByBlock ?? {}).map(([id, flight]) => [id, crewFlightData(flight)]));
  const personnel = editorPersonnelRows(data);
  data.blocks.filter((block) => block.kind === "crew").forEach((block, index) => {
    const members = personnel.filter((row) => row.block.id === block.id && row.person.fullName.trim());
    if (!members.some((row) => row.key === commanderByBlock[block.id])) commanderByBlock[block.id] = members[0]?.key ?? "";
    flightPlanByBlock[block.id] = filledFlight(input.flightPlanByBlock?.[block.id], block, index);
  });
  return {
    unitName: keep(input.unitName, "ТЕСТОВА РОТА"),
    reportDate: input.reportDate,
    data,
    commanderByBlock,
    flightPlanByBlock,
  };
}
