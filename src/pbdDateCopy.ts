import { validCrewDate } from "./crewRegister";
import { fillDocumentText } from "./documentTextFields";
import {
  openPbdDate, PBD_TEXT_LIMIT, pbdDisplayDate, pbdPeriod, updatePbdDay,
  type PbdDay, type PbdEvent, type PbdWorkspaceState,
} from "./pbdModel";
import type { PbdMember, PbdPeriod } from "./pbdStructured";

// Imported Word attendance and flight rows are plain text. Match only their
// timestamps, leaving orders (e.g. «від 20.12.2026») and other references alone.
const clock = String.raw`(?:[01]?\d|2[0-3]):[0-5]\d`;
const stamp = String.raw`\d{2}\.\d{2}\.\d{4}`;
const timedDate = new RegExp(
  String.raw`(?<!\d)(${clock}\s+(?:год\.?\s+)?)(${stamp})(?!\d)|(?<!\d)(?<!від\s+)(${stamp})(?=\s+о\s+${clock}(?!\d))`, "giu",
);

function moveEventText(event: PbdEvent, move: (date: string) => string, rewrite: (text: string) => string) {
  // Rebuild only dated fragments and their offsets, preserving editable fields
  // and any free text on either side of a fragment.
  let cursor = 0;
  let text = "";
  for (const fragment of event.fragments ?? []) {
    text += rewrite(event.text.slice(cursor, fragment.offset));
    cursor = fragment.offset + fragment.text.length;
    fragment.offset = text.length;
    const fill = fragment.fill;
    if (fill) {
      const pattern = rewrite(fill.pattern);
      const times = fill.times && { ...fill.times, date: move(fill.times.date) };
      if (pattern !== fill.pattern || times?.date !== fill.times?.date) {
        Object.assign(fragment, fillDocumentText({ ...fill, pattern, times }, PBD_TEXT_LIMIT));
      }
    } else fragment.text = rewrite(fragment.text);
    text += fragment.text;
  }
  event.text = text + rewrite(event.text.slice(cursor));
}

/** Rebase both calendar days of an 18:01–18:00 report without editing the source. */
export function copyPbdDayToDate(day: PbdDay, date: string): PbdDay {
  if (!validCrewDate(date) || !validCrewDate(day.date)) throw new Error("Вкажіть коректну дату ПБД від 2000 до 2200 року.");
  const copy = structuredClone(day);
  if (day.date === date) return copy;
  const dates = new Map([[day.date, date], [pbdPeriod(day.date).startDate, pbdPeriod(date).startDate]]);
  const displayed = new Map([...dates].map(([from, to]) => [pbdDisplayDate(from), pbdDisplayDate(to)]));
  const move = (value: string) => dates.get(value) ?? value;
  const rewrite = (text: string) => text.replace(timedDate, (match, prefix, after, before) => {
    const replacement = displayed.get(after ?? before);
    return replacement ? (prefix ?? "") + replacement : match;
  });
  const movePeriods = (periods: PbdPeriod[]) => {
    for (const period of periods) {
      period.startDate = move(period.startDate);
      period.endDate = move(period.endDate);
    }
  };
  const moveMembers = (members: PbdMember[]) => members.forEach((member) => movePeriods(member.periods));

  copy.date = date;
  for (const field of ["flight_operations", "command_duties", "guard_duties", "flight_count"]) {
    if (copy.values[field]) copy.values[field] = rewrite(copy.values[field]);
  }
  for (const event of copy.events) {
    event.date = move(event.date);
    moveEventText(event, move, rewrite);
  }
  for (const strip of copy.structured?.strips ?? []) {
    for (const crew of strip.crews) {
      moveMembers(crew.members);
      for (const flight of crew.flights) flight.date = move(flight.date);
    }
  }
  for (const duty of copy.structured?.duties ?? []) movePeriods(duty.periods);
  for (const event of copy.structured?.events ?? []) {
    event.date = move(event.date);
    moveMembers(event.members);
    if (event.overrideText) event.overrideText = rewrite(event.overrideText);
  }
  return copy;
}

export function copyPbdToDate(state: PbdWorkspaceState, date: string, replace = false): PbdWorkspaceState {
  const source = state.days[state.selectedDate];
  if (!source) throw new Error("Спочатку оберіть дату ПБД.");
  if (state.selectedDate === date) return state;
  const target = openPbdDate(state, date, "");
  if (state.days[date] && !replace) {
    throw new Error("За " + pbdDisplayDate(date) + " вже є ПБД. Підтвердьте заміну чернетки.");
  }
  return updatePbdDay(target, () => copyPbdDayToDate(source, date));
}
