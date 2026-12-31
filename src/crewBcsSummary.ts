import { CREW_STRIPS } from "./structure";
import { COMPACT_CREW_HEADERS, CREW_BCS_HEADERS, crewUnitParts, groupCrewBcs, type CrewSectionEntry } from "./crewBcs";

/** The XLSX reader expands vertical merges and discards the old totals. */
export interface CrewWorkbook {
  footerLabel: string;
  sections: { title: string; compact: boolean; rows: string[][]; personnel?: string[][] }[];
}

// The Excel form may wrap the parent and child unit on separate lines in A3.
const label = (text: string) => text.trim().replace(/\s+/gu, " ");
const key = (text: string) => label(text).toLocaleUpperCase("uk-UA");
const basename = (path: string) => path.split(/[\\/]/u).at(-1) || path;

type CrewSources = readonly { path: string; workbook: CrewWorkbook }[];

// Resolve labels before grouping. The same row in an older "Бат (Рота)"
// export and a new "Рота" export must have a single identity.
function resolveUnits(files: CrewSources, savedName: string, enteredName: string | null) {
  const names = new Map<string, ReturnType<typeof crewUnitParts>>();
  const children = new Map<string, Set<string>>();
  const footers = new Set(files.map(({ workbook }) => key(workbook.footerLabel)));
  for (const { workbook } of files) {
    for (const section of workbook.sections) {
      for (const row of section.rows) {
        const text = label(row[0] ?? "");
        if (!text || names.has(text)) continue;
        const parts = crewUnitParts(text, savedName);
        names.set(text, parts);
        if (!parts.parent) continue;
        const parent = key(parts.parent);
        if (!children.has(parent)) children.set(parent, new Set());
        children.get(parent)!.add(key(parts.unit));
      }
    }
  }
  const parents = new Map<string, string>();
  const units = new Map<string, string>();
  for (const [text, { parent, unit, recognized }] of names) {
    if (!parent) continue;
    const id = key(parent);
    const sharedPrefix = !savedName.trim() && children.get(id)!.size > 1;
    if (!recognized && !names.has(unit) && !footers.has(id) && !sharedPrefix && id !== key(enteredName ?? "")) continue;
    parents.set(id, parent);
    units.set(text, unit);
  }
  // Different legacy battalions may have identically named companies.
  const conflict = parents.size > 1;
  if (conflict) units.clear();
  const suggestedName = conflict ? "" : [...parents.values()][0] ?? savedName.trim();
  return { units, suggestedName, conflict };
}

function readinessLabel(text: string) {
  switch (key(text)) {
    case "БГ": case "БОЄГОТОВИЙ": return "Боєготовий";
    case "НЕ БГ": case "НЕБОЄГОТОВИЙ": return "Небоєготовий";
    default: return text;
  }
}

function sectorName(title: string) {
  const clean = label(title);
  return key(clean) === "СМУГУ НЕ ВКАЗАНО" ? "" : clean.replace(/^смуга(?:\s*:\s*|\s+)/iu, "");
}

function readEntry(row: string[], sector: string, compact: boolean, id: string, unit: string): CrewSectionEntry {
  const coordinates = compact ? "" : row[2];
  const positionName = compact ? "" : row[3];
  const location = key(coordinates).replaceAll(" ", "");
  const position = key(positionName);
  // Sector is the outer grouping key. A name alone cannot match a position
  // in another unit reliably. Completely blank positions stay ungrouped.
  const positionId = location || position ? JSON.stringify([location, position, location ? "" : key(unit)]) : "";
  return {
    id, unit, unitLabel: unit, type: row[1], compact, sector, coordinates, positionName, positionId,
    name: row[compact ? 2 : 5], duty: compact ? "" : row[6], aircraft: row[compact ? 4 : 7],
    readiness: readinessLabel(row[compact ? 3 : 8]),
    bro: compact ? "" : row[9], area: compact ? "" : row[10], direction: compact ? "" : row[11],
    note: row[compact ? 5 : 12],
  };
}

