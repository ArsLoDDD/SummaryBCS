import { battalionNames } from "./battalion";
import { canonicalPersonnelKey } from "./bcsSummary";
import type { BcsEditorData } from "./bcsEditorData";
import { personHasAnyData } from "./structure";

type Roster = Pick<BcsEditorData, "blocks" | "peopleBySlot">;

// The workbook lacks a stable personnel ID. Compare the complete name only.
// Keep punctuation consistent with the native workbook validation.
export function rosterNameKey(name: string): string {
  return canonicalPersonnelKey(name.replace(/[’‘ʼ`´]/gu, "'").replace(/[‐‑‒–—―−]/gu, "-"));
}

export function rosterIndex(data: Roster) {
  const byName = new Map<string, string>();
  const duplicates = new Set<string>();
  const recovery = new Set(data.blocks.filter((block) => block.kind === "unassigned").map((block) => block.id));
  let recoveryCount = 0;
  for (const [key, person] of Object.entries(data.peopleBySlot)) {
    if (recovery.has(person.blockId) && personHasAnyData(person)) recoveryCount++;
    const name = rosterNameKey(person.fullName);
    if (!name) continue;
    const first = byName.get(name);
    if (first === undefined) byName.set(name, key);
    else { duplicates.add(first); duplicates.add(key); }
  }
  return { byName, duplicates, recoveryCount };
}

function place(data: Roster, key: string) {
  const id = data.peopleBySlot[key].blockId;
  const block = data.blocks.find((item) => item.id === id);
  const parent = block?.battalionUnit && battalionNames.get(block.battalionUnit);
  const name = block?.name || "Без назви";
  const label = parent && parent !== name ? `${parent} · ${name}` : name;
  return `«${label}»${block?.battalionDisabled ? " (поза БЧС)" : ""}, місце ${Number(key.slice(key.lastIndexOf(":") + 1)) + 1}`;
}

export function rosterConflict(data: Roster, index = rosterIndex(data)): string {
  const first = index.duplicates.values().next().value;
  if (first === undefined) return index.recoveryCount
    ? `Карток без чинного підрозділу у старих даних — ${index.recoveryCount}. Переведіть цих людей або виключіть їх із БЧС.`
    : "";
  const person = data.peopleBySlot[first];
  const name = rosterNameKey(person.fullName);
  const second = Array.from(index.duplicates).find((key) => key !== first && rosterNameKey(data.peopleBySlot[key].fullName) === name)!;
  return `Повтор ПІБ «${person.fullName}» у БЧС. Перевірте ${place(data, first)} та ${place(data, second)}. Виправте ПІБ або видаліть зайвий запис у «Даних».`;
}

export function nameConflict(data: Roster, key: string, fullName: string, index = rosterIndex(data)) {
  const name = rosterNameKey(fullName);
  if (!name || name === rosterNameKey(data.peopleBySlot[key]?.fullName ?? "")) return "";
  const found = index.byName.get(name);
  return found === undefined ? "" : `«${data.peopleBySlot[found].fullName}» уже є в ${place(data, found)}. Перемістіть наявну картку або уточніть ПІБ.`;
}
