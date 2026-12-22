import { describe, expect, it } from "vitest";
import { parsePayPbd } from "./summaryPayPbd";
import { createPbdWorkspace, pbdDocumentText, pbdFileName, type PbdParticipant } from "./pbdModel";
import { createPbdCrew, createPbdDuty, createPbdMember, createPbdStrip, createPbdTypedEvent, emptyPbdStructured } from "./pbdStructured";
import { importPbdBatch, newPbdSummary, summaryDocument } from "./pbdSummaryModel";
import type { ImportedPbdText } from "./pbdSummaryParse";

const date = "2026-12-01";
const yesterday = "2026-11-30";
const anna = "ТЕСТОВА Анна Іванівна";
const andrii = "КОВАЛЬ-ПРИКЛАД Андрій Григорович";
const olena = "ДЕМО Олена Петрівна";
const petro = "ЗРАЗОК Петро Гнатович";
const maria = "ТЕСТ Марія Петрівна";
function report(unitName: string, first: boolean): ImportedPbdText {
  const day = createPbdWorkspace(date, unitName).days[date];
  day.values.military_unit_short_name = "Тест";
  day.values.ksp_name = "Макет";
  day.values.ksp_locality = "Приклад";
  const participant = (fullName: string): PbdParticipant => ({
    id: fullName, fullName, unitName, position: "Тест", rank: "старший солдат", callsign: "",
  });
  const structured = emptyPbdStructured();
  structured.modes = { flight_operations: "structured", command_duties: "structured" };
  const crew = createPbdCrew(unitName);
  Object.assign(crew, { crewName: "Приклад", positionName: "Назва", mgrs: "УМОВНІ-ДАНІ", locality: "Приклад", taskArea: "Умовний", dutyTask: "recon" });
  if (first) {
    crew.flightState = "recorded";
    crew.flights = [{ id: "a", date: yesterday, time: "21:00" }, { id: "b", date, time: "10:00" }];
    const member = createPbdMember(participant(andrii), date);
    member.periods[0].startDate = date;
    member.periods[0].startTime = "11:00";
    crew.members = [createPbdMember(participant(anna), date), member];
    const duty = createPbdDuty("command", date, day.values);
    duty.person = participant(petro);
    duty.inBro = true;
    structured.duties = [duty];
    const event = createPbdTypedEvent("recon", date, day.values);
    Object.assign(event, { time: "07:00", phase: "continue", positionName: "Макет", mgrs: "УМОВНІ-ДАНІ", locality: "Приклад" });
    event.members = [createPbdMember(participant(maria), date)];
    structured.events = [event];
  } else {
    Object.assign(crew, { dutyTask: "propertyGuard", inBro: true, broUnit: "Приклад", broScope: "bro", responsibilityUnit: "Макет" });
    crew.members = [createPbdMember(participant(olena), date)];
  }
  structured.strips = [{ ...createPbdStrip(), name: "Макет", crews: [crew] }];
  day.structured = structured;
  return { fileName: pbdFileName(day), fingerprint: unitName, paragraphs: pbdDocumentText(day).split("\n") };
}
async function fixture() {
  const state = await importPbdBatch(newPbdSummary(), ["1.docx", "2.docx"], async (path) =>
    report(path[0] + " РУБАК", path === "1.docx"));
  Object.assign(state.header, { number: "125", battalion: "УМОВНОГО БАТАЛЬЙОНУ", regiment: "Макет",
    locality: "Умовне", commanderRank: "майор", commanderName: "Приклад ПІДПИСАНТ", chiefRank: "капітан", chiefName: "Тест ПРИКЛАД" });
  return summaryDocument(state);
}

const header = "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ №1 КОМАНДИРА ТЕСТ, КСП – Приклад, 18:00 01.12.2026.";
const start = "3.3. Хід виконання спланованих завдань.";
const end = "3.4. Робота комісій, робочих та інспекційних груп.";
const crew = "Із стартової позиції «Приклад» (тест) в районі Макет екіпажем 1 РУБАК «Тест» (БпЛА Зразок) виконується бойове чергування з тестування в районі Приклад у складі:";
const span = "з 18:01 год 30.11.2026 по 18:00 год 01.12.2026";
const shift = "з 08:00 год 01.12.2026 по 10:00 год 01.12.2026";
const member = "-солдат " + anna + " – " + shift + ";";
const absence = "В період " + span + " вильоти не здійснювалися.";
const flights = (count: number, times: string) => "В період " + span + " здійснено вильоти у кількості " + count + ": " + times + ".";
const doc = (...paragraphs: string[]): ImportedPbdText => ({
  fileName: "01_12_26_Підсумкове_донесення_командира_Тест.docx", fingerprint: "doc", paragraphs,
});
const parse = (...lines: string[]) => parsePayPbd(doc(header, start, ...lines, end));
const rates = (...lines: string[]) => parse(...lines).facts.map((f) => [f.fullName, f.date, f.status]);

