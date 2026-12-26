import { explicitFieldPriority, type Hit } from "./anonTypes";

// The crew sheet stores several items in one cell. Match each model or
// place separately so the same names get the same aliases across files.
const missing = /^(?:немає|відсутн[яієй]|без змін|не (?:вказано|визначено|заповнено)|н\/д)$/iu;
const attribute = /^(?:(?:розвідувальн|ударн|денн|нічн|аналогов|цифров)(?:е|а|і|ий)|крило|літак|коптер|квадрокоптер|перехоплювач|ретранслятор|скид|скиди|камера|тепловізор|оптоволокно|бпла|бпак|fpv|та|з|із|і|\d+|шт\.?|од\.?)$/iu;
const sizeOrCount = /(?:^|\s+)(?:[-–—]\s*)?\d+(?:[.,]\d+)?\s*(?:шт\.?|од\.?|["″”]|дюйм(?:и|ів)?)$/iu;
const locality = /^(?:н\.?\s*п\.?|м\.|с\.|смт\.?|селище|місто|село)\s+/iu;
const model = /^(?:бпла|бпак|дрон)\s*:?\s+/iu;
const quotes = /^[«“„"](.+?)[»”"]$/u;

export function crewList(value: string, offset: number, kind: "place" | "aircraft", crewType = ""): Hit[] {
  const hits: Hit[] = [];
  const aircraft = kind === "aircraft";
  let inBrackets = false;
  for (const m of value.matchAll(/[()\n]|[^,;\t\n()]+/gu)) {
    if (m[0] === "(" || m[0] === ")" || m[0] === "\n") {
      inBrackets = m[0] === "(";
      continue;
    }
    let name = m[0].trim();
    if (!name || missing.test(name)) continue;
    const itemStart = offset + m.index + m[0].length - m[0].trimStart().length;
    if (aircraft && inBrackets && crewType && name.toLowerCase() === crewType.toLowerCase()) {
      hits.push({ kind: "aircraftType", start: itemStart, end: itemStart + name.length, priority: explicitFieldPriority });
      continue;
    }
    // An old test alias can precede the unmasked end of a real model.
    // Keep only known annotations and a separate size/quantity suffix.
    if (aircraft && inBrackets && name.split(/\s+/u).every((word) => attribute.test(word))) continue;
    const prefix = (aircraft ? model : locality).exec(name)?.[0].length ?? 0;
    const quoted = quotes.test(name.slice(prefix));
    if (aircraft && !quoted) name = name.replace(sizeOrCount, "").trimEnd();
    name = name.slice(prefix);
    if (!/[\p{L}\p{N}]/u.test(name) || missing.test(name)) continue;
    const start = itemStart + prefix;
    const inset = Number(quotes.test(name));
    hits.push({ kind, start: start + inset, end: start + name.length - inset, priority: explicitFieldPriority });
  }
  return hits;
}

// The first band can use a line break where the remaining bands and
// the closing row use a space. Keep both short names and aliases aligned.
export function crewUnitParts(value: string, offset: number): Hit[] {
  const parts = /^([^\n\t]+?)\s+\(([^()\n\t]+)\)$/u.exec(value.trim());
  if (!parts) return [];
  const parent = offset + value.length - value.trimStart().length;
  const child = parent + parts[0].length - parts[2].length - 1;
  return [
    { kind: "unit", start: parent, end: parent + parts[1].length, priority: explicitFieldPriority },
    { kind: "unit", start: child, end: child + parts[2].length, priority: explicitFieldPriority },
  ];
}

export function crewHeader(row: string[]) {
  return row.some((s) => /^\s*засіб\s*$/iu.test(s)) && row.some((s) =>
    /^(?:готовністьдовиконаннязавдань|боєготовністьпозиції|бойовечергуванняекіпажу|типбпла|напрямокроботи|район)$/iu.test(s.replace(/\s+/gu, "")));
}

// A previous version could overwrite some labels of a repeated header.
// Recover their field types from intact labels and the alias categories.
const aliases: Record<string, Hit["kind"]> = {
  "ПІДР": "unit", "ЕКІПАЖ": "crew", "ПОЗИЦІЯ": "position", "ТИП-БПЛА": "aircraftType",
};
export function recoverCrewHeader(row: string[], headers: Map<number, { kind: Hit["kind"] }>) {
  row.forEach((value, i) => {
    const prefix = /^(.+)-ТЕСТ-\d+$/u.exec(value.trim().toUpperCase())?.[1];
    if (prefix && Object.hasOwn(aliases, prefix)) headers.set(i, { kind: aliases[prefix] });
  });
}

const crewCaption = /^(?:екіпажі\s+поза\s+планом\s+польотів|екіпажі,\s*що\s+формуються,\s*та\s+неактивні\s+екіпажі|смугу\s+не\s+вказано)\s*:?$/iu;
const crewTotal = /^(?:(?:[ув]сього|загалом|разом|підсумок)(?:\s+(?:позицій|екіпажів|по\s+смузі))?|(?:не\s*)?боє(?:здатні|готові))[\s:.]*\d*$/iu;

export function crewFooter(row: string[]) {
  const cells = row.map((s) => s.trim()).filter(Boolean);
  if (cells.length === 1 && crewCaption.test(cells[0])) return true;
  return cells.length > 0 && crewTotal.test(cells[0]) &&
    cells.every((s) => crewTotal.test(s) || /^\d+$/u.test(s));
}
