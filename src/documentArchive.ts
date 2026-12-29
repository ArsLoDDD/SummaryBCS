import { validCrewDate } from "./crewRegister";
import { journalDate } from "./documentDate";
import type { BrDocument } from "./brModel";
import { PBD_PARAMETER_FIELDS, shiftPbdDate, type PbdDay } from "./pbdModel";
import type { JournalEntry } from "./documentJournalModel";
import type { DocumentRequisites } from "./documentRequisites";
import { buildJournalDay, syncJournalSheet, type JournalSheet } from "./journalSheet";

export function brArchiveDate(doc: BrDocument) {
  const value = doc.fieldValues["{{Дата документа}}"]?.trim();
  if (!value) return journalDate(new Date(doc.createdAt));
  const date = value.includes(".") ? value.split(".").reverse().join("-") : value;
  return validCrewDate(date) ? date : undefined;
}

export interface JournalInputs {
  days: Record<string, PbdDay>;
  entries?: readonly JournalEntry[];
  sheets?: Record<string, JournalSheet>;
  unit?: string;
  settings?: DocumentRequisites;
}

// A day opened in the calendar only inherits header fields. Template text alone
// must not create daily files or add a row to the monthly book.
export function hasReportContent(day: PbdDay | undefined): boolean {
  if (!day) return false;
  return Object.entries(day.values).some(([key, value]) => value.trim()
    && (key === "report_number" || !PBD_PARAMETER_FIELDS.some((item) => item.key === key)))
    || day.events.some((event) => event.included && event.text.trim())
    || !!day.shellings.length || !!day.structured || !!day.facts;
}

function noteDays(entries: readonly JournalEntry[] = []) {
  const grouped = new Map<string, JournalEntry[]>();
  for (const entry of entries) {
    if (!grouped.has(entry.date)) grouped.set(entry.date, []);
    grouped.get(entry.date)!.push(entry);
  }
  return grouped;
}

/** The evening in a changed PBD can also change the preceding daily file and monthly book. */
export function changedJournalDays(before: JournalInputs | undefined, current: JournalInputs) {
  const previous = noteDays(before?.entries);
  const notes = before?.entries === current.entries ? previous : noteDays(current.entries);
  const dates = new Set([...Object.keys(current.days), ...Object.keys(current.sheets ?? {}), ...notes.keys(), ...previous.keys()]);
  const eveningChanges = new Set<string>();
  for (const date of new Set([...Object.keys(before?.days ?? {}), ...Object.keys(current.days)])) {
    if (current.days[date] === before?.days[date]) continue;
    dates.add(date);
    const preceding = shiftPbdDate(date, -1);
    if (validCrewDate(preceding)) {
      eveningChanges.add(preceding);
      dates.add(preceding);
    }
  }
  const changes: JournalSheet[] = [];
  for (const date of dates) {
    const saved = current.sheets?.[date];
    const day = current.days[date];
    const text = notes.get(date) ?? [];
    const oldNotes = previous.get(date) ?? [];
    const unchanged = before && saved === before.sheets?.[date] && day === before.days[date] &&
      before.unit === current.unit && before.settings === current.settings &&
      text.length === oldNotes.length && text.every((entry, index) => entry === oldNotes[index]);
    if (unchanged && !eveningChanges.has(date)) continue;
    const next = shiftPbdDate(date, 1);
    const following = current.days[next];
    const oldFollowing = before?.days[next];
    // Clearing the final report value must replace the earlier exported value.
    const local = saved || hasReportContent(day) || hasReportContent(before?.days[date])
      || text.some((entry) => entry.text.trim()) || oldNotes.some((entry) => entry.text.trim());
    if (!local && !hasReportContent(following) && !hasReportContent(oldFollowing)) continue;
    const source = buildJournalDay(date, day, text, current.unit, current.settings, following);
    const oldSource = unchanged || !local && !source.hasEvening && oldFollowing
      ? buildJournalDay(date, day, text, current.unit, current.settings, oldFollowing) : undefined;
    if (!local && !source.hasEvening && !oldSource?.hasEvening) continue;
    if (unchanged && oldSource && JSON.stringify(oldSource.sheet) === JSON.stringify(source.sheet)) continue;
    changes.push(syncJournalSheet(saved, source.sheet));
  }
  return changes;
}
