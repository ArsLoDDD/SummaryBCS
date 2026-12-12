import { describe, expect, it } from "vitest";
import { splitClockRange } from "./timeIntervals";

describe("splitClockRange", () => {
  it("treats 00:00–23:59 as a full day and keeps its final minute", () => {
    const four = splitClockRange("00:00", "23:59", 4);
    expect(four.map(({ start, end }) => [start, end])).toEqual([
      ["00:00", "06:00"], ["06:00", "12:00"], ["12:00", "18:00"], ["18:00", "23:59"],
    ]);
    expect(four.every(({ startDay, endDay }) => startDay === 0 && endDay === 0)).toBe(true);
    const eight = splitClockRange("00:00", "23:59", 8);
    expect(eight.map(({ start }) => start)).toEqual(["00:00", "03:00", "06:00", "09:00", "12:00", "15:00", "18:00", "21:00"]);
    expect(eight.at(-1)?.end).toBe("23:59");
  });

  it("uses ordinary end boundaries for partial days", () => {
    expect(splitClockRange("23:55", "23:59", 2)).toEqual([
      { start: "23:55", end: "23:57", startDay: 0, endDay: 0 },
      { start: "23:57", end: "23:59", startDay: 0, endDay: 0 },
    ]);
    expect(splitClockRange("12:00", "12:01", 1)).toEqual([
      { start: "12:00", end: "12:01", startDay: 0, endDay: 0 },
    ]);
  });

  it("tracks the next day both within and at interval boundaries", () => {
    expect(splitClockRange("22:00", "04:00", 2)).toEqual([
      { start: "22:00", end: "01:00", startDay: 0, endDay: 1 },
      { start: "01:00", end: "04:00", startDay: 1, endDay: 1 },
    ]);
    expect(splitClockRange("23:59", "00:01", 2)).toEqual([
      { start: "23:59", end: "00:00", startDay: 0, endDay: 1 },
      { start: "00:00", end: "00:01", startDay: 1, endDay: 1 },
    ]);
  });

  it("shares remainder minutes deterministically and leaves no gaps", () => {
    const result = splitClockRange("09:00", "09:13", 5);
    expect(result).toEqual(splitClockRange("09:00", "09:13", 5));
    expect(result.map(({ start, end }) => [start, end])).toEqual([
      ["09:00", "09:02"], ["09:02", "09:05"], ["09:05", "09:07"], ["09:07", "09:10"], ["09:10", "09:13"],
    ]);
  });

  it("rejects invalid clock values and identical boundaries", () => {
    for (const invalid of ["", "9:00", "09:0", "09:60", "24:00", "09:00 ", "12:00:30"]) {
      expect(() => splitClockRange(invalid, "10:10", 1)).toThrow("ГГ:ХХ");
      expect(() => splitClockRange("10:10", invalid, 1)).toThrow("ГГ:ХХ");
    }
    expect(() => splitClockRange("00:00", "00:00", 1)).toThrow("відрізнятися");
  });

  it("rejects invalid counts before allocating memory", () => {
    for (const invalid of [0, -1, 1.5, NaN, Infinity, Number.MAX_VALUE]) {
      expect(() => splitClockRange("12:00", "13:00", invalid)).toThrow("кількість");
    }
    expect(() => splitClockRange("23:59", "00:01", 3)).toThrow("хвилина");
    expect(() => splitClockRange("00:00", "23:59", 1441)).toThrow("хвилина");
  });
});
