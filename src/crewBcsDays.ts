import { validCrewDate } from "./crewRegister";

export interface CrewRotation { first: string; second: string; time: string }
export interface CrewBcsDay { notes: Record<string, string>; rotations: CrewRotation[] }
export type CrewBcsDays = Record<string, CrewBcsDay>;
export const NOTE_LIMIT = 1000;
export const validRotationTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const validNote = (v: unknown): v is string => typeof v === "string" && v.length <= NOTE_LIMIT && !/[^\P{Cc}\t\n\r]|[\ufffe\uffff]/u.test(v);

export function restoreCrewBcsDays(value: unknown, crewIds: Set<string>): CrewBcsDays | null {
  if (value === undefined) return {};
  if (!object(value)) return null;
  const days: CrewBcsDays = {};
  for (const [date, day] of Object.entries(value)) {
    if (!validCrewDate(date) || !object(day) || !object(day.notes) || !Array.isArray(day.rotations)) return null;
    const notes: [string, string][] = [];
    for (const [id, note] of Object.entries(day.notes)) {
      if (!validNote(note)) return null;
      if (crewIds.has(id) && note) notes.push([id, note]);
    }
    const rotations: CrewRotation[] = [];
    const paired = new Set<string>();
    for (const rotation of day.rotations) {
      if (!object(rotation)) return null;
      const { first, second, time } = rotation;
      if (typeof first !== "string" || typeof second !== "string" || !first || !second || first === second ||
        typeof time !== "string" || !validRotationTime(time) || paired.has(first) || paired.has(second)) return null;
      if (!crewIds.has(first) || !crewIds.has(second)) continue;
      paired.add(first);
      paired.add(second);
      rotations.push({ first, second, time });
    }
    if (notes.length || rotations.length) days[date] = { notes: Object.fromEntries(notes), rotations };
  }
  return days;
}

export type CrewDayChange = { id: string; note: string } | { id: string; partner: string; time: string };

// Both sides of a rotation are one record. A partner cannot be reassigned
// without explicitly clearing their existing pair first.
export function changeCrewDay(days: CrewBcsDays, date: string, edit: CrewDayChange, working?: ReadonlySet<string>): CrewBcsDays {
  if (!validCrewDate(date) || !edit.id) return days;
  const { notes, rotations } = days[date] ?? { notes: {}, rotations: [] };
  const updated = { notes, rotations };
  if ("note" in edit) {
    if (!validNote(edit.note)) return days;
    updated.notes = { ...notes, [edit.id]: edit.note };
    if (!edit.note) delete updated.notes[edit.id];
  } else {
    updated.rotations = rotations.filter((r) => r.first !== edit.id && r.second !== edit.id);
    if (edit.partner) {
      if (edit.partner === edit.id || !validRotationTime(edit.time)
        || (working && (!working.has(edit.id) || !working.has(edit.partner)))) return days;
      // The sheet hides pairs with an inactive member. Replace only a stale
      // pairing of the requested partner, leaving unrelated pairs intact.
      const previous = updated.rotations.find((r) => r.first === edit.partner || r.second === edit.partner);
      if (previous) {
        if (!working || (working.has(previous.first) && working.has(previous.second))) return days;
        updated.rotations = updated.rotations.filter((r) => r !== previous);
      }
      updated.rotations.push({ first: edit.id, second: edit.partner, time: edit.time });
    }
  }
  const result = { ...days, [date]: updated };
  if (!updated.rotations.length && !Object.keys(updated.notes).length) delete result[date];
  return result;
}
