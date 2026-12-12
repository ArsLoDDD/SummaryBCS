import { describe, expect, it, vi } from "vitest";
import { attendanceRows, attendanceText, defaultHours, hoursError, validHours } from "./attendanceHours";
import {
  changeNameFormat, fieldMarker, fillDocumentText, missingFields, personRequirements, restoreDocumentFill,
} from "./documentTextFields";

const day = defaultHours("2026-12-31");
const twice = { ...day, repeats: 2 };
const people = ["Яна", "Алла", "Ліда", "Олег"].map((name, index) => ({
  id: "sample-" + index, name, rank: "Ранг " + (index + 1), job: "Редактор",
}));
const pattern = fieldMarker("hoursName");
const limit = 4000;

describe("attendance intervals", () => {
  it("starts on today's date in Kyiv even while UTC is still on the previous day", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-31T22:30:00Z"));
      const expected = { start: "00:00", end: "23:59", repeats: 1, date: "2027-01-01" };
      expect(defaultHours()).toEqual(expected);
      expect(fillDocumentText({ pattern }, limit).fill?.times).toEqual(expected);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives four entries six hours each in selection order", () => {
    const rows = attendanceRows(day, 4);
    expect(rows.map(({ index, start, end }) => [index, start, end])).toEqual([
      [0, "00:00", "06:00"], [1, "06:00", "12:00"], [2, "12:00", "18:00"], [3, "18:00", "23:59"],
    ]);
    expect(rows.every(({ startDate, endDate }) => startDate === "31.12.2026" && endDate === "31.12.2026")).toBe(true);
    const value = fillDocumentText({ people, pattern, times: day }, limit);
    expect(value.text.split(";\n").map((line) => line.split(" – ")[0])).toEqual(["Яна", "Алла", "Ліда", "Олег"]);
  });

  it("cycles through all four entries before round two and groups both intervals in one line", () => {
    const rows = attendanceRows(twice, 4);
    expect(rows.map(({ index }) => index)).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);
    expect(rows.map(({ start }) => start)).toEqual(["00:00", "03:00", "06:00", "09:00", "12:00", "15:00", "18:00", "21:00"]);
    const value = fillDocumentText({ people, pattern, times: twice }, limit);
    const lines = value.text.split(";\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("Яна – з 00:00 год 31.12.2026 по 03:00 год 31.12.2026, з 12:00 год 31.12.2026 по 15:00 год 31.12.2026");
    expect(lines[3]).toMatch(/^Олег – .*по 23:59 год 31\.12\.2026$/u);
    const changed = fillDocumentText({ ...value.fill!, people: [people[2], people[0]] }, limit);
    expect(changed.text).toMatch(/^Ліда – з 00:00 год 31\.12\.2026 по 06:00/u);
    expect(changed.text).not.toMatch(/Алла|Олег/u);
    expect(value.fill?.people).toEqual(people);
  });

  it("advances dates across New Year and handles a short range with odd minutes", () => {
    const night = { ...day, start: "23:58", end: "00:03" };
    expect(attendanceRows(night, 2)).toEqual([
      { index: 0, start: "23:58", end: "00:00", startDate: "31.12.2026", endDate: "01.01.2027" },
      { index: 1, start: "00:00", end: "00:03", startDate: "01.01.2027", endDate: "01.01.2027" },
    ]);
    expect(attendanceText(["А"], night)).toBe("А – з 23:58 год 31.12.2026 по 00:03 год 01.01.2027");
    expect(hoursError({ ...night, date: "2200-12-31" }, 2)).toContain("дату завершення");
  });

  it("does not create partial rows with missing names, ranks or job titles", () => {
    expect(attendanceRows(day, 0)).toEqual([]);
    expect(attendanceText(["А", ""], day)).toBe("");
    expect(missingFields({ pattern, times: day })).toContain("Чергування за ПІБ");
    expect(missingFields({ pattern, times: day, people: [{ ...people[0], name: "  " }] })).toContain("ПІБ");
    const ranked = changeNameFormat(pattern, "person");
    const full = changeNameFormat(ranked, "profile");
    expect(personRequirements(full)).toEqual({ minimum: 1, indexed: false, showRank: true, showJob: true });
    for (const [slot, row] of [[ranked, { ...people[1], rank: "" }], [full, { ...people[1], job: "" }]] as const) {
      const value = fillDocumentText({ pattern: slot, times: day, people: [people[0], row] }, limit);
      expect(value.text).toBe(slot);
      expect(missingFields(value.fill!)).not.toEqual([]);
    }
  });

  it("round-trips selected hours, format and individual labels without depending on the current date", () => {
    const settings = { ...twice };
    const value = fillDocumentText({
      pattern: changeNameFormat(pattern, "profile"), times: settings,
      people: [people[2], { ...people[1], attachedFrom: "Інша редакція" }],
    }, limit);
    settings.date = "2027-01-15";
    expect(value.fill?.times?.date).toBe(day.date);
    expect(value.text).toMatch(/^Редактор, Ранг 3 Ліда – /u);
    expect(value.text).toContain("Редактор, Ранг 2 Алла (Інша редакція) – ");
    const copy = restoreDocumentFill(JSON.parse(JSON.stringify(value.fill)), value.text, limit);
    expect(copy).toEqual(value.fill);
    expect(missingFields(copy)).toEqual([]);
    expect(fillDocumentText(copy, limit)).toEqual(value);
    expect(fillDocumentText({ ...copy, pattern: fieldMarker("names") }, limit).fill).not.toHaveProperty("times");
  });

  it("rejects corrupt times, inconsistent text and intervals shorter than a minute", () => {
    const value = fillDocumentText({ pattern, people, times: day }, limit);
    for (const bad of [null, [], {}, { ...day, repeats: 0 }, { ...day, repeats: 1.5 },
      { ...day, date: "2026-02-29" }, { ...day, start: "24:00" }, { ...day, end: "" }, { ...day, extra: true }]) {
      expect(validHours(bad)).toBe(false);
      expect(() => restoreDocumentFill({ ...value.fill, times: bad }, value.text, limit)).toThrow();
    }
    expect(() => restoreDocumentFill({ ...value.fill, times: twice }, value.text, limit)).toThrow();
    expect(hoursError({ ...day, end: "00:00" }, 1)).toContain("відрізнятися");
    const short = { ...twice, end: "00:07" };
    const issue = hoursError(short, people.length);
    expect(issue).toContain("хвилин");
    expect(missingFields({ pattern, people, times: short })).toContain(issue);
    expect(attendanceText(people.map(({ name }) => name), short)).toBe("");
  });
});
