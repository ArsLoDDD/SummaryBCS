import { validCrewDate } from "./crewRegister";
import { journalDate } from "./documentDate";
import type { BrDocument } from "./brModel";
import { PBD_PARAMETER_FIELDS, type PbdDay } from "./pbdModel";
import type { JournalEntry } from "./documentJournalModel";
import type { DocumentRequisites } from "./documentRequisites";
import { createJournalSheet, syncJournalSheet, type JournalSheet } from "./journalSheet";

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

/** Reuse unchanged dates. A report typed on a different day changes only its own archive. */
export function changedJournalDays(before: JournalInputs | undefined, current: JournalInputs) {
  const previous = noteDays(before?.entries);
  const notes = before?.entries === current.entries ? previous : noteDays(current.entries);
  const dates = new Set([...Object.keys(current.days), ...Object.keys(current.sheets ?? {}), ...notes.keys()]);
  const changes: JournalSheet[] = [];
  for (const date of dates) {
    const saved = current.sheets?.[date];
    const day = current.days[date];
    const text = notes.get(date) ?? [];
    const oldNotes = previous.get(date) ?? [];
    if (before && saved === before.sheets?.[date] && day === before.days[date] &&
      before.unit === current.unit && before.settings === current.settings &&
      text.length === oldNotes.length && text.every((entry, index) => entry === oldNotes[index])) continue;
    // Clearing the final report value must replace the earlier exported value.
    if (!saved && !hasReportContent(day) && !hasReportContent(before?.days[date])
      && !text.some((entry) => entry.text.trim()) && !oldNotes.some((entry) => entry.text.trim())) continue;
    const source = createJournalSheet(date, day, text, current.unit, current.settings);
    changes.push(syncJournalSheet(saved, source));
  }
  return changes;
}
