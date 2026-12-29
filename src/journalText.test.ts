import { describe, expect, it } from "vitest";
import { journalText } from "./journalText";
import { buildPbdStructured, createPbdCrew, createPbdMember, createPbdStrip, emptyPbdStructured } from "./pbdStructured";

const morning = { date: "2027-01-01", from: "00:00", to: "18:00" };
const evening = { ...morning, from: "18:01", to: "23:59" };
const previous = "з 18:01 год 31.12.2026 по 18:00 год 01.01.2027";
const next = "з 18:01 год 01.01.2027 по 18:00 год 02.01.2027";
const late = "з 18:01 год 31.12.2026 по 23:59 год 31.12.2026";
const strip = "У межах смуги оборони «Приклад»:";
const crew = "Зі стартової позиції «Тест» екіпажем «Зразок» виконується бойове чергування у складі:";
const operations = (lines: string[], window = morning) => journalText(lines.join("\r\n"), window, "flight_operations");

describe("journalText", () => {
  it("clips one or more periods and drops an unrelated shift without leaving a name", () => {
    const text = [
      "-Перший в періоди " + late + "; із 23:50 год. 31.12.2026 року до 04:30 год 01.01.2027 року;",
      "-Другий в період " + late + ";",
      "-Третій в період з 18:00 год 01.01.2027 по 18:00 год 01.01.2027;",
    ].join("\n");
    expect(journalText(text, morning, "command_duties")).toEqual({
      text: "-Перший в період з 00:00 год 01.01.2027 по 04:30 год 01.01.2027;\n-Третій в період з 18:00 год 01.01.2027 по 18:00 год 01.01.2027;",
      flights: undefined, review: [],
    });
    expect(journalText("-Ім’я – " + next + ";", evening, "guard_duties").text)
      .toBe("-Ім’я – з 18:01 год 01.01.2027 по 23:59 год 01.01.2027;");
  });

  it("keeps timestamps on the correct side of midnight and of 18:00, preserving order references", () => {
    const lines = ["-23:59 год 31.12.2026 запізно.", "00:00 год 01.01.2027 згідно з БР від 31.12.2026",
      "01.01.2027 о 18:00 год подія", "18:01 год 01.01.2027 року вечір", "01.01.2027 о 23:59", "00:00 год 02.01.2027 завтра"];
    expect(operations(lines).text).toBe(lines.slice(1, 3).join("\n"));
    expect(operations(lines, evening).text).toBe(lines.slice(3, 5).join("\n"));
    expect(journalText("31.12.2026 раніше\n01.01.2027 подія", morning, "enemy_actions").text).toBe("01.01.2027 подія");
    expect(journalText("08:00 ранкова\n21:30 вечірня", evening, "enemy_actions").text).toBe("21:30 вечірня");
  });

  it("only emits strip and crew declarations with matched attendance or flights", () => {
    const report = [strip, crew, "-Спостерігач – " + late + ";", "В період " + previous + " вильоти не здійснювалися.",
      "У межах смуги оборони «Нова»:", crew.replace("Зразок", "Інший"),
      "-Другий – " + previous + ";", "-Третій – " + late + ";", "В період " + previous +
      " здійснено вильоти у кількості 3: 31.12.2026 о 22:15 год, 01.01.2027 о 00:00 год, 01.01.2027 о 18:00 год."];
    const period = "з 00:00 год 01.01.2027 по 18:00 год 01.01.2027";
    expect(operations(report)).toEqual({
      text: [report[4], report[5], "-Другий – " + period + ";", "В період " + period +
        " здійснено вильоти у кількості 2: 01.01.2027 о 00:00 год, 01.01.2027 о 18:00 год."].join("\n"),
      flights: 2, review: [],
    });
  });

  it("recomputes the next report’s flight total and confirms a zero only for a complete list", () => {
    const result = "В період " + next + " здійснено вильоти у кількості 1: 02.01.2027 о 00:01 год.";
    const lines = [strip, crew, "-Другий – " + next + ";", result];
    const zero = operations(lines, evening);
    expect(zero.flights).toBe(0);
    expect(zero.text).toContain("вильоти не здійснювалися.");
    expect(zero.text).not.toContain("02.01.");
    const yes = operations([...lines, crew, "-Інший – " + next + ";", result.replace("02.01.2027 о 00:01", "01.01.2027 о 23:59")], evening);
    expect(yes.flights).toBe(1);
    expect(yes.text).toContain("01.01.2027 о 23:59");
    expect(yes.text.split(strip)).toHaveLength(2);
  });

  it("keeps malformed flight lists, bad dates and ambiguous periods available for manual review", () => {
    const bad = "В період " + previous + " здійснено вильоти у кількості 2: 01.01.2027 о 10:00 год.";
    const result = operations([strip, crew, "-Другий – " + previous + ";", bad]);
    expect(result.flights).toBeUndefined();
    expect(result.text).not.toContain("кількості");
    expect(result.review.join(" ")).toContain(bad);
    const lines = ["08:55 год 32.12.2026 подія", "з 12:15 год 01.01.2027 по 11:00 год 01.01.2027", "25:30 помилка"];
    expect(operations(lines)).toEqual({ text: "", flights: undefined, review: lines });
  });

  it("keeps undated descriptive text only from the first report", () => {
    const line = "Змін не відбулося.";
    expect(journalText(line, morning, "composition_changes")).toEqual({ text: line, review: [], flights: undefined });
    expect(journalText(line, evening, "composition_changes")).toEqual({ text: "", review: [line], flights: undefined });
  });

  it("keeps participants with their event, including nested periods", () => {
    const lines = ["23:59 год 31.12.2026 прибули військовослужбовці:", "солдат Перший;", "солдат Другий.",
      "01:15 год 01.01.2027 приступили до робіт військовослужбовці:", "солдат Третій:", "-в період " + previous + " виконував завдання;"];
    expect(operations(lines).text).toBe([lines[3], lines[4], "-в період з 00:00 год 01.01.2027 по 18:00 год 01.01.2027 виконував завдання;"].join("\n"));
    expect(operations(["23:15 год 01.01.2027 прибули військовослужбовці:", "солдат Перший;"], evening).text).toContain("Перший");
  });

  it("handles actual Word paragraphs produced by the structured editor", () => {
    const structured = emptyPbdStructured();
    structured.modes = { flight_operations: "structured" };
    const person = { id: "a", rank: "солдат", fullName: "ТЕСТЕНКО Макет", unitName: "Група А", position: "", callsign: "" };
    const date = morning.date;
    structured.strips.push({ ...createPbdStrip(), name: "Макет", crews: [
      { ...createPbdCrew(person.unitName), crewName: "Тест", members: [createPbdMember(person, date)], flightState: "recorded",
        flights: [{ id: "a", date: "2026-12-31", time: "23:59" }, { id: "b", date, time: "08:45" }] },
    ] });
    const rows = buildPbdStructured(structured, date, {}).blocks.flight_operations!;
    const result = operations(rows.map((row) => row.text));
    expect(result.review).toEqual([]);
    expect(result.flights).toBe(1);
    expect(result.text).toContain("ТЕСТЕНКО Макет");
    expect(result.text).toContain("01.01.2027 о 08:45 год");
    expect(result.text).not.toContain("31.12.2026");
  });

  it("never attributes a whole period's counts to one date", () => {
    const totals = ["Усього 8 вильотів.", "В період " + previous + " здійснювалися 6 разів.", "вильоти не здійснювалися."];
    expect(operations(totals)).toEqual({ text: "", review: totals, flights: undefined });
    expect(journalText("Витрачено 10 шт.", morning, "ammunition_expenses").review).toEqual(["Витрачено 10 шт."]);
    expect(journalText("08:30 год 01.01.2027 витрачено 10 шт.", morning, "ammunition_expenses").text).toContain("10 шт.");
  });

  it("does not attach an unrelated event to a filtered crew's strip", () => {
    const event = "01.01.2027 11:15 перевірка.";
    expect(operations([strip, crew, "-Перший – " + late + ";", "В період " + previous + " вильоти не здійснювалися.", event]).text).toBe(event);
  });

  it("keeps unclear fragments for review without assigning a date by their clock alone", () => {
    const text = ["31.12.2026, о 08:00 год подія", "Невідома подія", "2026-12-31 11:15 подія"];
    expect(operations(text)).toEqual({ text: "", flights: undefined, review: text });
    const dated = "з 01:00 год 01.01.2027 по 02:00 год 01.01.2027 витрачено 4 шт.";
    expect(journalText(dated, morning, "ammunition_expenses").text).toEqual(dated);
  });
});
