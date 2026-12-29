import { validCrewDate } from "./crewRegister";
import { pbdEventPreview, type PbdDay } from "./pbdModel";
import {
  buildPbdStructured, formatPbdPeriod, includedPbdMembers, pbdTypedEventText,
  type PbdCrew, type PbdMember, type PbdPeriod, type PbdStructured,
} from "./pbdStructured";
import { journalText, type JournalWindow } from "./journalText";

export interface JournalReview { section: string; reportDate: string; text: string }
export interface JournalEvent { time: string; text: string; original: string }
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

export function inWindow(date: string, time: string, window: JournalWindow) {
  return date === window.date && clock.test(time) && window.from <= time && time <= window.to;
}

// Work in calendar minutes. Both ends are inclusive, including a one-minute
// watch at 00:00, 18:00, 18:01 or 23:59. Never mutate the report snapshot.
export function clipJournalPeriod(period: PbdPeriod, window: JournalWindow, invalid?: () => void): PbdPeriod | undefined {
  if (!validCrewDate(period.startDate) || !validCrewDate(period.endDate)
    || !clock.test(period.startTime) || !clock.test(period.endTime)) {
    invalid?.();
    return;
  }
  const first = period.startDate + "T" + period.startTime;
  const last = period.endDate + "T" + period.endTime;
  const from = window.date + "T" + window.from, to = window.date + "T" + window.to;
  if (first > last) {
    invalid?.();
    return;
  }
  if (first > to || last < from) return;
  return { id: period.id, startDate: window.date, endDate: window.date,
    startTime: first < from ? window.from : period.startTime, endTime: last > to ? window.to : period.endTime };
}

function periodsInWindow(periods: PbdPeriod[], window: JournalWindow, name: string, review: (text: string) => void) {
  if (!periods.length) review(name + " — період не вказано.");
  return periods.flatMap((period) => clipJournalPeriod(period, window, () => review(name + " — " + formatPbdPeriod(period))) ?? []);
}

function membersInWindow(members: PbdMember[], window: JournalWindow, review: (text: string) => void) {
  return includedPbdMembers(members).flatMap((member) => {
    const periods = periodsInWindow(member.periods, window, member.person.fullName, review);
    return periods.length ? [{ ...member, periods }] : [];
  });
}

function crewsInWindow(crews: PbdCrew[], window: JournalWindow, review: (text: string) => void) {
  return crews.flatMap((crew): PbdCrew[] => {
    const members = membersInWindow(crew.members, window, review);
    const recorded = crew.flightState === "recorded";
    const flights = recorded ? crew.flights.filter((f) => inWindow(f.date, f.time, window)) : [];
    const unknown = recorded && (!crew.flights.length || crew.flights.some((f) => !validCrewDate(f.date) || !clock.test(f.time)));
    if (unknown) {
      review("Перевірте час вильотів екіпажу «" + crew.crewName + "». " +
        crew.flights.map((f) => [f.date, f.time].filter(Boolean).join(" ")).join(", "));
    }
    const undated = !includedPbdMembers(crew.members).some((m) => m.periods.length) && !crew.flights.length;
    if (!members.length && !flights.length && !(undated && window.from === "00:00")) return [];
    return [{ ...crew, members, flights, flightState: unknown ? "unconfirmed" : recorded && !flights.length ? "none" : crew.flightState }];
  });
}

/** Slice structured data before rendering, so the prose, times and counts agree. */
export function journalActivities(day: PbdDay, window: JournalWindow, review: (text: string) => void) {
  const events: JournalEvent[] = [];
  const blocks: ReturnType<typeof buildPbdStructured>["blocks"] = {};
  const add = (date: string, time: string, text: string, original: string) => {
    if (!text.trim()) return;
    // A date alone is sufficient to place an event, but never guess a date from a blank field.
    if (date === window.date && (!time || inWindow(date, time, window))) events.push({ text, time, original });
    else if (!validCrewDate(date) || (date === window.date && time)) review(text);
  };
  for (const event of day.events) {
    if (!event.included || (!event.text.trim() && !event.participants.length)) continue;
    const text = pbdEventPreview(event);
    // Imported Word events can include timed participation on separate lines.
    if (day.importedWord && /\d\d?:\d\d.+\d\d?:\d\d/u.test(event.text)) {
      const rendered = journalText(text, window, "period_events");
      rendered.review.forEach(review);
      add(event.date, event.time, rendered.text, event.text);
    } else add(event.date, event.time, text, event.text);
  }
  const state = day.structured;
  if (!state) return { events, blocks, flights: undefined };
  for (const event of state.events) {
    if (!event.included) continue;
    const periodEvent = event.kind === "recon" || event.kind === "arrangement";
    const members = periodEvent ? membersInWindow(event.members, window, review) : event.members;
    const text = pbdTypedEventText({ ...event, members }, day.values);
    if (event.overrideText !== null && periodEvent && event.date === window.date && /\d\d?:\d\d.+\d\d?:\d\d/u.test(text)) {
      const rendered = journalText(text, window, "flight_operations");
      rendered.review.forEach(review);
      add(event.date, event.time, rendered.text, text);
    } else if (periodEvent && event.overrideText === null && event.phase !== "finish" && validCrewDate(event.date) && event.date < window.date && members.length) {
      // A task started the previous evening. Only the recorded portion still
      // underway on this date belongs here, without a second start event.
      const time = members.flatMap((m) => m.periods.map((p) => p.startTime)).sort()[0];
      const continuation = pbdTypedEventText({ ...event, members, time, date: window.date, phase: "continue" }, day.values);
      add(window.date, time, continuation, continuation);
    } else add(event.date, event.time, text, text);
  }
  let uncertain = false;
  const structured: PbdStructured = {
    ...state, events: [], composition: [], catalogVersion: undefined,
    modes: { flight_operations: state.modes.flight_operations,
      command_duties: state.modes.command_duties, guard_duties: state.modes.guard_duties },
    strips: state.modes.flight_operations === "structured" ? state.strips.map((strip) => ({
      ...strip, positions: [], crews: crewsInWindow(strip.crews, window, (text) => { uncertain = true; review(text); }),
    })).filter((strip) => strip.crews.length) : [],
    duties: state.duties.flatMap((duty) => {
      if (state.modes[duty.kind === "guard" ? "guard_duties" : "command_duties"] !== "structured") return [];
      const periods = periodsInWindow(duty.periods, window, duty.person?.fullName || "Чергування", review);
      return periods.length ? [{ ...duty, periods }] : [];
    }),
  };
  const rendered = buildPbdStructured(structured, day.date, day.values, {
    startDate: window.date, startTime: window.from, endDate: window.date, endTime: window.to,
  });
  const crews = structured.strips.flatMap((strip) => strip.crews);
  const flights = !uncertain && rendered.flightCount !== undefined ? crews.reduce((n, crew) => n + crew.flights.length, 0) : undefined;
  return { events, blocks: rendered.blocks, flights };
}
