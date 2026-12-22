import { describe, expect, it } from "vitest";
import { currentLaunchReport, parseLaunchReport } from "./launchReport";
import { changeSources, newPbdSummary, summaryDocument, type SummarySource } from "./pbdSummaryModel";
import template from "./pbdTemplate.json";

const title = "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ №123/ДСК командира 10 РУБАК 000 ББпС, КСП — Тест 18:00 год 22.12.2026.";
const activity = template.paragraphs.find((s) => s.startsWith("3.3."))!;
const end = template.paragraphs.find((s) => s.startsWith("3.4."))!;
const ledger = template.paragraphs.find((s) => s.startsWith("ВИТРАТИ "))!;
const summaryMark = "Форма №5.18/КЦ";
const units = ["10 РУБАК", "11 РУБАК"];
const event = "1) 00:23 (22.12.2026), ТИП-БПЛА-ТЕСТ-001: «БПЛА-ТЕСТ-001» з аналоговою денною камерою, s/n: SN-001;";
const prior = event.replace("00:23 (22.", "23:59 (21.").replace("SN-001", "SN-002");
const bk = "б\\к: БК-ТЕСТ-001: 1200г.";
const expense = "БК-ТЕСТ-001 — 1 шт.";
const parse = (paragraphs: string[], known?: string[]) =>
  parseLaunchReport({ paragraphs, fileName: "Інший день 31.12.2026.docx", fingerprint: "test" }, known);
const company = (lines: string[], expenses = ["Відсутні."]) => parse([title, activity, ...lines, end, ledger, ...expenses]);
const summary = (lines: string[]) => parse([summaryMark, title, activity, ...lines, end, ledger, "Відсутні."], units);

