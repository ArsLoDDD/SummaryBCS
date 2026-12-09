import { describe, expect, it } from "vitest";
import { editorPositionInBro, normalizeEditorData, type BcsEditorData, type BcsPosition } from "./bcsEditorData";
import { crewFlightData, type FlightPlanByBlock } from "./flightPlan";
import { emptyFlightWeather } from "./flightWeather";
import { completePbdReferenceData, editPbdReferenceData, pbdReferenceRevision, pbdMissingCrewFields, pbdPositionsInSector, pbdReferenceCrew, pbdReferencePosition, pbdWorkSectors, type PbdReferenceCompletion, type PbdReferenceEdit } from "./pbdReferences";
import { createBlock, emptyPerson } from "./structure";

function fixture() {
  const first = { ...createBlock("crew"), id: "crew-a", name: "ПОМІДОР", slots: 4, crewActual: 1, uavType: "ФПВ", uavName: "ПУПКА AIR" };
  const second = { ...createBlock("crew"), id: "crew-b", name: "ДОЩ", slots: 1, uavType: "Коптер", uavName: "ІНШИЙ ЗАСІБ" };
  const positions: BcsPosition[] = [
    { id: "position-a", name: "ЛИС", bro: "БРО 1", workSector: "СМУГА 1", mgrs: "36U TEST 12345 67890", locality: "Умовний район", inBro: true, broScope: "bro", broUnit: "2 БТГр 999 обр ТрО", interactionUnit: "999 обр ТрО" },
    { id: "position-b", name: "ГАЙ", bro: "БРО 2", workSector: "СМУГА 2", mgrs: "36U TEST 54321 09876", locality: "Інший умовний район", inBro: false },
    { id: "ksp", name: "КСП «УМОВНИЙ»", bro: "БРО 1", workSector: "СМУГА 1", isKsp: true },
  ];
  const data = normalizeEditorData([first, second], {
    "crew-a:0": { ...emptyPerson(first.id), fullName: "ПЕРШИЙ Іван", rank: "солдат", position: "Командир", callsign: "УМОВНИЙ-1" },
    "crew-a:1": { ...emptyPerson(first.id), fullName: "ДРУГИЙ Петро", rank: "сержант", position: "Оператор", callsign: "УМОВНИЙ-2" },
    "crew-a:2": { ...emptyPerson(first.id), fullName: "ТРЕТІЙ Юрій", rank: "солдат", position: "Водій", callsign: "УМОВНИЙ-3" },
    "crew-a:3": { ...emptyPerson(first.id), note: "Частково заповнене місце, не особа" },
    "crew-b:0": { ...emptyPerson(second.id), fullName: "ІНШИЙ Тарас", rank: "солдат" },
  }, positions, { "crew-a": "position-a", "crew-b": "position-b" });
  const flights: FlightPlanByBlock = {
    "crew-a": crewFlightData({ boardNumber: "000123", areaPoints: ["Умовний пункт 1", "Умовний пункт 2"], task: "Розвідка противника та місцевості", startTime: "08:00", endTime: "19:00", routePoints: ["Умовний маршрут"], altitudeFrom: "100", altitudeTo: "200", dayUavCount: "3", nightUavCount: "1", weatherValues: { ...emptyFlightWeather(), temperature: "10", windFrom: "2", windTo: "4" }, vehicleModel: "Тестовий автомобіль", vehiclePlate: "ТЕСТ 001" }),
    "crew-b": crewFlightData({ boardNumber: "OTHER-0001", task: "Інше завдання" }),
  };
  return { data, flights };
}

function position(data: BcsEditorData, id = "position-a") { return data.positions.find((item) => item.id === id)!; }
function block(data: BcsEditorData, id = "crew-a") { return data.blocks.find((item) => item.id === id)!; }