describe("зведені донесення у виплатах", () => {
  it("reads Word 97–2003 with a wrapped header and captions numbered by Word", () => {
    const word = doc(header.replace("18:00 ", "18.00 год.\r\n"), start.slice(5), crew, member, absence, end.slice(5));
    const legacy = parsePayPbd({ ...word, fileName: "Підсумкове.DoC" });
    expect(legacy.date).toBe(date);
    expect(legacy.facts).toEqual(parse(crew, member, absence).facts);
    expect(legacy.facts).toHaveLength(1);
    expect(() => parsePayPbd({ ...word, fileName: "інший.docm" })).toThrow();
  });

  it("never takes the period end as the date of an undated header", () => {
    expect(() => parsePayPbd(doc(header.split("18:00")[0], "В період " + span, start, crew, member, absence, end))).toThrow();
  });

  it("reads two actual editor templates merged by Summary and retains calendar days across months", async () => {
    const summary = await fixture();
    const result = parsePayPbd(doc(...summary.lines.map((line) => line.text)));
    expect(result).toMatchObject({ kind: "pbd", date, warnings: [] });
    expect(result.facts.map((f) => [f.fullName, f.date, f.status])).toEqual([
      [anna, yesterday, "БР"], [anna, date, "БР"], [andrii, date, "БР30"],
      [olena, yesterday, "БР"], [olena, date, "БР"],
      [petro, yesterday, null], [petro, date, null],
      [maria, yesterday, null], [maria, date, null],
    ]);
    expect(result.facts.every((f) => f.reason.length <= 300)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/УМОВНІ-ДАНІ|ПІДПИСАНТ|СТАРТОВОЇ|КООРДИНАТИ/iu);
  });

  it("does not assign a company total to a named person or flag it as a personal entry", () => {
    const result = parse("Вогневе ураження противника та виконання спланованих завдань ТЕСТ за період " + span
      + " здійснено 4 ударних вильоти.", crew, member, absence);
    expect(result.warnings).toEqual([]);
    expect(result.facts.map((f) => [f.fullName, f.date, f.status])).toEqual([[anna, date, "БР30"]]);
  });

  it("requires a single correctly dated report with a bounded section and checks the filename separately", () => {
    const rows = [start, crew, member, absence, end];
    expect(() => parsePayPbd(doc(...rows))).toThrow();
    expect(() => parsePayPbd(doc(header, header, ...rows))).toThrow();
    expect(() => parsePayPbd(doc(header, start, ...rows))).toThrow();
    expect(() => parsePayPbd(doc(header.replace("01.12", "31.11"), ...rows))).toThrow();
    expect(() => parsePayPbd(doc(header, start, member))).toThrow();
    const incoming = { ...doc(header, ...rows), fileName: "C:\\Приклад\\30_11_26_Донесення.docx" };
    const result = parsePayPbd(incoming);
    expect(result.date).toBe(date);
    expect(result.fileName).toBe("30_11_26_Донесення.docx");
    expect(result.warnings.join(" ")).toMatch(/назві/iu);
  });

  it("never uses the introductory total, a stray list of names, an unrelated section or unstructured prose", () => {
    const result = parsePayPbd(doc(header, crew, member, flights(1, "01.12.2026 о 09:00 год"),
      start, "Розвідка противника та виконання спланованих завдань за період " + span + " здійснювалися 2 рази.",
      member, "Виплата 100 на " + anna, end, crew, member, absence, "майор " + olena));
    expect(result.facts).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it("matches flights only within the inclusive personal period, not another shift or crew", () => {
    for (const [at, rate] of [["07:59", "БР30"], ["08:00", "БР"], ["10:00", "БР"], ["10:01", "БР30"]]) {
      expect(rates(crew, member, flights(1, "01.12.2026 о " + at + " год"), crew, member.replace(anna, olena), absence))
        .toEqual([[anna, date, rate], [olena, date, "БР30"]]);
    }
    const overnight = member.replace(shift, span);
    expect(rates(crew, overnight, flights(1, "30.11.2026 о 22:00 год")))
      .toEqual([[anna, yesterday, "БР"], [anna, date, "БР30"]]);
  });

  it("does not inflate attendance when a flight list is incomplete or inconsistent", () => {
    for (const invalid of [
      flights(2, "01.12.2026 о 08:00 год"),
      flights(1, "01.12.2026 о 29:00 год"),
      flights(1, "31.11.2026 о 09:00 год"),
      flights(1, "01.12.2026 о 18:02 год"),
      flights(1, "01.12.2026 о 09:00 год").replace(span, "з 07:00 год 01.12.2026 по 07:30 год 01.12.2026"),
      "В період " + span + " відомості про вильоти не внесено.",
    ]) {
      const result = parse(crew, member, invalid);
      expect(result.facts.map((f) => f.status)).toEqual(["БР30"]);
      expect(result.warnings.length).toBeGreaterThan(0);
    }
  });

  it("refuses abbreviated identities, inverted or out-of-window periods and unsupported dates", () => {
    for (const invalid of [
      member.replace(anna, "ТЕСТОВА А. І."), member.replace(anna, "ТЕСТОВА"),
      member.replace("08:00", "11:00"), member.replace("10:00", "18:01"),
      member.replace(shift, span.replace("18:01", "18:00")), member.replace(shift, "період не вказано"),
    ]) {
      expect(parse(crew, invalid, absence).facts).toEqual([]);
    }
    expect(rates(crew, member.replace("солдат", "капітан медичної служби").replace(" – ", " — "), absence)).toEqual([[anna, date, "БР30"]]);
  });

  it("isolates a missing period without losing valid people and ignores negated duties", () => {
    const missing = member.replace(anna, petro).replace(shift, "період не вказано");
    const withFlight = flights(1, "01.12.2026 о 09:00 год");
    const result = parse(crew, missing, member, withFlight);
    expect(result.facts).toMatchObject([{ fullName: anna, date, status: "БР" }]);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(rates(crew.replace("виконується", "не виконується"), member, withFlight)).toEqual([]);
  });

  it("requires explicit BRO for property guard and KSP duty, never inheriting another strip", () => {
    const guard = crew.replace("з тестування в районі Приклад", "та здійснювалась охорона майна");
    expect(rates("БРО Макет:", guard, member, "У межах смуги оборони Приклад:", guard, member.replace(anna, petro),
      "Поза БРО Макет:", guard, member.replace(anna, olena))).toEqual([[anna, date, "БР"], [petro, date, null], [olena, date, "БР30"]]);
    for (const title of ["У межах смуги оборони Приклад (БРО Макет):", "У межах БРО Макет смуги оборони Приклад:"]) {
      expect(rates(title, guard.replace("Із", "Зі"), member)).toEqual(rates("БРО Макет:", guard, member));
    }
    expect(rates("БРО Макет:", "Довільний заголовок:", guard, member)).toEqual([[anna, date, null]]);
    expect(rates("БРО Макет:", guard.replace("тест", "поза БРО"), member)).toEqual([[anna, date, null]]);
    expect(rates("На КСП Макет (у БРО) залучені:", "Позмінне управління боєм здійснюють:",
      "-ст. солдат " + petro + " в періоди з 18:01 год 30.11.2026 по 21:00 год 30.11.2026; " + shift + ";",
      "Позмінна охорона та оборона КСП у складі:", "-солдат " + olena + " на КСП «Інший» в період " + shift + ";"))
      .toEqual([[petro, yesterday, "БР"], [petro, date, "БР"], [olena, date, null]]);
  });

  it("deduplicates confirmed rates while leaving ambiguous evidence visible", () => {
    const result = parse(crew, member, absence, crew, member, flights(1, "01.12.2026 о 08:30 год"),
      "На КСП Макет залучені:", "Позмінна охорона та оборона КСП у складі:", "-солдат " + anna + " в період " + shift + ";");
    expect(result.facts.map((f) => f.status)).toEqual(["БР", null]);
    expect(result.warnings.join(" ")).toMatch(/перетинаються/iu);
  });

  it("checks execution phase, date and individual interval for a structured event", () => {
    const title = "08:30 год 01.12.2026 приступили до рекогностування у смузі «Макет» у БРО військовослужбовці:";
    const item = "-в період " + shift + " здійснював рекогностування;";
    const person = "солдат " + maria + ":";
    expect(rates(title, person, item)).toEqual([]);
    expect(rates(title.replace("08:30", "08:00"), person, item)).toEqual([[maria, date, "БР"]]);
    expect(rates(title.replace("08:30", "08:00").replace("у БРО", "поза БРО"), person, item)).toEqual([[maria, date, "БР30"]]);
    expect(rates(title.replace("08:30", "08:00").replace("у БРО", ""), person, item)).toEqual([[maria, date, null]]);
    const validTitle = title.replace("08:30", "08:00");
    expect(rates(validTitle.replace("у БРО", "не у БРО"), person, item)).toEqual([[maria, date, "БР30"]]);
    expect(rates(validTitle.replace("приступили", "на виконання БОЙОВОГО РОЗПОРЯДЖЕННЯ КОМАНДИРА Приклад № 123 приступили"), person, item)).toEqual([[maria, date, "БР"]]);
    expect(rates(validTitle.replace("01.12", "31.11"), person, item)).toEqual([]);
    expect(rates(validTitle.replace("приступили", "не приступили"), person, item)).toEqual([]);
    expect(rates(validTitle, person, item.replace("рекогностування", "дооблаштування позиції"))).toEqual([]);
  });
});