describe("Launch register from company reports", () => {
  it("keeps report and actual dates separate, including a change of year", () => {
    const next = title.replace("22.12.2026", "01.01.2027");
    const report = parse([next, activity, prior.replace("21.12.2026", "31.12.2026"), event.replace("22.12.2026", "01.01.2027"), end, ledger, "Відсутні."]);
    expect(report).toMatchObject({ number: "123/ДСК", date: "2027-01-01", fingerprint: "test", reviewed: false, warnings: [] });
    expect(report.entries).toMatchObject([
      { unit: units[0], date: "2026-12-31", time: "23:59", serial: "SN-002", line: 3, excluded: false },
      { unit: units[0], date: "2027-01-01", time: "00:23", serial: "SN-001", line: 4, excluded: false },
    ]);
  });

  it.each(["77-ДСК", "ТЕСТ-001", "012/ДСК", "82/8/955 дск", "123 / ДСК"])("uses the title number %s instead of a copy or footer number", (number) => {
    const head = title.replace("№123/ДСК", "№\u00a0" + number);
    const report = parse(["Прим. № 1", head, activity, event, end, ledger, "Відсутні.", "Надруковано № 395/ДСК"]);
    expect(report.number.replace(/\s/gu, "")).toBe(number.replace(/\s/gu, ""));
  });

  it("does not turn a missing report number into the unit, a date or copy number", () => {
    const parsed = parse(["Прим. № 1", title.replace("123/ДСК", "____"), activity, event, end, ledger]);
    expect(parsed.number).toBe("");
    expect(parsed.entries[0].unit).toBe(units[0]);
  });

  it("reads consecutive fragments with soft line breaks, preserves the source line and drops mass", () => {
    const first = event.split(" з аналоговою")[0].replace("00:23", "8:23");
    const lines = [first + "\r\nз аналоговою денною камерою,\ns/n: SN-001;", bk, "БК: БК-ТЕСТ-002 — 2 шт."];
    const parsed = company(lines, [expense, "БК-ТЕСТ-002 — 2 шт."]);
    expect(parsed.entries).toEqual([{
      unit: units[0], date: "2026-12-22", time: "08:23", name: "БПЛА-ТЕСТ-001",
      serial: "SN-001", ammunition: "БК-ТЕСТ-001; БК-ТЕСТ-002 — 2 шт.", line: 3, excluded: false,
    }]);
    expect(parsed.warnings).toEqual([]);
  });

  it("separates two distinct timed records on the same physical line", () => {
    expect(company([prior + " " + event]).entries).toMatchObject([
      { serial: "SN-002", line: 3, date: "2026-12-21" },
      { serial: "SN-001", line: 3, date: "2026-12-22" },
    ]);
  });

  it("retains duplicate serials for conflict detection and marks explicitly reusable entries excluded", () => {
    const parsed = company([event, event, prior.replace("ТИП-БПЛА-ТЕСТ-001", "Багаторазовий БпЛА")]);
    expect(parsed.entries).toMatchObject([
      { serial: "SN-001", excluded: false }, { serial: "SN-001", excluded: false }, { serial: "SN-002", excluded: true },
    ]);
  });

  it("does not borrow a report date or another row's serial to fill an incomplete entry", () => {
    const parsed = company([prior.replace(" (21.12.2026)", "").replace("s/n: SN-002;", ""), event]);
    expect(parsed.entries).toMatchObject([{ date: "", serial: "" }, { date: "2026-12-22", serial: "SN-001" }]);
  });

  it("ignores unrelated sections, staff schedules, headings and totals", () => {
    const parsed = parse([title, prior, activity, "На КСП 10 РУБАК залучені:", "Позмінне управління боєм здійснюють:",
      "З 00:00 по 06:00 — ТЕСТ.", "12:00 – 18:00 наступна зміна.", "БпЛА «ТЕСТ», s/n: SN-003.",
      "Усього здійснено 4 вильоти.", end, event, ledger, "Відсутні.", "8. ПРОБЛЕМНІ ПИТАННЯ:", prior]);
    expect(parsed.entries).toEqual([]);
    expect(parsed.warnings).toEqual([]);
  });

  it("compares only section 7 with the individual items in section 3.3", () => {
    const body = event + " " + bk;
    const last = ["8. ПРОБЛЕМНІ ПИТАННЯ:", expense];
    expect(parse([title, activity, body, end, ledger, expense, ...last]).warnings).toEqual([]);
    const report = parse([title, activity, body, end, ledger, expense.replace("1 шт.", "2 шт."), ...last]);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]).toMatch(/БК-ТЕСТ-001.*1 шт.*2 шт/u);
    expect(parse([title, activity, body, end, ...last]).warnings.join(" ")).toMatch(/пункту 7/u);
  });
});

describe("Launch register from battalion reports", () => {
  it("round-trips the actual summary template with separate unit headings and one expense list", () => {
    function source(unit: string, row: string): SummarySource {
      return { unit, date: "2026-12-22", fileName: unit + ".docx", path: unit, fingerprint: unit, warnings: [],
        sections: {
          "2.2": "Склад та бойовий порядок:\n" + unit + ":\nОпис.",
          "3.3": "В період з 18:01 год 21.12.2026 по 18:00 год 22.12.2026 " + unit + " 000 ББпС було проведено:\n" + row + " " + bk,
          "7": expense,
        } };
    }
    const state = changeSources(newPbdSummary(), [source(units[0], prior), source(units[1], event)]);
    state.header.number = "111/ДСК";
    const input = summaryDocument(state).lines.map(({ text }) => text);
    const report = parse(input);
    expect(report).toMatchObject({ number: "111/ДСК", date: "2026-12-22", warnings: [] });
    expect(report.entries).toMatchObject([
      { unit: units[0], serial: "SN-002", date: "2026-12-21", ammunition: "БК-ТЕСТ-001" },
      { unit: units[1], serial: "SN-001", date: "2026-12-22", ammunition: "БК-ТЕСТ-001" },
    ]);
  });

  it("recovers an unlabeled entry from a unique source, never from the ordering of reports", () => {
    const state = changeSources(newPbdSummary(), units.map((unit, i) => ({
      unit, date: "2026-12-22", fileName: unit + ".docx", path: unit, fingerprint: unit, warnings: [],
      sections: { "3.3": i ? event : prior, "7": "Відсутні." },
    })));
    state.overrides["3.3"] = event + "\n" + prior;
    const report = currentLaunchReport(state);
    expect(report.entries.map((e) => e.unit)).toEqual([units[1], units[0]]);
    state.sources[0].sections["3.3"] = event;
    expect(currentLaunchReport(state).entries[0].unit).toBe("");
  });

  it("warns about a different reporting period and keeps the event date", () => {
    const parsed = company([event.replace("22.12.", "19.12.")]);
    expect(parsed.entries[0].date).toBe("2026-12-19");
    expect(parsed.warnings.join(" ")).toContain("поза звітним періодом");
  });

  it("reads explicit crew ownership but never carries it across a strip boundary", () => {
    const parsed = summary(["Зі стартової позиції «ТЕСТ» екіпаж «ТЕСТ» 11 РУБАК 000 ББпС:", prior,
      "У межах смуги оборони 000 обр ТрО (БРО 1 б):", event]);
    expect(parsed.entries).toMatchObject([{ unit: units[1] }, { unit: "" }]);
  });

  it("accepts named units outside the numbered list and never guesses an owner", () => {
    const names = ["Група А", "Група Б"];
    const report = parse([summaryMark, title, activity, prior, "Група Б:", event, end, ledger, "Відсутні."], names);
    expect(report.entries).toMatchObject([{ unit: "" }, { unit: names[1] }]);
  });
});