describe("PBD canonical reference data", () => {
  it("creates a canonical position and sector from an empty catalogue without a second directory", () => {
    const data = normalizeEditorData([], {}); const before = structuredClone(data);
    const added: BcsPosition = { id: "new-position", name: " Нова позиція ", bro: "БРО", workSector: " Нова смуга ", mgrs: "36u test", locality: "Умовний район", inBro: true, broScope: "bro", broUnit: "БРО ПІДРОЗДІЛ", interactionUnit: "ВЗАЄМОДІЯ" };
    const result = editPbdReferenceData(data, undefined, { expected: pbdReferenceRevision(data, undefined, undefined, added.id), position: added, createPosition: true });
    expect(result.positionId).toBe(added.id);
    expect(result.data.positions).toMatchObject([{ id: added.id, name: "НОВА ПОЗИЦІЯ", workSector: "НОВА СМУГА", mgrs: "36U TEST", inBro: true, broUnit: added.broUnit }]);
    expect(pbdWorkSectors(result.data)).toEqual(["НОВА СМУГА"]);
    expect(data).toEqual(before);
  });

  it("explicitly edits existing facts and assigned aircraft atomically while preserving flight-plan-only parameters", () => {
    const { data, flights } = fixture(); const before = structuredClone({ data, flights });
    const updated = { ...position(data), name: "НОВА ПОЗИЦІЯ", mgrs: "36U NEW", inBro: false };
    const result = editPbdReferenceData(data, flights, { crewId: "crew-a", expected: pbdReferenceRevision(data, flights, "crew-a", updated.id), position: updated, crew: { name: "НОВЕ ІМ’Я", uavType: "Коптер", uavName: "ОНОВЛЕНИЙ БпАК" }, flight: { area: "Новий пункт 1; Новий пункт 2", task: "Ураження противника", aircraft: [{ id: "aircraft", name: "Нова модель", serialNumbers: ["0001", "0002"] }] } });
    expect(block(result.data)).toMatchObject({ name: "НОВЕ ІМ’Я", positionName: updated.name, uavType: "Коптер", uavName: "ОНОВЛЕНИЙ БпАК" });
    expect(position(result.data)).toMatchObject(updated);
    expect(result.flightPlanByBlock["crew-a"]).toMatchObject({ areaPoints: ["Новий пункт 1", "Новий пункт 2"], task: "Ураження противника", aircraft: [{ id: "aircraft", serialNumbers: ["0001", "0002"] }] });
    for (const key of ["included", "weatherValues", "routePoints", "altitudeFrom", "altitudeTo", "dayUavCount", "nightUavCount", "vehicleModel", "vehiclePlate", "startTime", "endTime"] as const) expect(result.flightPlanByBlock["crew-a"][key]).toEqual(flights["crew-a"][key]);
    expect(result.data.peopleBySlot).toBe(data.peopleBySlot);
    expect({ data, flights }).toEqual(before);
  });

  it("explicitly reassigns a crew to an existing position and permits clearing optional metadata", () => {
    const { data, flights } = fixture(); const nextPosition = { ...position(data, "position-b"), locality: "", mgrs: "" };
    const result = editPbdReferenceData(data, flights, { crewId: "crew-a", expected: pbdReferenceRevision(data, flights, "crew-a", nextPosition.id), position: nextPosition, flight: { area: "", boardNumber: "", aircraft: [] } });
    expect(result.data.positionByBlock["crew-a"]).toBe("position-b");
    expect(block(result.data)).toMatchObject({ positionName: nextPosition.name, workSector: nextPosition.workSector });
    expect(result.flightPlanByBlock["crew-a"]).toMatchObject({ area: "", areaPoints: [], boardNumber: "", aircraft: [] });
    expect(data.positionByBlock["crew-a"]).toBe("position-a");
  });

  it("rejects stale edits, duplicates and invalid assignments before applying any otherwise-valid change", () => {
    const { data, flights } = fixture();
    const expected = pbdReferenceRevision(data, flights, "crew-a", "position-a");
    const changed = { ...data, positions: data.positions.map((item) => item.id === "position-a" ? { ...item, locality: "ЗМІНЕНО" } : item) };
    const before = structuredClone({ data, changed, flights });
    expect(() => editPbdReferenceData(changed, flights, { expected, crewId: "crew-a", position: position(data), crew: { name: "НЕ ЗАСТОСОВУВАТИ" } })).toThrow("вже змінилися");
    const duplicate = { ...position(data), id: "duplicate" };
    expect(() => editPbdReferenceData(data, flights, { expected: pbdReferenceRevision(data, flights, undefined, duplicate.id), position: duplicate, createPosition: true })).toThrow("дублікат");
    expect(() => editPbdReferenceData(data, flights, { expected: pbdReferenceRevision(data, flights, "crew-a", "ksp"), crewId: "crew-a", position: position(data, "ksp") })).toThrow("а не КСП");
    expect(() => editPbdReferenceData(data, flights, { expected, crewId: "crew-a", position: { ...position(data), isKsp: true } })).toThrow("а не КСП");
    expect({ data, changed, flights }).toEqual(before);
  });

  it("rejects malformed edit payloads including empty IDs, unknown fields and unsafe aircraft data", () => {
    const { data, flights } = fixture(); const before = structuredClone({ data, flights });
    const base: PbdReferenceEdit = { expected: pbdReferenceRevision(data, flights, "crew-a", "position-a"), crewId: "crew-a", position: { ...position(data) } };
    const invalid: unknown[] = [
      { ...base, position: { ...base.position, unknown: "x" } }, { ...base, position: { ...base.position, name: "" } },
      { ...base, position: { ...base.position, inBro: "true" } }, { ...base, position: { ...base.position, broScope: "unknown" } },
      { ...base, crew: { name: "" } }, { ...base, crew: { uavType: "Вигаданий тип" } },
      { ...base, flight: { task: "unsafe\0" } }, { ...base, flight: { aircraft: [{ id: "", name: "Модель", serialNumbers: [] }] } },
      { ...base, flight: { aircraft: [{ id: "same", name: "Модель", serialNumbers: [] }, { id: "same", name: "Модель 2", serialNumbers: [] }] } },
      { ...base, flight: { aircraft: [{ id: "id", name: "Модель", serialNumbers: ["unsafe\0"] }] } },
      { ...base, createPosition: "true" }, { ...base, crewId: "" }, { ...base, unknown: true }, null,
    ];
    for (const request of invalid) expect(() => editPbdReferenceData(data, flights, request as PbdReferenceEdit)).toThrow();
    expect({ data, flights }).toEqual(before);
  });
  it("snapshots distinct BRO, responsibility and interaction units without using the work sector as a unit", () => {
    const { data, flights } = fixture();
    Object.assign(position(data), { broScope: "broStrip", broUnit: "3б 777 обр ТрО", responsibilityUnit: "770 Обр ТрО", interactionUnit: "770 обр ТрО" });
    const before = structuredClone({ data, flights });
    const report = pbdReferenceCrew(data, flights, "crew-a", "2026-12-09", "2 РУБАК")!;
    expect(report).toMatchObject({ inBro: true, broScope: "broStrip", broUnit: "3б 777 обр ТрО", responsibilityUnit: "770 Обр ТрО", interactionUnit: "770 обр ТрО", dutyTask: "recon", task: "Розвідка противника та місцевості" });
    Object.assign(position(data), { broUnit: "ЗМІНЕНИЙ ПІДРОЗДІЛ" });
    expect(report.broUnit).toBe(before.data.positions[0].broUnit);
    expect(flights).toEqual(before.flights);
    expect(pbdReferenceCrew(data, flights, "crew-b", "2026-12-09", "2 РУБАК")!.dutyTask).toBeUndefined();
  });

  it("completes missing BRO context atomically in Data and does not overwrite established unit names", () => {
    const { data, flights } = fixture();
    Object.assign(position(data), { broScope: "broStrip", broUnit: "", responsibilityUnit: "", interactionUnit: "" });
    const before = structuredClone({ data, flights });
    expect(pbdMissingCrewFields(data, flights, "crew-a").map((field) => field.key)).toEqual(["broUnit", "interactionUnit"]);
    const result = completePbdReferenceData(data, flights, { crewId: "crew-a", positionId: "position-a", position: { broUnit: "3б 777 обр ТрО", responsibilityUnit: "770 Обр ТрО", interactionUnit: "770 обр ТрО" } });
    expect(pbdMissingCrewFields(result.data, flights, "crew-a")).toEqual([]);
    expect(pbdReferenceCrew(result.data, flights, "crew-a", "2026-12-09", "РОТА")).toMatchObject({ broScope: "broStrip", broUnit: "3б 777 обр ТрО", responsibilityUnit: "770 Обр ТрО", interactionUnit: "770 обр ТрО" });
    expect(() => completePbdReferenceData(result.data, flights, { crewId: "crew-a", position: { broUnit: "ІНШИЙ ПІДРОЗДІЛ" } })).toThrow("уже заповнений");
    expect({ data, flights }).toEqual(before);
    position(data).inBro = false;
    expect(pbdMissingCrewFields(data, flights, "crew-a")).toEqual([]);
  });
  it("offers existing work sectors once, comparing case and whitespace without mutating source labels", () => {
    const { data } = fixture();
    position(data).workSector = " Сектор   Альфа ";
    position(data, "position-b").workSector = "сектор альфа";
    position(data, "ksp").workSector = "Сектор Бета";
    block(data).workSector = "СЕКТОР АЛЬФА";
    block(data, "crew-b").workSector = " ";
    const before = structuredClone(data);
    expect(pbdWorkSectors(data)).toEqual(["Сектор   Альфа", "Сектор Бета"]);
    expect(data).toEqual(before);
  });

  it("limits the position picker to the selected sector and keeps KSP in its separate picker", () => {
    const { data } = fixture();
    expect(pbdPositionsInSector(data, " смуга   1 ").map((item) => item.id)).toEqual(["position-a"]);
    expect(pbdPositionsInSector(data, "СМУГА 2").map((item) => item.id)).toEqual(["position-b"]);
    expect(pbdPositionsInSector(data, "").map((item) => item.id)).toEqual(["position-a", "position-b"]);
    expect(pbdPositionsInSector(data, "НЕВІДОМА")).toEqual([]);
    position(data, "position-a").name = "КСП «ЛЕГАСІ»";
    expect(pbdPositionsInSector(data, "СМУГА 1")).toEqual([]);
    position(data, "position-a").isKsp = false;
    expect(pbdPositionsInSector(data, "СМУГА 1").map((item) => item.id)).toEqual(["position-a"]);
  });

  it("copies the complete named membership rather than the first numerical crewActual entries", () => {
    const { data, flights } = fixture(); const before = structuredClone({ data, flights });
    const report = pbdReferenceCrew(data, flights, "crew-a", "2026-12-09", "1 РУБпАК")!;
    expect(report).toMatchObject({ sourceCrewId: "crew-a", sourcePositionId: "position-a", crewName: "ПОМІДОР", unitName: "1 РУБпАК", positionName: "ЛИС", mgrs: "36U TEST 12345 67890", locality: "Умовний район", uavKind: "ФПВ", battleOrder: "БРО 1", inBro: true });
    expect(report.members.map((member) => member.person.fullName)).toEqual(["ПЕРШИЙ Іван", "ДРУГИЙ Петро", "ТРЕТІЙ Юрій"]);
    expect(report.members.every((member) => member.included === true)).toBe(true);
    expect(report.members[0].periods[0]).toMatchObject({ startDate: "2026-12-08", startTime: "18:01", endDate: "2026-12-09", endTime: "18:00" });
    expect(report.uavs.map(({ name, serialNumber }) => ({ name, serialNumber }))).toEqual([{ name: "ПУПКА AIR", serialNumber: "000123" }]);
    expect(report.taskArea).toBe("Умовний пункт 1, Умовний пункт 2");
    expect(report.flightState).toBe("unconfirmed");
    expect(report.flights).toEqual([]);
    expect({ data, flights }).toEqual(before);
    report.members[0].included = false;
    report.members[1].person.fullName = "Лише зміна знімка";
    report.uavs[0].serialNumber = "Лише зміна знімка";
    expect({ data, flights }).toEqual(before);
  });

  it("uses explicit multiple-aircraft records and preserves serials and literal day/night names", () => {
    const { data, flights } = fixture();
    flights["crew-a"].aircraft = [
      { id: "night", name: "ПУПКА AIR (ніч)", serialNumbers: ["000111", "000112", " "] },
      { id: "day", name: "ПУПКА AIR (день)", serialNumbers: ["000211"] },
      { id: "unused", name: " ", serialNumbers: [] },
    ];
    const before = structuredClone(flights);
    const report = pbdReferenceCrew(data, flights, "crew-a", "2026-12-09", "Рота")!;
    expect(report.uavs).toEqual([
      { id: "night", name: "ПУПКА AIR (ніч)", serialNumber: "000111; 000112" },
      { id: "day", name: "ПУПКА AIR (день)", serialNumber: "000211" },
    ]);
    expect(flights).toEqual(before);
    flights["crew-a"].aircraft = [];
    expect(pbdReferenceCrew(data, flights, "crew-a", "2026-12-09", "Рота")!.uavs).toEqual([]);
  });

  it("copies position metadata and effective BRO flags without inventing a default for regular positions", () => {
    const { data, flights } = fixture();
    const before = structuredClone(data);
    const first = pbdReferencePosition(data, "position-a")!;
    expect(first).toMatchObject({ sourcePositionId: "position-a", positionName: "ЛИС", mgrs: "36U TEST 12345 67890", locality: "Умовний район", uavName: "ПУПКА AIR", inBro: true });
    expect(pbdReferencePosition(data, "position-b")!.inBro).toBe(false);
    expect(pbdReferencePosition(data, "ksp")!.inBro).toBe(true);
    expect(pbdReferenceCrew(data, flights, "crew-b", "2026-12-09", "Рота")!.inBro).toBe(false);
    first.locality = "Зміна лише знімка";
    expect(data).toEqual(before);
    expect(pbdReferencePosition(data, "missing")).toBeNull();
    expect(pbdReferenceCrew(data, flights, "missing", "2026-12-09", "Рота")).toBeNull();
  });

  it("shows only missing canonical fields and respects an existing area-point list", () => {
    const { data, flights } = fixture();
    expect(pbdMissingCrewFields(data, flights, "crew-a")).toEqual([]);
    block(data).name = " "; block(data).uavName = "";
    Object.assign(position(data), { name: "", mgrs: " ", locality: "" });
    Object.assign(flights["crew-a"], { boardNumber: " ", task: " ", area: " ", areaPoints: [] });
    expect(pbdMissingCrewFields(data, flights, "crew-a").map((item) => item.key)).toEqual(["crewName", "uavName", "positionName", "mgrs", "locality", "boardNumber", "area", "task"]);
    flights["crew-a"].areaPoints = ["Відомий район"];
    flights["crew-a"].aircraft = [{ id: "known", name: "Відомий БпАК", serialNumbers: [] }];
    expect(pbdMissingCrewFields(data, flights, "crew-a").map((item) => item.key)).toEqual(["crewName", "positionName", "mgrs", "locality", "task"]);
    expect(pbdMissingCrewFields(data, flights, "missing")).toEqual([]);
  });

  it("uses the explicit aircraft names for a position and does not revive a cleared legacy asset", () => {
    const { data, flights } = fixture();
    data.positionByBlock["crew-b"] = "position-a";
    flights["crew-a"].aircraft = [{ id: "night", name: "ПУПКА AIR (ніч)", serialNumbers: ["000111"] }, { id: "day", name: "ПУПКА AIR (день)", serialNumbers: [] }];
    flights["crew-b"].aircraft = [{ id: "same", name: "ПУПКА AIR (ніч)", serialNumbers: ["000222"] }];
    const before = structuredClone({ data, flights });
    expect(pbdReferencePosition(data, "position-a", flights)!.uavName).toBe("ПУПКА AIR (ніч), ПУПКА AIR (день)");
    expect(pbdReferencePosition(data, "position-a")!.uavName).toBe("ПУПКА AIR, ІНШИЙ ЗАСІБ");
    expect({ data, flights }).toEqual(before);
    flights["crew-a"].aircraft = []; flights["crew-b"].aircraft = [];
    expect(pbdReferencePosition(data, "position-a", flights)!.uavName).toBe("");
  });

  it("fills absent facts in Data and flight settings atomically and preserves unrelated values", () => {
    const { data, flights } = fixture();
    block(data).uavName = " ";
    Object.assign(position(data), { mgrs: "", locality: "" });
    Object.assign(flights["crew-a"], { boardNumber: "", area: "", areaPoints: [], task: "" });
    const before = structuredClone({ data, flights });
    const result = completePbdReferenceData(data, flights, {
      crewId: "crew-a", positionId: "position-a", crew: { uavName: "  Доданий БпАК  " },
      position: { mgrs: " 36u test 99999 11111 ", locality: "  Умовне місце  " },
      flight: { boardNumber: " 000999 ", area: " Пункт 1; Пункт 2\nПункт 3 ", task: "  Розвідка  " },
    });
    expect(block(result.data).uavName).toBe("Доданий БпАК");
    expect(position(result.data)).toMatchObject({ mgrs: "36U TEST 99999 11111", locality: "Умовне місце", inBro: true });
    expect(result.flightPlanByBlock["crew-a"]).toMatchObject({ boardNumber: "000999", task: "Розвідка", area: "Пункт 1; Пункт 2\nПункт 3", areaPoints: ["Пункт 1", "Пункт 2", "Пункт 3"] });
    for (const key of ["included", "weather", "weatherValues", "routePoints", "altitudeFrom", "altitudeTo", "dayUavCount", "nightUavCount", "vehicleModel", "vehiclePlate", "startTime", "endTime"] as const) expect(result.flightPlanByBlock["crew-a"][key]).toEqual(before.flights["crew-a"][key]);
    expect(result.flightPlanByBlock["crew-b"]).toBe(flights["crew-b"]);
    expect(result.data.peopleBySlot).toBe(data.peopleBySlot);
    expect({ data, flights }).toEqual(before);
    expect(pbdMissingCrewFields(result.data, result.flightPlanByBlock, "crew-a")).toEqual([]);
  });

  it("accepts equivalent known values without silently changing their case or whitespace", () => {
    const { data, flights } = fixture();
    block(data).name = "  ПОМІДОР ";
    position(data).locality = " Умовний  район ";
    const before = structuredClone({ data, flights });
    const result = completePbdReferenceData(data, flights, { crewId: "crew-a", positionId: "position-a", crew: { name: "помідор", uavName: "пупка air" }, position: { locality: "умовний район" }, flight: { task: "розвідка ПРОТИВНИКА та місцевості" } });
    expect(result.data).toBe(data);
    expect(result.flightPlanByBlock["crew-a"]).toBe(flights["crew-a"]);
    expect({ data, flights }).toEqual(before);
    expect(completePbdReferenceData(data, flights, { crewId: "crew-a", position: { locality: " \n " } }).data).toBe(data);
  });

  it("rejects overwriting a known fact before any otherwise-valid missing-field update is applied", () => {
    const { data, flights } = fixture(); block(data).uavName = "";
    const before = structuredClone({ data, flights });
    expect(() => completePbdReferenceData(data, flights, { crewId: "crew-a", crew: { uavName: "Нове відсутнє значення" }, position: { locality: "Інший район замість наявного" } })).toThrow("уже заповнений");
    expect(() => completePbdReferenceData(data, flights, { crewId: "crew-a", flight: { boardNumber: "ПІДМІНА" } })).toThrow("уже заповнений");
    expect({ data, flights }).toEqual(before);
  });

  it("rejects stale IDs, wrong linked positions, KSP assignments and malformed patches without side effects", () => {
    const { data, flights } = fixture(); const before = structuredClone({ data, flights });
    const invalid: unknown[] = [
      { crewId: "missing", crew: { uavName: "Новий" } },
      { crewId: "crew-a", positionId: "missing" },
      { crewId: "crew-a", positionId: "position-b" },
      { positionId: "missing", position: { mgrs: "TEST" } },
      { flight: { task: "Без екіпажу" } },
      { position: { mgrs: "Без позиції" } },
      { crewId: "crew-a", crew: { invented: "TEST" } },
      { crewId: "crew-a", position: { inBro: true } },
      { crewId: "crew-a", flight: { task: 123 } },
      { crewId: "crew-a", crew: { uavName: "Помилка\0" } },
      { crewId: "crew-a", flight: { task: "x".repeat(32768) } },
      { crewId: "crew-a", unexpected: true }, null,
    ];
    for (const request of invalid) expect(() => completePbdReferenceData(data, flights, request as PbdReferenceCompletion)).toThrow();
    expect({ data, flights }).toEqual(before);
    const unlinked = { ...data, positionByBlock: { "crew-b": "position-b" } };
    const unlinkedBefore = structuredClone(unlinked);
    expect(() => completePbdReferenceData(unlinked, flights, { crewId: "crew-a", positionId: "ksp" })).toThrow("не КСП");
    expect(unlinked).toEqual(unlinkedBefore);
  });

  it("links an unassigned crew only to the chosen existing position and never creates a new position", () => {
    const { data, flights } = fixture();
    delete data.positionByBlock["crew-a"];
    Object.assign(block(data), { positionName: "", bro: "", workSector: "" });
    const before = structuredClone(data);
    const result = completePbdReferenceData(data, flights, { crewId: "crew-a", positionId: "position-a" });
    expect(result.data.positionByBlock["crew-a"]).toBe("position-a");
    expect(block(result.data)).toMatchObject({ positionName: "ЛИС", bro: "БРО 1", workSector: "СМУГА 1" });
    expect(result.data.positions).toHaveLength(data.positions.length);
    expect(data).toEqual(before);
  });

  it("completes KSP-only metadata including outskirts without requiring or modifying a crew", () => {
    const { data, flights } = fixture(); const before = structuredClone({ data, flights });
    const result = completePbdReferenceData(data, flights, { positionId: "ksp", position: { mgrs: "36u test 10000 20000", locality: " Умовний пункт ", outskirts: " Умовні околиці " } });
    expect(position(result.data, "ksp")).toMatchObject({ mgrs: "36U TEST 10000 20000", locality: "Умовний пункт", outskirts: "Умовні околиці", isKsp: true });
    expect(editorPositionInBro(position(result.data, "ksp"))).toBe(true);
    expect(result.data.blocks).toEqual(data.blocks);
    expect(result.flightPlanByBlock).toEqual(flights);
    expect({ data, flights }).toEqual(before);
  });

  it("keeps an explicit aircraft list intact and refuses to replace it with a legacy board number", () => {
    const { data, flights } = fixture();
    flights["crew-a"].aircraft = [{ id: "multi", name: "Канонічний БпАК", serialNumbers: ["000001", "000002"] }];
    flights["crew-a"].task = "";
    const before = structuredClone(flights);
    const result = completePbdReferenceData(data, flights, { crewId: "crew-a", flight: { task: "Внесене завдання" } });
    expect(result.flightPlanByBlock["crew-a"].aircraft).toEqual(before["crew-a"].aircraft);
    expect(result.flightPlanByBlock["crew-a"].weatherValues).toEqual(before["crew-a"].weatherValues);
    expect(() => completePbdReferenceData(data, flights, { crewId: "crew-a", flight: { boardNumber: "Неправильна підміна" } })).toThrow("кількох БпАК");
    expect(flights).toEqual(before);
  });
});
