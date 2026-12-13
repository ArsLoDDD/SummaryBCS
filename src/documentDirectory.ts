import { editorPersonnelRows, type BcsEditorData, type BcsPosition, type EditorPersonnelRow } from "./bcsEditorData";

export interface DirectoryName { id: string; name: string }
export interface DirectoryPerson extends DirectoryName { rank: string; job: string; attachedFrom?: string }

const collator = new Intl.Collator("uk-UA", { numeric: true, sensitivity: "base" });
const byName = (a: DirectoryName, b: DirectoryName) => collator.compare(a.name, b.name);
const line = (value: string) => value.replace(/[\s\u0085]+/gu, " ").trim();

function names(rows: readonly DirectoryName[]): DirectoryName[] {
  return rows.map(({ id, name }) => ({ id, name: line(name) })).filter((row) => row.name).sort(byName);
}

/** A text field borrows only existing crew labels, never a new directory row. */
export function crewStrips(data?: BcsEditorData) {
  const byCrew = new Map<string, string>();
  const unique = new Map<string, DirectoryName>();
  if (data) {
    const linked = new Map(data.positions.map((position) => [position.id, position.workSector]));
    for (const block of data.blocks) {
      if (block.kind !== "crew") continue;
      const name = line(linked.get(data.positionByBlock[block.id]) ?? "") || line(block.workSector);
      if (!name || name.length > 250) continue;
      byCrew.set(block.id, name);
      const key = name.toLocaleUpperCase("uk");
      if (!unique.has(key)) unique.set(key, { id: key, name });
    }
  }
  return { byCrew, rows: [...unique.values()].sort(byName) };
}

function displayPeople(data: BcsEditorData): DirectoryPerson[] {
  return editorPersonnelRows(data).flatMap(({ key, block, person }: EditorPersonnelRow) => {
    const name = line(person.fullName);
    if (!name) return [];
    // The category alone tells us that a unit name is missing, not what that name is.
    const attachedFrom = line(person.attachedFrom ?? "");
    return [{ id: key, name, rank: line(person.rank), job: line(person.position),
      ...(attachedFrom || block.kind === "attached" ? { attachedFrom } : {}) }];
  });
}

/** Display fields only. Keep distinct row keys even when multiple people share a name. */
export function documentDirectory(data?: BcsEditorData): {
  crews: DirectoryName[]; positions: DirectoryName[]; people: DirectoryPerson[];
} {
  if (!data) return { crews: [], positions: [], people: [] };
  return {
    crews: names(data.blocks.filter(({ kind }) => kind === "crew")),
    positions: names(data.positions),
    people: displayPeople(data).sort(byName),
  };
}

/** Missing values explicitly clear a previous selection when a row changes. */
export function positionFields(row?: BcsPosition) {
  return { locality: line(row?.locality ?? ""), coordinates: line(row?.mgrs ?? "") };
}

/** Copy only the display fields linked in the directory. Never match records by
 * their spelling, or merge members from two groups with the same name. */
export function groupDisplay(data: BcsEditorData | undefined, id?: string) {
  const block = data?.blocks.find((row) => row.kind === "crew" && row.id === id);
  if (!data || !block) return { people: [] as DirectoryPerson[], position: undefined, ...positionFields() };
  const people = displayPeople({ ...data, blocks: [block] });
  const linked = data.positionByBlock[block.id];
  const row = linked ? data.positions.find((item) => item.id === linked) : undefined;
  const name = row ? line(row.name) : !linked && line(block.positionName || "");
  const position = name ? { id: row ? row.id : "manual-" + block.id, name } : undefined;
  return { people, position, ...positionFields(row) };
}
