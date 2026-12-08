import { describe, expect, it } from "vitest";
import { emptyFlightWeather, flightWeatherIssues, formatFlightWeather, parseFlightWeather } from "./flightWeather";

function weather() {
  return { temperature: "20", windFrom: "2", windTo: "4", gustFrom: "5", gustTo: "7", cloudCover: "10", cloudBase: "2000", precipitation: "0" };
}

describe("structured flight weather", () => {
  it("uses the requested fixed template and round-trips all eight values including zero", () => {
    const values = weather();
    const text = "Згідно прогнозу UAV Forecast 20 С, вітер від 2 до 4 м/с, пориви від 5 до 7 м/с. Хмарність 10 % 2000 м. Вірогідність опадів 0 %";
    expect(formatFlightWeather(values)).toBe(text);
    expect(parseFlightWeather(text)).toEqual(values);
    expect(flightWeatherIssues(values)).toEqual([]);
  });
  it("migrates decimal/negative temperatures and accepts Latin Celsius without inventing forecasts", () => {
    const values = { ...weather(), temperature: "-2.5" };
    const text = formatFlightWeather(values).replace("-2.5 С", "-2,5 °C");
    expect(parseFlightWeather(text)).toEqual(values);
    expect(parseFlightWeather("Хмарно, місцями дощ.")).toBeNull();
    expect(formatFlightWeather(emptyFlightWeather())).toBe("");
    expect(formatFlightWeather({ ...emptyFlightWeather(), temperature: "0" })).toContain("0 С");
    expect(flightWeatherIssues(emptyFlightWeather())).toEqual([]);
  });
  it("rejects invalid numbers, missing values, reversed ranges and percentages outside 0–100", () => {
    expect(flightWeatherIssues({ ...weather(), windFrom: "9" }).join()).toContain("вітер «від»");
    expect(flightWeatherIssues({ ...weather(), gustTo: "1" }).join()).toContain("пориви «від»");
    expect(flightWeatherIssues({ ...weather(), cloudCover: "101" }).join()).toContain("хмарність");
    expect(flightWeatherIssues({ ...weather(), precipitation: "-1" }).join()).toContain("опадів");
    expect(flightWeatherIssues({ ...weather(), cloudBase: "-1" }).join()).toContain("висота хмар");
    expect(flightWeatherIssues({ ...weather(), windTo: "NaN" }).join()).toContain("вітер до");
    expect(flightWeatherIssues({ ...emptyFlightWeather(), temperature: "0" }).join()).toContain("вітер від");
    expect(flightWeatherIssues({ ...weather(), temperature: "-20", windFrom: "0", cloudCover: "100", precipitation: "100" })).toEqual([]);
  });
});
