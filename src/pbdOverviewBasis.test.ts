import { describe, expect, it } from "vitest";
import { readPbdOverviewBasis, structuredPbdBasis } from "./pbdOverviewBasis";
import { createPbdCrew, createPbdDuty, createPbdMember, createPbdTypedEvent } from "./pbdStructured";
import { parsePayPbd } from "./summaryPayPbd";

const date = "2026-12-01";
const yesterday = "2026-11-30";
const person = { fullName: "ТЕСТОВА Марія Іванівна", rank: "солдат", id: "p", position: "", unitName: "", callsign: "" };
const span = "з 18:01 год 30.11.2026 по 18:00 год 01.12.2026";
const shift = "з 08:00 год 01.12.2026 по 09:00 год 01.12.2026";
const crew = "Зі стартової позиції «Приклад» екіпажем «Макет» виконується бойове чергування у складі:";
const name = "солдат " + person.fullName;
const member = "-" + name + " – " + span + ";";
const flight = "В період " + span + " здійснено вильоти у кількості 1: 01.12.2026 о 08:00 год.";
const duty = "-" + name + " в період " + shift + ";";

describe("ПБД · підстави в огляді", () => {
  it("retains the exact name line, date and reason before the importer merges repeated people", () => {
    const lines = ["", crew, member, "", flight, "", crew, member, "В період " + span + " вильоти не здійснювалися."];
    const facts = readPbdOverviewBasis(lines.join("\r\n"), date);
    expect([...facts.keys()]).toEqual([2, 7]);
    expect(facts.get(2)).toMatchObject([
      { fullName: person.fullName, date: yesterday, status: "БР30", reason: expect.stringContaining("без підтвердженого") },
      { fullName: person.fullName, date, status: "БР", reason: expect.stringContaining("08:00") },
    ]);
    expect(facts.get(7)?.map((f) => f.status)).toEqual(["БР30", "БР30"]);
    const report = parsePayPbd({
      fileName: "ПБД.docx", fingerprint: "pbd",
      paragraphs: ["ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ 18:00 01.12.2026.", "3.3. Хід виконання спланованих завдань.",
        ...lines, "3.4. Робота комісій, робочих та інспекційних груп."],
    });
    expect(report.facts).toEqual(facts.get(2)?.map((f) => ({ ...f, reason: "ПБД за 01.12.2026, п. 3.3. " + f.reason + "." })));
    expect(report.warnings.join(" ")).toContain("перетинаються");
  });

  it("accepts alternate KSP headings, respecting changes in place and missing BRO", () => {
    const facts = readPbdOverviewBasis([
      "На КСП «Приклад» (у БРО) залучено.", "Позмінне управління боєм здійснюють в період " + span + " у складі:", duty,
      "Позмінна охорона та оборона КСП у складі:", duty.replace(" в період", " на КСП «Інший» в період"),
      "Позмінну охорону та оборону КСП «Приклад» поза БРО здійснювали:", duty,
    ].join("\n"), date);
    expect(facts.get(2)).toMatchObject([{ status: "БР", reason: "Управління боєм, у БРО" }]);
    expect(facts.get(4)).toMatchObject([{ status: null, reason: "Охорона КСП, потрібно уточнити БРО" }]);
    expect(facts.get(6)).toMatchObject([{ status: "БР30", reason: "Охорона КСП, поза БРО" }]);
  });

  it("links event evidence to the identity above a period and skips unsupported names and dates", () => {
    const text = ["08:00 год 01.12.2026 приступили до рекогностування у смузі «Макет» у БРО військовослужбовці:",
      name + ":", "", "-в період " + shift + " здійснював рекогностування;", name, duty, crew, name].join("\r");
    expect([...readPbdOverviewBasis(text, date)]).toEqual([[1, [
      { date, fullName: person.fullName, status: "БР", reason: "Рекогностування, у БРО" },
    ]]]);
    expect(readPbdOverviewBasis(text, "2026-12-02").size).toBe(0);
    expect(readPbdOverviewBasis(text, "").size).toBe(0);
  });

  it("respects each card's explicit BRO value and excludes missing or malformed personal periods", () => {
    const card = createPbdDuty("command", date, {});
    card.person = person;
    expect(structuredPbdBasis(date, card).map((f) => f.status)).toEqual([null, null]);
    card.inBro = true;
    expect(structuredPbdBasis(date, card).map((f) => f.status)).toEqual(["БР", "БР"]);
    card.inBro = false;
    expect(structuredPbdBasis(date, card).map((f) => f.status)).toEqual(["БР30", "БР30"]);
    card.periods[0].startTime = "18:00";
    expect(structuredPbdBasis(date, card)).toEqual([]);
    card.periods = [];
    expect(structuredPbdBasis(date, card)).toEqual([]);
  });

  it("only accepts recorded flights within an included person's own shift", () => {
    const card = createPbdCrew();
    const one = createPbdMember(person, date);
    const two = createPbdMember({ ...person, fullName: "ІНША Анна Петрівна" }, date);
    Object.assign(two.periods[0], { startDate: date, startTime: "08:01" });
    card.members = [one, two];
    card.flights = [{ date, time: "08:00", id: "a" }, { date, time: "08:60", id: "b" }];
    card.inBro = true;
    expect(structuredPbdBasis(date, card, one).map((f) => f.status)).toEqual(["БР30", "БР30"]);
    card.flightState = "recorded";
    expect(structuredPbdBasis(date, card, one).map((f) => f.status)).toEqual(["БР30", "БР"]);
    expect(structuredPbdBasis(date, card, two).map((f) => f.status)).toEqual(["БР30"]);
    card.dutyTask = "propertyGuard";
    expect(structuredPbdBasis(date, card, two)).toMatchObject([{ status: "БР", reason: "Охорона майна, у БРО" }]);
    two.included = false;
    expect(structuredPbdBasis(date, card, two)).toEqual([]);
  });

  it("does not apply structured evidence outside event bounds, after editing or on arrival/departure", () => {
    const card = createPbdTypedEvent("arrangement", date, {});
    const one = createPbdMember(person, date);
    card.members = [one];
    card.time = "08:00";
    card.inBro = false;
    expect(structuredPbdBasis(date, card, one)).toEqual([]);
    Object.assign(one.periods[0], { startDate: date, startTime: "08:00" });
    expect(structuredPbdBasis(date, card, one)).toMatchObject([{ date, status: "БР30", reason: "Облаштування, поза БРО" }]);
    card.kind = "kspGuard";
    card.inBro = true;
    expect(structuredPbdBasis(date, card, one)).toMatchObject([{ date, status: "БР", reason: "Охорона КСП, у БРО" }]);
    expect(structuredPbdBasis(date, { ...card, phase: "finish" }, one)).toEqual([]);
    expect(structuredPbdBasis(date, { ...card, overrideText: "Виправлення" }, one)).toEqual([]);
    expect(structuredPbdBasis(date, { ...card, included: false }, one)).toEqual([]);
    expect(structuredPbdBasis(date, { ...card, kind: "arrival" }, one)).toEqual([]);
    expect(structuredPbdBasis(date, { ...card, kind: "departure" }, one)).toEqual([]);
  });
});
