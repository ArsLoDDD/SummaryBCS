import { describe, expect, it } from "vitest";
import { crewFlightData, flightPlanIssues, projectFlightPlan, FLIGHT_TASKS, type CrewFlightData } from "./flightPlan";
import { createBlock, emptyPerson, personHasAnyData, personKey } from "./structure";
import { normalizeEditorData, updateEditorPerson } from "./bcsEditorData";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import type { FlightSource } from "./flightPlan";
import { formatFlightWeather } from "./flightWeather";

function source(): FlightSource {
  const blocks = ["a", "b"].map((id) => ({ ...createBlock("crew"), id, name: id.toUpperCase(), slots: 1, positionName: "ПОЗИЦІЯ", uavName: "БпАК" }));
  const data = normalizeEditorData(blocks, Object.fromEntries(blocks.map((block) => [personKey(block.id, 0), { ...emptyPerson(block.id), fullName: `ТЕСТ ${block.id}`, rank: "солдат", callsign: block.id.toUpperCase(), phone: "+380000000000" }])));
  const flight: CrewFlightData = crewFlightData({ boardNumber: "001", responsibility: "Смуга", weather: "Фактичний прогноз", route: "Пункт 1, Пункт 2", altitudeFrom: "0", altitudeTo: "200", area: "Пункт 3", task: "Розвідка противника та місцевості", support: "Авто №1", startTime: "06:00", endTime: "18:00" });
  return { unitName: "1 РУБАК", reportDate: "2026-12-09", data, commanderByBlock: { a: personKey("a", 0), b: personKey("b", 0) }, flightPlanByBlock: { a: flight, b: { ...flight, included: false } } };
}
describe("shared flight plan", () => {
  it("formats optional multiple aircraft with literal names and serial numbers without changing the other columns or BCS", () => {
    const value = source();
    const baseline = projectFlightPlan(value).rows[0].cells;
    const dataBefore = JSON.stringify(value.data);
    value.flightPlanByBlock!.a.aircraft = [
      { id: "night", name: "ПУПКА AIR (ніч)", serialNumbers: ["2EA59613", "2EA59612"] },
      { id: "day", name: "ПУПКА AIR (день)", serialNumbers: ["2EA57918", "2EA57923"] },
    ];
    value.flightPlanByBlock!.a.dayUavCount = "7";
    value.flightPlanByBlock!.a.nightUavCount = "4";
    const row = projectFlightPlan(value).rows[0].cells;
    expect(row[2]).toBe("ПУПКА AIR (ніч): 2EA59613; 2EA59612.\nПУПКА AIR (день): 2EA57918; 2EA57923.");
    expect(row).toHaveLength(14);
    expect(row.slice(3, 11)).toEqual(baseline.slice(3, 11));
    expect(row.slice(12)).toEqual(baseline.slice(12));
    expect(row[11]).toBe("БпЛА денні - 7 шт\nБпЛА нічні - 4 шт");
    expect(JSON.stringify(value.data)).toBe(dataBefore);
    expect(flightPlanIssues(value)).toEqual([]);
  });
  it("allows a single aircraft and optional serials, ignores untouched extra rows, and never revives a cleared list", () => {
    const value = source();
    const flight = value.flightPlanByBlock!.a;
    expect(flight.aircraft).toBeUndefined();
    expect(projectFlightPlan(value).rows[0].cells[2]).toBe("БПАК 001");
    flight.aircraft = [{ id: "one", name: "My Custom БпАК (ніч)", serialNumbers: [] }, { id: "empty", name: "", serialNumbers: [""] }];
    expect(projectFlightPlan(value).rows[0].cells[2]).toBe("My Custom БпАК (ніч)");
    expect(flightPlanIssues(value)).toEqual([]);
    flight.aircraft[0].serialNumbers = ["One-Serial"];
    expect(projectFlightPlan(value).rows[0].cells[2]).toBe("My Custom БпАК (ніч): One-Serial.");
    flight.aircraft[1].serialNumbers = ["SERIAL-WITHOUT-NAME"];
    expect(flightPlanIssues(value)[0]).toContain("«A»");
    expect(flightPlanIssues(value)[0]).toContain("назва БпАК 2");
    flight.aircraft = [];
    expect(projectFlightPlan(value).rows[0].cells[2]).toBe("");
    expect(flightPlanIssues(value)[0]).toContain("назва БпАК");
    expect(flight.boardNumber).toBe("001");
    delete flight.aircraft;
    expect(projectFlightPlan(value).rows[0].cells[2]).toBe("БПАК 001");
  });
  it("round-trips multiple aircraft and selection without modifying legacy drafts or their source values", () => {
    const value = source();
    const aircraft = [
      { id: "night", name: "Модель (ніч)", serialNumbers: ["one", "two"] },
      { id: "day", name: "Модель (день)", serialNumbers: [] },
    ];
    value.flightPlanByBlock!.a.aircraft = aircraft;
    const payload = { version: 1, structureType: "company", authorizedStrength: 10, ...value, ...value.data };
    const before = JSON.stringify(payload);
    const restored = restoreWorkspaceDraft(JSON.parse(before))!;
    expect(restored.draft.flightPlanByBlock!.a.aircraft).toEqual(aircraft);
    expect(restored.draft.flightPlanByBlock!.b.included).toBe(false);
    expect(restored.draft.flightPlanByBlock!.b.aircraft).toBeUndefined();
    expect(restored.draft.flightPlanByBlock!.a.boardNumber).toBe("001");
    expect(projectFlightPlan({ ...value, data: restored.data, flightPlanByBlock: restored.draft.flightPlanByBlock })).toEqual(projectFlightPlan(value));
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))!.draft.flightPlanByBlock).toEqual(restored.draft.flightPlanByBlock);
    expect(JSON.stringify(payload)).toBe(before);
    for (const malformed of [null, {}, [{ id: "x", name: "Модель", serialNumbers: "one" }], [{ id: "x", name: "Модель", serialNumbers: [1] }],
      [{ id: "", name: "Модель", serialNumbers: [] }], [{ id: "x", name: 3, serialNumbers: [] }],
      [{ id: "x", name: "A", serialNumbers: [] }, { id: "x", name: "B", serialNumbers: [] }]]) {
      expect(restoreWorkspaceDraft({ ...payload, flightPlanByBlock: { a: { ...value.flightPlanByBlock!.a, aircraft: malformed } } })).toBeNull();
    }
    expect(JSON.stringify(payload)).toBe(before);
    const copied = crewFlightData(value.flightPlanByBlock!.a);
    copied.aircraft![0].serialNumbers.push("copy-only");
    expect(aircraft[0].serialNumbers).toEqual(["one", "two"]);
  });
  it("offers destruction of enemy air targets with the standard task prefix only once", () => {
    expect(FLIGHT_TASKS).toContain("Знищення ворожих повітряних цілей");
    const value = source();
    value.flightPlanByBlock!.a.task = "Знищення ворожих повітряних цілей";
    expect(projectFlightPlan(value).rows[0].cells[10]).toBe("Бойове чергування, знищення ворожих повітряних цілей");
    value.flightPlanByBlock!.a.task = "Бойове чергування, знищення ворожих повітряних цілей";
    expect(projectFlightPlan(value).rows[0].cells[10]).toBe("Бойове чергування, знищення ворожих повітряних цілей");
  });
  it("projects all fourteen original columns from canonical people and only included crews without mutating BCS", () => {
    const value = source(); const before = JSON.stringify(value);
    const result = projectFlightPlan(value);
    expect(result.rows).toHaveLength(1); expect(result.rows[0].cells).toHaveLength(14);
    expect(result.rows[0].cells[0]).toBe("1"); expect(result.rows[0].cells[2]).toContain("001");
    expect(result.rows[0].cells[3]).toContain("ПОЗИЦІЯ"); expect(result.rows[0].cells[5]).toContain("(A)");
    expect(result.rows[0].cells[8]).toContain("0-200м"); expect(result.rows[0].cells[11]).not.toContain("+380");
    expect(result.rows[0].cells.slice(12)).toEqual(["06:00", "18:00"]);
    expect(flightPlanIssues(value)).toEqual([]); expect(JSON.stringify(value)).toBe(before);
  });
  it("keeps numbering continuous, selection independent from BCS, and inactive crews excluded by default", () => {
    const value = source(); value.flightPlanByBlock!.a.included = false; value.flightPlanByBlock!.b.included = true;
    expect(projectFlightPlan(value).rows.map((row) => [row.crewId, row.cells[0]])).toEqual([["b", "1"]]);
    expect(value.data.blocks).toHaveLength(2);
    value.flightPlanByBlock = {}; value.data.blocks[1].status = "Не активний";
    expect(projectFlightPlan(value).rows.map((row) => row.crewId)).toEqual(["a"]);
  });
  it("identifies the exact crew and missing fields, validates zero altitude and malformed time without invented defaults", () => {
    const value = source(); value.flightPlanByBlock!.a.route = ""; value.flightPlanByBlock!.a.routePoints = [];
    expect(flightPlanIssues(value)[0]).toContain("«A»"); expect(flightPlanIssues(value)[0]).toContain("маршрут");
    value.flightPlanByBlock!.a.route = "Пункт"; value.flightPlanByBlock!.a.startTime = "25:00";
    expect(flightPlanIssues(value)[0]).toContain("коректний час");
    value.flightPlanByBlock!.a.startTime = "06:00"; value.commanderByBlock = {};
    expect(flightPlanIssues(value)[0]).toContain("командир");
    expect(crewFlightData().weather).toBe(""); expect(crewFlightData().route).toBe("");
  });
  it("round-trips flight fields, selection and callsigns through the encrypted-workspace payload and person edits", () => {
    const value = source();
    const payload = { version: 1, structureType: "company", authorizedStrength: 10, ...value.data, ...value, peopleBySlot: value.data.peopleBySlot, blocks: value.data.blocks };
    const restored = restoreWorkspaceDraft(JSON.parse(JSON.stringify(payload)))!;
    expect(restored.draft.flightPlanByBlock).toEqual(value.flightPlanByBlock);
    expect(restored.data.peopleBySlot["a:0"].callsign).toBe("A");
    const edited = updateEditorPerson(restored.data, "a", 0, { fullName: "НОВИЙ Тест" });
    expect(edited.peopleBySlot["a:0"].callsign).toBe("A"); expect(edited.peopleBySlot["a:0"].phone).toBe("+380000000000");
    const { flightPlanByBlock: _old, ...legacy } = payload; void _old;
    expect(restoreWorkspaceDraft(legacy)?.draft.flightPlanByBlock).toEqual({});
  });
  it("rejects malformed saved flight values instead of overwriting them with empty defaults", () => {
    const value = source();
    const payload = { version: 1, structureType: "company", authorizedStrength: 10, ...value.data, ...value, flightPlanByBlock: { a: { ...value.flightPlanByBlock!.a, route: 7 } } };
    expect(restoreWorkspaceDraft(payload)).toBeNull();
  });
  it("identifies missing callsigns and preserves partially entered contact records", () => {
    const value = source();
    value.data.peopleBySlot["a:0"].callsign = "";
    expect(flightPlanIssues(value)[0]).toContain("позивні: ТЕСТ A");
    expect(personHasAnyData({ ...emptyPerson("a"), callsign: "ТЕСТ" })).toBe(true);
    expect(personHasAnyData({ ...emptyPerson("a"), phone: "+380000000000" })).toBe(true);
  });
  it("rejects malformed saved contacts rather than silently dropping them", () => {
    const value = source();
    const payload = { version: 1, structureType: "company", authorizedStrength: 10, ...value, ...value.data,
      peopleBySlot: { ...value.data.peopleBySlot, "a:0": { ...value.data.peopleBySlot["a:0"], phone: 123 } } };
    expect(restoreWorkspaceDraft(payload)).toBeNull();
  });
  it("uses the BCS work sector as one truth and renders positive day/night counts plus the separate vehicle fields", () => {
    const value = source();
    value.data.blocks[0].workSector = "СПІЛЬНИЙ СЕКТОР";
    Object.assign(value.flightPlanByBlock!.a, { responsibility: "ЗАСТАРІЛЕ", dayUavCount: "0", nightUavCount: "3", vehicleModel: "Тестовий автомобіль", vehiclePlate: "ТЕСТ-001" });
    const row = projectFlightPlan(value).rows[0].cells;
    expect(row[4]).toBe("СПІЛЬНИЙ СЕКТОР");
    expect(row[2]).not.toContain("БпЛА день");
    expect(row[2]).not.toContain("БпЛА ніч");
    expect(row[11]).toBe("БпЛА нічні - 3 шт\nТЕСТОВИЙ АВТОМОБІЛЬ\nТЕСТ-001");
    expect(row[11]).not.toContain("Авто №1");
    value.flightPlanByBlock!.a.dayUavCount = "-1";
    expect(flightPlanIssues(value)[0]).toContain("цілим невід’ємним");
  });
  it("prioritises point lists over stale free text and supports clearing both lists without bringing text back", () => {
    const value = source();
    value.flightPlanByBlock!.a.routePoints = ["НОВИЙ ПУНКТ 1", "НОВИЙ ПУНКТ 2"];
    value.flightPlanByBlock!.a.areaPoints = ["НОВИЙ РАЙОН"];
    const row = projectFlightPlan(value).rows[0].cells;
    expect(row[8]).toContain("НОВИЙ ПУНКТ 1, НОВИЙ ПУНКТ 2");
    expect(row[8]).not.toContain("Пункт 1");
    expect(row[9]).toBe("НОВИЙ РАЙОН");
    Object.assign(value.flightPlanByBlock!.a, { route: "", routePoints: [], area: "", areaPoints: [] });
    expect(flightPlanIssues(value)[0]).toContain("маршрут");
    expect(flightPlanIssues(value)[0]).toContain("район");
  });
  it("migrates legacy saved flight strings without requiring new fields or losing custom weather text", () => {
    const value = source();
    const legacy = { included: true, boardNumber: "001", responsibility: "Старий сектор", weather: "Особливий погодний опис",
      route: "Пункт 1, Пункт 2", altitudeFrom: "100", altitudeTo: "200", area: "Район 1\nРайон 2", task: "Ураження противника",
      support: "Спеціальне забезпечення", startTime: "06:00", endTime: "18:00" };
    const payload = { version: 1, structureType: "company", authorizedStrength: 10, ...value, ...value.data, flightPlanByBlock: { a: legacy } };
    const restored = restoreWorkspaceDraft(payload)!;
    const flight = restored.draft.flightPlanByBlock!.a;
    expect(flight.routePoints).toEqual(["Пункт 1", "Пункт 2"]);
    expect(flight.areaPoints).toEqual(["Район 1", "Район 2"]);
    expect(flight.weather).toBe("Особливий погодний опис");
    expect(projectFlightPlan({ ...value, flightPlanByBlock: { a: flight, b: { ...flight, included: false } } }).rows[0].cells[7]).toBe("Особливий погодний опис");
    for (const malformed of [{ routePoints: [12] }, { areaPoints: "not-an-array" }, { weatherValues: { temperature: 12 } }, { dayUavCount: 2 }]) {
      expect(restoreWorkspaceDraft({ ...payload, flightPlanByBlock: { a: { ...legacy, ...malformed } } })).toBeNull();
    }
  });
  it("persists structured weather and point lists per crew and uses the same values in the exported projection", () => {
    const value = source();
    const weatherValues = { temperature: "0", windFrom: "2", windTo: "4", gustFrom: "5", gustTo: "7", cloudCover: "10", cloudBase: "2000", precipitation: "0" };
    Object.assign(value.flightPlanByBlock!.a, { weatherValues, routePoints: ["ПУНКТ А", "ПУНКТ Б"], areaPoints: ["РАЙОН В"],
      dayUavCount: "2", nightUavCount: "0", vehicleModel: "Авто", vehiclePlate: "ТЕСТ-001" });
    const payload = { version: 1, structureType: "company", authorizedStrength: 10, ...value, ...value.data };
    const restored = restoreWorkspaceDraft(JSON.parse(JSON.stringify(payload)))!;
    expect(restored.draft.flightPlanByBlock!.a.weatherValues).toEqual(weatherValues);
    expect(restored.draft.flightPlanByBlock!.a.routePoints).toEqual(["ПУНКТ А", "ПУНКТ Б"]);
    expect(restored.draft.flightPlanByBlock!.a.nightUavCount).toBe("0");
    const row = projectFlightPlan({ ...value, data: restored.data, flightPlanByBlock: restored.draft.flightPlanByBlock }).rows[0].cells;
    expect(row[7]).toBe(formatFlightWeather(weatherValues));
    expect(row[2]).not.toContain("БпЛА");
    expect(row[11]).toBe("БпЛА денні - 2 шт\nАВТО\nТЕСТ-001");
    expect(row[11]).not.toContain("БпЛА нічні");
    value.flightPlanByBlock!.a.weatherValues.windFrom = "9";
    expect(flightPlanIssues(value)[0]).toContain("«A»");
    expect(flightPlanIssues(value)[0]).toContain("вітер «від»");
  });
  it("matches every source-template column without leaking functional UAV types, phone numbers or legacy support", () => {
    const value = source();
    const first = { ...value.data.blocks[0], name: "тестовий екіпаж", positionName: "тестова позиція", slots: 2,
      workSector: "СЕКТОР-1", uavType: "Літаковий Ударний", uavName: "Тестовий Shark" };
    value.data = normalizeEditorData([first], {
      "a:0": { ...emptyPerson("a"), rank: "головний сержант", fullName: "ПРИКЛАДЕНКО Андрій Олексійович", callsign: "ТЕСТ-А", phone: "+380000000000" },
      "a:1": { ...emptyPerson("a"), rank: "сержант", fullName: "ТЕСТЕНКО Іван Петрович", callsign: "ТЕСТ-Б", phone: "+380000000001" },
    });
    value.commanderByBlock = { a: "a:1" };
    const weatherValues = { temperature: "20", windFrom: "2", windTo: "4", gustFrom: "5", gustTo: "7", cloudCover: "10", cloudBase: "2000", precipitation: "0" };
    value.flightPlanByBlock = { a: crewFlightData({ ...value.flightPlanByBlock!.a,
      boardNumber: "тест-002", weatherValues, routePoints: ["пункт а", "Пункт Б"], areaPoints: ["район а", "Район Б"],
      altitudeFrom: "800", altitudeTo: "1100", dayUavCount: "2", nightUavCount: "1",
      vehicleModel: "Тестове авто", vehiclePlate: "тест-0001", support: "ЦЬОГО ПОЛЯ НЕМАЄ У ШАБЛОНІ", startTime: "05:00", endTime: "21:00" }) };
    const before = JSON.stringify(value);
    expect(projectFlightPlan(value).rows[0].cells).toEqual([
      "1", "1 РУБАК", "ТЕСТОВИЙ SHARK ТЕСТ-002", "ТЕСТОВИЙ ЕКІПАЖ\n(ТЕСТОВА ПОЗИЦІЯ)", "СЕКТОР-1",
      "серж. ТЕСТЕНКО І.П. (ТЕСТ-Б)",
      "гол. серж. ПРИКЛАДЕНКО А.О. (ТЕСТ-А)\nсерж. ТЕСТЕНКО І.П. (ТЕСТ-Б)",
      formatFlightWeather(weatherValues), "ПУНКТ А, ПУНКТ Б\n800-1100м", "РАЙОН А, РАЙОН Б",
      "Бойове чергування, розвідка противника та місцевості",
      "БпЛА денні - 2 шт\nБпЛА нічні - 1 шт\nТЕСТОВЕ АВТО\nТЕСТ-0001", "05:00", "21:00",
    ]);
    expect(JSON.stringify(value)).toBe(before);
    expect(flightPlanIssues(value)).toEqual([]);
  });
  it("retains unknown and already abbreviated ranks and names without inventing empty initials or duplicate task prefixes", () => {
    const value = source();
    Object.assign(value.data.peopleBySlot["a:0"], { rank: "невідоме звання", fullName: "Тестенко І.П." });
    value.flightPlanByBlock!.a.task = "Бойове чергування, ураження противника";
    let cells = projectFlightPlan(value).rows[0].cells;
    expect(cells[5]).toBe("невідоме звання ТЕСТЕНКО І.П. (A)");
    expect(cells[10]).toBe("Бойове чергування, ураження противника");
    Object.assign(value.data.peopleBySlot["a:0"], { rank: "ст. сол.", fullName: "Тестенко" });
    cells = projectFlightPlan(value).rows[0].cells;
    expect(cells[5]).toBe("ст. сол. ТЕСТЕНКО (A)");
  });
  it("includes рядовий in flight-plan personnel without changing the stored rank", () => {
    const value = source();
    value.data.peopleBySlot["a:0"].rank = "рядовий";
    const cells = projectFlightPlan(value).rows[0].cells;
    expect(cells[5]).toBe("ряд. ТЕСТ A. (A)");
    expect(value.data.peopleBySlot["a:0"].rank).toBe("рядовий");
    expect(flightPlanIssues(value)).toEqual([]);
  });
  it("sorts the displayed crew by rank and name while keeping the selected commander and the BCS slot order unchanged", () => {
    const value = source();
    const block = { ...value.data.blocks[0], slots: 5 };
    value.data = normalizeEditorData([block], {
      "a:0": { ...emptyPerson("a"), rank: "старший солдат", fullName: "АЛЬФА Андрій Прикладович", callsign: "ТЕСТ-0" },
      "a:1": { ...emptyPerson("a"), rank: "серж.", fullName: "БЕТА Богдан Прикладович", callsign: "ТЕСТ-1" },
      "a:2": { ...emptyPerson("a"), rank: "головний сержант", fullName: "ГАММА Григорій Прикладович", callsign: "ТЕСТ-2" },
      "a:3": { ...emptyPerson("a"), rank: "сержант", fullName: "АЛЬФА Артем Прикладович", callsign: "ТЕСТ-3" },
      "a:4": { ...emptyPerson("a"), rank: "особливе звання", fullName: "ААА Андрій Прикладович", callsign: "ТЕСТ-4" },
    });
    value.commanderByBlock = { a: "a:1" };
    const before = JSON.stringify(value.data);
    const row = projectFlightPlan(value).rows[0].cells;
    expect(row[5]).toBe("серж. БЕТА Б.П. (ТЕСТ-1)");
    expect(row[6].split("\n")).toEqual([
      "гол. серж. ГАММА Г.П. (ТЕСТ-2)",
      "серж. АЛЬФА А.П. (ТЕСТ-3)",
      "серж. БЕТА Б.П. (ТЕСТ-1)",
      "ст. сол. АЛЬФА А.П. (ТЕСТ-0)",
      "особливе звання ААА А.П. (ТЕСТ-4)",
    ]);
    expect(JSON.stringify(value.data)).toBe(before);
    expect(projectFlightPlan(value).rows[0].cells).toEqual(row);
  });
});
