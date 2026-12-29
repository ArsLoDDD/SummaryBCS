import { describe, expect, it } from "vitest";
import { changedJournalDays } from "./documentArchive";
import { buildJournalDay, createJournalSheet, editJournalSheet, journalDocument } from "./journalSheet";
import { clipJournalPeriod } from "./journalPeriod";
import { createPbdEvent, createPbdShelling, createPbdWorkspace, type PbdDay } from "./pbdModel";
import {
  createPbdCrew, createPbdDuty, createPbdMember, createPbdStrip, createPbdTypedEvent, emptyPbdStructured,
} from "./pbdStructured";

const yesterday = "2026-12-30", date = "2026-12-31", tomorrow = "2027-01-01";
const report = (end: string) => createPbdWorkspace(end).days[end];
const event = (day: string, time: string, text: string) => ({ ...createPbdEvent(day), time, text });
const person = { id: "a", rank: "", fullName: "Макет", unitName: "Тест", position: "", callsign: "" };
const combine = (morning?: PbdDay, evening?: PbdDay) => buildJournalDay(date, morning, [], "", undefined, evening);

describe("calendar day from two consecutive reports", () => {
  it("includes both boundary minutes, sorts ordinary and typed events and leaves sources unchanged", () => {
    const a = report(date), b = report(tomorrow);
    a.events = [event(yesterday, "23:59", "Попередня доба"), event(date, "18:00", "Друга"), event(date, "00:00", "Перша")];
    b.events = [event(tomorrow, "00:00", "Завтра"), event(date, "23:59", "Четверта"),
      { ...event(date, "19:00", "Чернетка"), included: false }];
    b.structured = { ...emptyPbdStructured(), events: [
      { ...createPbdTypedEvent("arrival", date, {}), time: "18:01", overrideText: "Третя" },
    ] };
    b.values.signer_surname = "Інший";
    b.values.equipment_losses_details = "-Відсутні.";
    b.values.ammunition_expenses = "– відсутні;";
    b.values.force_composition = "Завтрашній склад";
    a.values.force_composition = "Сьогоднішній склад";
    const snapshot = structuredClone([a, b]);
    const { sheet, hasEvening, review } = combine(a, b);
    expect(sheet.fields["6.2"]).toMatch(/00:00.*Перша[\s\S]*18:00.*Друга[\s\S]*Третя[\s\S]*23:59.*Четверта/u);
    expect(sheet.fields["6.2"]).not.toMatch(/Завтра|Попередня доба|Чернетка/u);
    expect(sheet.fields["2"]).toBe("Сьогоднішній склад");
    expect(sheet.signer).toBe("");
    expect(hasEvening).toBe(true);
    expect(review).toEqual([]);
    expect([a, b]).toEqual(snapshot);
    expect(combine(a).sheet.fields["6.2"]).not.toContain("Третя");
    expect(combine(undefined, b).sheet.fields["6.2"]).toContain("Третя");
    expect(combine(a, a).sheet).toEqual(combine(a).sheet);
    expect(createJournalSheet(tomorrow, b).fields["6.2"]).not.toMatch(/Третя|Четверта/u);
  });

  it("separates time-only rows and displays uncertain information only for review", () => {
    const a = report(date), b = report(tomorrow);
    a.shellings = ["18:00", "18:01", ""].map((time) => ({ ...createPbdShelling(), time, target: "А" }));
    b.shellings = ["18:00", "18:01", "23:59"].map((time) => ({ ...createPbdShelling(), time, target: "Б" }));
    a.values.own_personnel_total = "3";
    b.values.own_personnel_total = "4";
    b.values.ammunition_expenses = "20:45 витрачено 2 шт.";
    b.values.flight_count = "здійснювалися 9 разів.";
    const { sheet, review } = combine(a, b);
    expect(sheet.fields["6.1"]).toBe("18:00 · Обстріл · А\n18:01 · Обстріл · Б\n23:59 · Обстріл · Б");
    expect(sheet.fields["10.1"]).toBe("");
    expect(sheet.fields["10.3"]).toContain("20:45");
    expect(review.map((r) => r.text)).toEqual(expect.arrayContaining([
      "Загальні втрати — 3", "Загальні втрати — 4", "Обстріл · А", expect.stringContaining("9 разів"),
    ]));
    expect(JSON.stringify(journalDocument(sheet))).not.toMatch(/Загальні втрати|9 разів|review/u);
  });

  it("clips watches and crew shifts at midnight, recalculates counts and excludes adjacent flights", () => {
    function make(end: string, start: string) {
      const day = report(end);
      const crew = createPbdCrew("Тест");
      crew.members = [createPbdMember(person, end)];
      crew.flightState = "recorded";
      crew.flights = [{ id: "1", date: start, time: "18:01" }, { id: "2", date: start, time: "23:59" },
        { id: "3", date: end, time: "00:00" }];
      const duty = createPbdDuty("guard", end, {});
      duty.person = { ...person, fullName: "Черговий" };
      day.structured = { ...emptyPbdStructured(), modes: { flight_operations: "structured", guard_duties: "structured" },
        strips: [{ ...createPbdStrip(), name: "Тест", crews: [crew] }], duties: [duty] };
      return day;
    }
    const a = make(date, yesterday), b = make(tomorrow, date);
    const snapshot = structuredClone([a, b]);
    const text = combine(a, b).sheet.fields["6.2"];
    expect(text).toContain("вильотів із зазначеним часом — 3");
    expect(text).toMatch(/у кількості 1: 31\.12\.2026 о 00:00 год/u);
    expect(text).toMatch(/у кількості 2: 31\.12\.2026 о 18:01 год, 31\.12\.2026 о 23:59 год/u);
    expect(text).toContain("Черговий в період з 00:00 год 31.12.2026 по 18:00 год 31.12.2026");
    expect(text).toContain("Черговий в період з 18:01 год 31.12.2026 по 23:59 год 31.12.2026");
    expect(text).not.toMatch(/30\.12\.2026|01\.01\.2027|не заповнено/u);
    expect([a, b]).toEqual(snapshot);
    a.structured!.strips[0].crews[0].flights[2].time = "25:00";
    expect(combine(a).sheet.fields["6.2"]).not.toMatch(/із зазначеним часом|у кількості|не здійснювалися/u);
    expect(combine(a).review[0].text).toContain("25:00");
    expect(combine(a, b).sheet.fields["6.2"]).not.toContain("Кількість вильотів із зазначеним часом");
    a.structured!.duties[0].periods[0].endTime = "";
    expect(combine(a).review.some((r) => r.text.includes("Черговий"))).toBe(true);
  });

  it("keeps one-minute periods and clips the ongoing portion of a typed task", () => {
    const window = { date, from: "00:00", to: "18:00" };
    const minute = { id: "x", startDate: date, endDate: date, startTime: "18:00", endTime: "18:00" };
    expect(clipJournalPeriod(minute, window)).toEqual(minute);
    expect(clipJournalPeriod({ ...minute, endTime: "17:59" }, window)).toBeUndefined();
    const a = report(date);
    a.structured = { ...emptyPbdStructured(), events: [
      { ...createPbdTypedEvent("arrangement", yesterday, {}), time: "19:00", members: [createPbdMember(person, date)] },
    ] };
    expect(combine(a).sheet.fields["6.2"]).toMatch(/^00:00 .*продовжують[\s\S]*Макет[\s\S]*по 18:00/u);
  });

  it("refreshes the preceding day on arrival, correction and removal, preserving manual fields", () => {
    const a = report(date), b = report(tomorrow);
    a.events = [event(date, "10:00", "Ранок")];
    b.events = [event(date, "20:00", "Вечір")];
    const initial = { days: { [date]: a } };
    const current = { days: { ...initial.days, [tomorrow]: b } };
    const find = (sheets: ReturnType<typeof changedJournalDays>) => sheets.find((sheet) => sheet.date === date)!;
    const sheet = find(changedJournalDays(initial, current));
    expect(sheet.fields["6.2"]).toMatch(/Ранок[\s\S]*Вечір/u);
    const revised = { days: { ...initial.days, [tomorrow]: { ...b, events: [event(date, "19:00", "Уточнення")] } } };
    const saved = editJournalSheet(undefined, { ...sheet, fields: { ...sheet.fields, "5": "Вручну" } }, sheet);
    const updated = find(changedJournalDays(current, { ...revised, sheets: { [date]: saved } }));
    expect(updated.fields["6.2"]).toContain("Уточнення");
    expect(updated.fields["5"]).toBe("Вручну");
    expect(find(changedJournalDays(revised, initial)).fields["6.2"]).not.toContain("Уточнення");
    const onlyEvening = { days: { [tomorrow]: b } };
    expect(find(changedJournalDays(undefined, onlyEvening)).fields["6.2"]).toContain("Вечір");
    expect(find(changedJournalDays(onlyEvening, { days: {} })).fields["6.2"]).toBe("");
    const nextMorning = { ...b, events: [...b.events, event(tomorrow, "01:00", "Січень")] };
    expect(changedJournalDays(current, { days: { ...initial.days, [tomorrow]: nextMorning } }).map((s) => s.date)).toEqual([tomorrow]);
  });
});
