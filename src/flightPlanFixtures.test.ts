import { describe, expect, it } from "vitest";
import { fillFlightPlanTestData, type FlightPlanTestSnapshot } from "./flightPlanFixtures";
import { editorPersonnelRows, normalizeEditorData } from "./bcsEditorData";
import { crewFlightData, flightPlanIssues, projectFlightPlan } from "./flightPlan";
import { createDefaultCompanyBlocks, emptyPerson, personKey } from "./structure";

function blank(): FlightPlanTestSnapshot {
  return {
    unitName: "", reportDate: "2026-12-08",
    data: normalizeEditorData(createDefaultCompanyBlocks(), {}),
    commanderByBlock: {}, flightPlanByBlock: {},
  };
}

describe("explicit flight-plan test data", () => {
  it("fills every existing slot and crew so the plan can be exported without mutating the input", () => {
    const input = blank(); const before = JSON.stringify(input);
    const result = fillFlightPlanTestData(input);
    expect(JSON.stringify(input)).toBe(before);
    expect(result.data.blocks.map((block) => [block.id, block.status, block.slots])).toEqual(input.data.blocks.map((block) => [block.id, block.status, block.slots]));
    expect(editorPersonnelRows(result.data).every((row) => row.person.fullName && row.person.rank && row.person.location && row.person.callsign)).toBe(true);
    expect(flightPlanIssues(result)).toEqual([]);
    expect(projectFlightPlan(result).rows).toHaveLength(6);
    expect(projectFlightPlan(result).rows[0].cells[7]).toContain("UAV Forecast");
    expect(projectFlightPlan(result).rows[1].cells[11]).not.toContain("БпЛА нічні");
    expect(Object.values(result.flightPlanByBlock).every((flight) => flight.support === "")).toBe(true);
    expect(result.unitName).toBe("ТЕСТОВА РОТА");
    expect(result.reportDate).toBe(input.reportDate);
    expect(result.data.blocks[0].workSector).toBe(result.data.positions.find((position) => position.id === result.data.positionByBlock[result.data.blocks[0].id])?.workSector);
  });

  it("is idempotent and never creates extra roster blocks, slots or duplicate positions", () => {
    const first = fillFlightPlanTestData(blank());
    const second = fillFlightPlanTestData(first);
    expect(second).toEqual(first);
    expect(second.data.blocks).toHaveLength(10);
    expect(second.data.positions).toHaveLength(6);
  });

  it("retains user-entered personal details, crew data, forecast prose, selection and valid commander", () => {
    const input = blank(); const block = input.data.blocks[0]; const key = personKey(block.id, 0);
    input.unitName = "ІСНУЮЧА РОТА";
    block.slots = 2; block.name = "ІСНУЮЧИЙ ЕКІПАЖ"; block.uavName = "Існуючий БпАК";
    block.status = "Не активний";
    input.data.peopleBySlot[key] = { ...emptyPerson(block.id), fullName: "ІСНУЮЧИЙ Іван Петрович", rank: "капітан", callsign: "Існуючий", phone: "0000000000", position: "Існуюча посада", location: "ВІДП", note: "Зберегти" };
    input.commanderByBlock[block.id] = key;
    input.flightPlanByBlock = { [block.id]: { ...crewFlightData(), included: false, weather: "Раніше введений прогноз без шаблону", route: "Існуючий пункт", area: "Існуючий район", support: "Особливе забезпечення", altitudeFrom: "450", altitudeTo: "", startTime: "12:30", dayUavCount: "0", vehicleModel: "Існуюче авто", vehiclePlate: "ІСН-001" } };
    const result = fillFlightPlanTestData(input);
    expect(result.unitName).toBe("ІСНУЮЧА РОТА");
    expect(result.data.peopleBySlot[key]).toEqual(input.data.peopleBySlot[key]);
    expect(result.data.blocks[0].name).toBe("ІСНУЮЧИЙ ЕКІПАЖ");
    expect(result.data.blocks[0].status).toBe("Не активний");
    expect(result.commanderByBlock[block.id]).toBe(key);
    expect(result.flightPlanByBlock[block.id]).toMatchObject({ included: false, weather: "Раніше введений прогноз без шаблону", route: "Існуючий пункт", area: "Існуючий район", support: "Особливе забезпечення", altitudeFrom: "450", altitudeTo: "450", startTime: "12:30", dayUavCount: "0", vehicleModel: "Існуюче авто", vehiclePlate: "ІСН-001" });
    expect(fillFlightPlanTestData(result)).toEqual(result);
  });

  it("retains shared position links and existing values while completing their empty fields once", () => {
    const input = blank(); const [a, b] = input.data.blocks;
    input.data.positions = [{ id: "shared", name: "ІСНУЮЧА ПОЗИЦІЯ", bro: "", workSector: "ІСНУЮЧИЙ СЕКТОР" }];
    input.data.positionByBlock = { [a.id]: "shared", [b.id]: "shared" };
    const result = fillFlightPlanTestData(input);
    expect(result.data.positionByBlock[a.id]).toBe("shared");
    expect(result.data.positionByBlock[b.id]).toBe("shared");
    expect(result.data.blocks[0].positionName).toBe("ІСНУЮЧА ПОЗИЦІЯ");
    expect(result.data.blocks[1].workSector).toBe("ІСНУЮЧИЙ СЕКТОР");
    expect(result.data.positions.filter((position) => position.id === "shared")).toHaveLength(1);
    expect(fillFlightPlanTestData(result)).toEqual(result);
  });

  it("completes a partially entered structured forecast without replacing its existing zero and negative values", () => {
    const input = blank(); const block = input.data.blocks[0];
    const forecast = crewFlightData();
    forecast.weatherValues = { ...forecast.weatherValues, temperature: "-5", windFrom: "0", gustFrom: "12" };
    forecast.weather = "Згідно прогнозу UAV Forecast -5 С, вітер від 0 до — м/с";
    input.flightPlanByBlock = { [block.id]: forecast };
    const result = fillFlightPlanTestData(input);
    expect(result.flightPlanByBlock[block.id].weatherValues).toMatchObject({ temperature: "-5", windFrom: "0", windTo: "4", gustFrom: "12", gustTo: "12", precipitation: "0" });
    expect(flightPlanIssues(result)).toEqual([]);
    expect(fillFlightPlanTestData(result)).toEqual(result);
  });
});
