import { locationKey, locationStatus, normalizeLocationName, normalizeLocations, validLocationName } from "./bcsLocations";
import type { HousingExport, ImportPreview } from "./model";

// Save only corrections. Workbook hashes are refreshed on every import, so
// they are suitable for the export request but not for matching a revision.
interface Move {
  date: string;
  unit: string;
  personId: string;
  from: string;
  to: string;
}

interface LocalLocation {
  date: string;
  units: string[];
  name: string;
}

export interface HousingDraft {
  version: 1;
  moves: Move[];
  locations: LocalLocation[];
}

export function readHousingDraft(payload: string | null): HousingDraft {
  if (payload === null) return { version: 1, moves: [], locations: [] };
  const saved: HousingDraft = JSON.parse(payload);
  const text = (value: unknown) => typeof value === "string" && !!value.trim();
  const location = (value: unknown) => value === "" || validLocationName(value);
  if (saved?.version !== 1 || !Array.isArray(saved.moves) || !Array.isArray(saved.locations)
    || !saved.moves.every((m) => text(m?.date) && text(m.unit) && text(m.personId) && location(m.from) && location(m.to))
    || !saved.locations.every((l) => text(l?.date) && Array.isArray(l.units) && l.units.length && l.units.every(text) && validLocationName(l.name))) {
    throw new Error("Некоректні дані збережених локацій.");
  }
  return saved;
}

export interface Resident {
  key: string;
  fullName: string;
  unit: string;
  personId: string;
  original: string;
  location: string;
  away: string;
}

export interface HousingGroup {
  name: string;
  local: boolean;
  people: Resident[];
  present: number;
}

function residentKey(unit: string, personId: string) {
  return JSON.stringify([locationKey(unit), personId]);
}

function inScope(entry: LocalLocation, preview: ImportPreview) {
  return entry.date === preview.date && preview.units.some((unit) => entry.units.includes(locationKey(unit.unitName)));
}

export function housingBoard(preview: ImportPreview, draft: HousingDraft) {
  const edits = new Map(draft.moves.filter((move) => move.date === preview.date)
    .map((move) => [residentKey(move.unit, move.personId), move]));
  const groups = new Map<string, HousingGroup>();
  function group(name: string, local = false) {
    const key = locationKey(name);
    const known = groups.get(key);
    if (known) return known;
    const created: HousingGroup = { name: normalizeLocationName(name), people: [], present: 0, local };
    groups.set(key, created);
    return created;
  }
  const unassigned = group("");
  const names = normalizeLocations(preview.units.flatMap((unit) => unit.housing?.locations ?? []));
  for (const name of names) group(name);
  for (const entry of draft.locations) {
    if (inScope(entry, preview)) group(entry.name, true);
  }
  const changes: HousingExport["changes"] = [];
  let assigned = 0;
  let present = 0;
  let superseded = 0;
  for (const unit of preview.units) {
    for (const person of unit.housing?.people ?? []) {
      const key = residentKey(unit.unitName, person.id);
      const saved = edits.get(key);
      const original = person.housingLocation;
      // A new assignment in a revised source must not be silently overwritten.
      const apply = saved && locationKey(saved.from) === locationKey(original);
      const target = apply ? group(saved.to, true) : group(original);
      if (saved && !apply && locationKey(saved.to) !== locationKey(original)) superseded++;
      if (apply && locationKey(saved.to) !== locationKey(original)) {
        changes.push({ unitId: unit.id, personId: person.id, housingLocation: target.name });
      }
      const away = locationStatus(person.status);
      target.people.push({ key, personId: person.id, fullName: person.fullName, unit: unit.unitName,
        location: target.name, original, away });
      if (target.name) {
        assigned++;
        if (!away) { target.present++; present++; }
      }
    }
  }
  const locations = [...groups.values()].filter((item) => item.local).map((item) => item.name);
  const request: HousingExport | undefined = locations.length || changes.length ? { locations, changes } : undefined;
  return { groups: [...groups.values()], unassigned, assigned, present, superseded, request };
}

export type HousingBoard = ReturnType<typeof housingBoard>;

export function moveResident(draft: HousingDraft, date: string, person: Resident, to: string): HousingDraft {
  const moves = draft.moves.filter((item) => item.date !== date || residentKey(item.unit, item.personId) !== person.key);
  if (locationKey(person.original) !== locationKey(to)) {
    moves.push({ date, unit: person.unit, personId: person.personId, from: person.original, to: normalizeLocationName(to) });
  }
  return { ...draft, moves };
}

export function addHousing(draft: HousingDraft, preview: ImportPreview, name: string): HousingDraft {
  const units = preview.units.map((unit) => locationKey(unit.unitName));
  return { ...draft, locations: [...draft.locations, { date: preview.date, units, name: normalizeLocationName(name) }] };
}

export function removeEmptyHousing(draft: HousingDraft, preview: ImportPreview, group: HousingGroup): HousingDraft {
  if (!group.local || group.people.length) return draft;
  return { ...draft, locations: draft.locations.filter((entry) =>
    !inScope(entry, preview) || locationKey(entry.name) !== locationKey(group.name)) };
}