export function mergeCrewWorkbooks(files: CrewSources, name: string | null = null, savedName = "", withPersonnel = false) {
  const { units: aliases, suggestedName, conflict } = resolveUnits(files, savedName, name);
  const battalion = conflict ? "" : label(name ?? suggestedName);
  const entries: CrewSectionEntry[] = [];
  const labels = new Map<string, string>();
  const seen = new Map<string, CrewSectionEntry[]>();
  const sources = new Map<string, string>();
  const warnings: string[] = [];
  let duplicates = 0, compact = 0, missingReadiness = 0, unknownStrips = 0;
  for (const { path, workbook } of files) {
    const file = basename(path);
    for (const section of workbook.sections) {
      const width = section.compact ? COMPACT_CREW_HEADERS.length : CREW_BCS_HEADERS.length;
      const strip = section.compact ? "" : sectorName(section.title);
      const sector = CREW_STRIPS.find((value) => key(value) === key(strip)) ?? "";
      if (strip && !sector) unknownStrips += section.rows.length;
      if (withPersonnel && section.personnel && section.personnel.length !== section.rows.length) {
        throw new Error("Перевірте відповідність особового складу екіпажам у файлі «" + file + "».");
      }
      for (const [index, row] of section.rows.entries()) {
        if (row.length !== width || !row[0].trim() || !row[section.compact ? 2 : 5].trim()) {
          throw new Error("Перевірте назви підрозділів, екіпажів і стовпці у файлі «" + file + "».");
        }
        const raw = label(row[0]);
        const entry = readEntry(row, sector, section.compact, String(entries.length), aliases.get(raw) ?? raw);
        if (withPersonnel) entry.personnel = section.personnel?.[index] ?? [];
        if (battalion && key(entry.unit) !== key(battalion)) {
          entry.unitLabel = battalion + " (" + entry.unit + ")";
        }
        const unit = key(entry.unit);
        const identity = JSON.stringify([unit, key(entry.name)]);
        // Ignore the cached position formula in E, since the merged result
        // must include crews from every workbook for that position.
        const signature = JSON.stringify([entry.compact, key(sector), unit, entry.type, entry.coordinates,
          entry.positionName, entry.name, entry.duty, entry.aircraft, entry.readiness,
          entry.bro, entry.area, entry.direction, entry.note]);
        // A copy without the optional column must neither erase a roster
        // nor count the same crew twice. Distinct nonempty rosters conflict.
        const copies = seen.get(signature) ?? [];
        const match = copies.find((other) => !other.personnel?.length || !entry.personnel?.length ||
          JSON.stringify(other.personnel) === JSON.stringify(entry.personnel));
        if (match) {
          if (entry.personnel?.length) match.personnel = entry.personnel;
          duplicates++;
          continue;
        }
        copies.push(entry);
        seen.set(signature, copies);
        const prior = sources.get(identity);
        if (prior) {
          const where = prior === file ? "у файлі «" + file + "»" : "у файлах «" + prior + "» і «" + file + "»";
          warnings.push("Екіпаж «" + entry.name + "» (" + entry.unit + ") має різні записи " + where + ". Збережено обидва рядки.");
        } else sources.set(identity, file);
        if (!labels.has(unit)) labels.set(unit, entry.unitLabel);
        if (entry.compact) compact++;
        if (entry.readiness !== "Боєготовий" && entry.readiness !== "Небоєготовий") missingReadiness++;
        entries.push(entry);
      }
    }
  }
  const { sections } = groupCrewBcs(entries);
  const units = [...labels.values()];
  const positions = sections.reduce((n, section) => n + section.totals[0].count, 0);
  return { sections, units, active: entries.length - compact, compact, positions, missingReadiness,
    duplicates, warnings, suggestedName, battalion, conflict, unknownStrips };
}
