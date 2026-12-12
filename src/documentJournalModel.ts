export { journalDate } from "./documentDate";
import { restoreReportFragments, type ReportFragment } from "./reportFragments";
import { displayCrewDate, validCrewDate } from "./crewRegister";

export interface JournalEntry {
  id: string;
  date: string;
  text: string;
  fragments?: ReportFragment[];
  brId?: string;
  pbdDate?: string;
  /** Historical display text only. No live location or coordinates. */
  place?: { kind: "position" | "area"; name: string };
}

export const JOURNAL_LIMIT = 5000;
export const JOURNAL_TEXT_LIMIT = 8000;

function validId(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && new TextEncoder().encode(value).length <= 128
    && !["__proto__", "constructor", "prototype"].includes(value)
    && !/[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(value);
}

export function validJournalText(value: unknown): value is string {
  return typeof value === "string" && value.length <= JOURNAL_TEXT_LIMIT && !!value.trim()
    && !/[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(value.replace(/[\r\n\t]/gu, ""));
}

export function validJournalPlace(value: unknown): value is NonNullable<JournalEntry["place"]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const raw = value as Record<string, unknown>;
  return Object.keys(raw).every((key) => key === "name" || key === "kind")
    && (raw.kind === "position" || raw.kind === "area")
    && typeof raw.name === "string" && !!raw.name.trim() && raw.name.length <= 250
    && !/[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(raw.name);
}

/** References may outlive a linked draft. Never silently drop the user's notes. */
export function restoreJournal(value: unknown): JournalEntry[] | undefined {
  if (value === undefined) return undefined;
  const invalid = (): never => { throw new Error("Пошкоджено записи ЖБД. Попередні дані не змінено."); };
  if (!Array.isArray(value) || value.length > JOURNAL_LIMIT) return invalid();
  const ids = new Set<string>();
  return Array.from(value, (raw): JournalEntry => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)
      || Object.keys(raw).some((key) => !["id", "date", "text", "brId", "pbdDate", "place", "fragments"].includes(key))
      || !validId(raw.id) || ids.has(raw.id) || typeof raw.date !== "string" || !validCrewDate(raw.date)
      || raw.place !== undefined && !validJournalPlace(raw.place)
      || !validJournalText(raw.text) || raw.brId !== undefined && !validId(raw.brId)
      || raw.pbdDate !== undefined && (typeof raw.pbdDate !== "string" || !validCrewDate(raw.pbdDate))) return invalid();
    ids.add(raw.id);
    const fragments = restoreReportFragments(raw.fragments, raw.text, JOURNAL_TEXT_LIMIT);
    return { id: raw.id, date: raw.date, text: raw.text, ...(fragments ? { fragments } : {}),
      ...(raw.place ? { place: { kind: raw.place.kind, name: raw.place.name } } : {}),
      ...(raw.brId ? { brId: raw.brId } : {}), ...(raw.pbdDate ? { pbdDate: raw.pbdDate } : {}) };
  });
}

export function sameEntry(left: JournalEntry, right: JournalEntry): boolean {
  return left.id === right.id && left.date === right.date && left.text === right.text
    && JSON.stringify(left.fragments) === JSON.stringify(right.fragments)
    && left.place?.kind === right.place?.kind && left.place?.name === right.place?.name
    && left.brId === right.brId && left.pbdDate === right.pbdDate;
}

/** Null on a stale edit, removal or collision. The dialog stays open in that case. */
export function updateJournal(entries: readonly JournalEntry[], previous: JournalEntry | null, next: JournalEntry | null): JournalEntry[] | null {
  if (!previous) {
    if (!next || entries.length >= JOURNAL_LIMIT || entries.some((entry) => entry.id === next.id)) return null;
    return [next, ...entries];
  }
  const current = entries.find((entry) => entry.id === previous.id);
  if (!current || !sameEntry(current, previous) || next && next.id !== previous.id) return null;
  return next ? entries.map((entry) => entry.id === previous.id ? next : entry) : entries.filter((entry) => entry.id !== previous.id);
}

export function filterJournal(entries: readonly JournalEntry[], date: string, query: string,
  brNames: ReadonlyMap<string, string>, pbdNames: ReadonlyMap<string, string>): JournalEntry[] {
  const terms = query.trim().toLocaleLowerCase("uk").split(/\s+/u).filter(Boolean);
  return entries.filter((entry) => {
    if (date && entry.date !== date) return false;
    if (!terms.length) return true;
    const text = [entry.text, entry.place?.name, displayCrewDate(entry.date), entry.brId && brNames.get(entry.brId),
      entry.pbdDate && (pbdNames.get(entry.pbdDate) || displayCrewDate(entry.pbdDate))].join(" ").toLocaleLowerCase("uk");
    return terms.every((term) => text.includes(term));
  }).sort((a, b) => b.date.localeCompare(a.date));
}
