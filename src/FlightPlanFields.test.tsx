import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CrewFlightFields } from "./CrewFlightFields";
import { FlightPointList } from "./FlightPointList";
import { FlightWeatherFields } from "./FlightWeatherFields";
import { crewFlightData } from "./flightPlan";
import { emptyFlightWeather } from "./flightWeather";

function findElement(node: ReactNode, label: string): ReactElement<{ onClick: () => void }> | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode; "aria-label"?: string }>(child)) continue;
    if (child.props["aria-label"] === label) return child as ReactElement<{ onClick: () => void }>;
    const found = findElement(child.props.children, label);
    if (found) return found;
  }
  return undefined;
}

// These are static server-render checks, not hydration tests.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useLayoutEffect: actual.useEffect };
});

describe("flight plan data fields", () => {
  it("keeps the simple existing single-aircraft editor until additional aircraft are requested", () => {
    const value = crewFlightData({ boardNumber: "legacy-001" });
    const markup = renderToStaticMarkup(createElement(CrewFlightFields, {
      value, aircraftName: "Legacy Model", onChange: () => undefined, sectorValue: "", sectorOptions: [], onSectorChange: () => undefined,
    }));
    expect(markup).toContain("БпАК: Legacy Model");
    expect(markup).toContain('value="legacy-001"');
    expect(markup).toContain("Додати ще БпАК");
    expect(markup).not.toContain("Серійні номери БпАК 1");
    expect(value.aircraft).toBeUndefined();
  });
  it("renders free-form multiple aircraft names and reuses the point list for optional serial numbers", () => {
    const value = crewFlightData({ aircraft: [
      { id: "night", name: "ПУПКА AIR (ніч)", serialNumbers: ["2EA59613", "2EA59612"] },
      { id: "day", name: "ПУПКА AIR (день)", serialNumbers: [] },
    ] });
    const markup = renderToStaticMarkup(createElement(CrewFlightFields, {
      value, onChange: () => undefined, sectorValue: "", sectorOptions: [], onSectorChange: () => undefined,
    }));
    expect(markup).toContain('aria-label="Назва БпАК 1"');
    expect(markup).toContain('value="ПУПКА AIR (ніч)"');
    expect(markup).toContain('aria-label="Серійні номери БпАК 1: номер 2"');
    expect(markup).toContain('placeholder="Серійний номер"');
    expect(markup).toContain('value="2EA59612"');
    expect(markup).toContain('aria-label="Прибрати БпАК 2 із плану"');
    expect(markup).toContain("Кількість БпЛА — день");
    expect(markup).toContain("Кількість БпЛА — ніч");
    expect(markup).not.toContain("Період БпАК");
    expect(markup).not.toContain("<textarea");
  });
  it("can remove all explicitly listed aircraft without restoring the legacy board or losing unrelated values", () => {
    const change = vi.fn();
    const value = crewFlightData({ boardNumber: "legacy-001", dayUavCount: "7", aircraft: [{ id: "one", name: "Custom Model", serialNumbers: ["serial"] }] });
    const node = CrewFlightFields({ value, onChange: change, sectorValue: "", sectorOptions: [], onSectorChange: () => undefined });
    findElement(node, "Прибрати БпАК 1 із плану")!.props.onClick();
    expect(change).toHaveBeenCalledWith({ ...value, aircraft: [] });
    expect(change.mock.calls[0][0].dayUavCount).toBe("7");
    expect(change.mock.calls[0][0].boardNumber).toBe("legacy-001");
    expect(value.aircraft).toHaveLength(1);
  });
  it("uses the new task in the same custom dropdown", () => {
    const markup = renderToStaticMarkup(createElement(CrewFlightFields, {
      value: crewFlightData({ task: "Знищення ворожих повітряних цілей" }), onChange: () => undefined,
      sectorValue: "", sectorOptions: [], onSectorChange: () => undefined,
    }));
    expect(markup).toContain("Знищення ворожих повітряних цілей");
    expect(markup).toContain('aria-haspopup="listbox"');
  });
  it("prefills the existing aircraft when adding an optional second one and preserves independent counts", () => {
    const change = vi.fn();
    const value = crewFlightData({ boardNumber: "old-001", dayUavCount: "7", nightUavCount: "3" });
    const node = CrewFlightFields({ value, aircraftName: "Existing Model", onChange: change, sectorValue: "", sectorOptions: [], onSectorChange: () => undefined });
    findElement(node, "Додати ще БпАК")!.props.onClick();
    expect(change).toHaveBeenCalledOnce();
    const next = change.mock.calls[0][0];
    expect(next.aircraft).toHaveLength(2);
    expect(next.aircraft[0]).toMatchObject({ name: "Existing Model", serialNumbers: ["old-001"] });
    expect(next.aircraft[1]).toMatchObject({ name: "", serialNumbers: [] });
    expect(next.aircraft[0].id).not.toBe(next.aircraft[1].id);
    expect(next.dayUavCount).toBe("7");
    expect(next.nightUavCount).toBe("3");
    expect(value.aircraft).toBeUndefined();
  });
  it("renders the same eight numeric weather fields and a fixed forecast preview", () => {
    const value = { ...emptyFlightWeather(), temperature: "0", windFrom: "2", windTo: "4", gustFrom: "5", gustTo: "7", cloudCover: "10", cloudBase: "2000", precipitation: "0" };
    const markup = renderToStaticMarkup(createElement(FlightWeatherFields, { value, onChange: () => undefined }));
    expect(markup.match(/type="number"/g)).toHaveLength(8);
    expect(markup).toContain("UAV Forecast 0");
    expect(markup).toContain("вітер від 2 до 4 м/с");
    expect(markup).toContain("Хмарність 10 % 2000 м");
    expect(markup).toContain('value="0"');
    expect(markup).not.toContain("<textarea");
  });

  it("uses the shared sector selector and separate aircraft, vehicle, route and area fields", () => {
    const value = crewFlightData();
    const markup = renderToStaticMarkup(createElement(CrewFlightFields, {
      value, onChange: () => undefined, sectorValue: "СЕКТОР А",
      sectorOptions: [{ value: "СЕКТОР А", label: "СЕКТОР А" }], onSectorChange: () => undefined,
    }));
    expect(markup).toContain('aria-haspopup="listbox"');
    expect(markup).toContain("СЕКТОР А");
    expect(markup).toContain("Кількість БпЛА — день");
    expect(markup).toContain("Кількість БпЛА — ніч");
    expect(markup).toContain("Номерний знак автомобіля");
    expect(markup).toContain('aria-label="Маршрут: пункт 1"');
    expect(markup).toContain('aria-label="Район виконання завдання: пункт 1"');
    expect(markup).not.toContain('type="submit"');
    expect(markup).not.toContain("Інше озброєння та техніка забезпечення");
    expect(markup).not.toContain("<textarea");
  });

  it("keeps unparsed legacy weather visible until the user replaces it", () => {
    const value = crewFlightData({ weather: "Попередній вільний текст погоди" });
    const markup = renderToStaticMarkup(createElement(CrewFlightFields, {
      value, onChange: () => undefined, sectorValue: "", sectorOptions: [], onSectorChange: () => undefined,
    }));
    expect(markup).toContain("Попередній вільний текст погоди");
    expect(markup).toContain("Він зберігається");
    expect(value.weather).toBe("Попередній вільний текст погоди");
  });

  it("appends a visible second point when adding to the initial empty row", () => {
    const change = vi.fn();
    const node = FlightPointList({ label: "Маршрут", value: [], onChange: change });
    const heading = node.props.children[0] as ReactElement<{ children: ReactElement<{ onClick: () => void }>[] }>;
    heading.props.children[1].props.onClick();
    expect(change).toHaveBeenCalledWith(["", ""]);
  });
});