describe("Launch report structure checks", () => {
  it.each([
    { rows: [activity, event], error: /донесення/iu },
    { rows: [title, activity, event, title], error: /донесення/iu },
    { rows: [title.replace("22.12.2026", "31.02.2026"), activity, event], error: /дат/iu },
    { rows: [title, end, event], error: /3\.3/u },
    { rows: [title, activity, event, activity, prior], error: /3\.3/u },
  ])("rejects the malformed source %#", ({ rows, error }) => {
    expect(() => parse(rows)).toThrow(error);
  });
});

describe("Ambiguous Word paragraphs", () => {
  it.each([
    "00:00 (22.12.2026), чергування: «Зміна 1», s/n: SN-001;",
    "01:00 — 03:00 Чергування екіпажу «А», БпЛА «Б», s/n: SN-002;",
    "02:45 (22.12.2026), облік радіостанцій, s/n: SN-003;",
    event.replace("00:23", "25:00"),
  ])("does not treat an unrelated or impossible time record as a launch (%#)", (line) => {
    expect(company([line]).entries).toEqual([]);
  });

  it.each(["б/н.", "н/д", "невідомий", "немає"])("never accepts %s as an asset identifier", (placeholder) => {
    expect(company([event.replace("SN-001", placeholder)]).entries).toMatchObject([{ serial: "" }]);
  });

  it("preserves a serial on the next line after a Word break, without consuming the following record", () => {
    const parsed = company([event.replace("s/n: SN-001", "s/n:\r\nSN-001"), prior]);
    expect(parsed.entries).toMatchObject([{ serial: "SN-001", line: 3 }, { serial: "SN-002", line: 5 }]);
  });

  it("accepts closing punctuation after the classification mark", () => {
    expect(parse([title.replace("123/ДСК", "123/ДСК."), activity, event, end, ledger]).number).toBe("123/ДСК");
  });

  it("preserves an explicit parent heading when the crew line contains only a nickname", () => {
    const input = ["10 РУБАК:", "Зі стартової позиції «ТЕСТ» екіпаж «ЕКІПАЖ-ТЕСТ-001»", event];
    expect(summary(input).entries).toMatchObject([{ unit: "10 РУБАК" }]);
  });

  it("leaves a disputed owner for review regardless of the trailing colon", () => {
    const input = ["Зі стартової позиції «ТЕСТ» екіпаж «ТЕСТ» 11 РУБАК і 10 РУБАК:", event];
    expect(summary(input).entries).toMatchObject([{ unit: "" }]);
  });
});
