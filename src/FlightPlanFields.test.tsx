import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CrewFlightFields } from "./CrewFlightFields";
import { FlightPointList } from "./FlightPointList";
import { FlightWeatherFields } from "./FlightWeatherFields";
import { crewFlightData } from "./flightPlan";
import { emptyFlightWeather } from "./flightWeather";

// These are static server-render checks, not hydration tests.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useLayoutEffect: actual.useEffect };
});

describe("flight plan data fields", () => {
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
