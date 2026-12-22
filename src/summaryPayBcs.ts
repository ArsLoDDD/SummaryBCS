import { battalionNames } from "./battalion";
import { validCrewDate } from "./crewRegister";
import { rosterNameKey } from "./rosterIdentity";
import { formatFullName, LOCATIONS, personKey } from "./structure";
import type { PayBcsFile, PayBcsPerson } from "./summaryPayTypes";

const knownLocations = new Map([...LOCATIONS, "ПТЗ", "АЛКО"].map((label) => [label.toLocaleUpperCase("uk-UA"), label]));
const discipline = /(?:^|[^\p{L}\p{N}])(?:СЗЧ|АЛКО)(?![\p{L}\p{N}])/iu;

function field(value: unknown) {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > 32767) throw new Error("Перевірте текстові поля БЧС.");
  return value.replace(/[\s\u0085]+/gu, " ").trim();
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** For both Summary layouts the native reader supplies the original source
 * names. The optional editor parent is an approximation (e.g. two separate
 * platoons may map to one parent) and a child heading is not a reporting unit. */
function sourceUnits(raw: unknown) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || !raw.length || raw.length > 2000) throw new Error("Перевірте перелік підрозділів зведеного БЧС.");
  const sources = new Map<string, string>();
  const names = new Set<string>();
  for (const group of raw) {
    if (!record(group) || !Array.isArray(group.blockIds) || !group.blockIds.length) throw new Error("Пошкоджено перелік блоків підрозділу.");
    const name = field(group.name);
    const key = name.toLocaleUpperCase("uk-UA");
    if (!name || names.has(key)) throw new Error("У зведеному БЧС порожня або повторна назва підрозділу.");
    names.add(key);
    for (const id of group.blockIds) {
      if (typeof id !== "string" || !id || sources.has(id)) throw new Error("Перевірте належність кожного блоку одному підрозділу.");
      sources.set(id, name);
    }
  }
  return sources;
}

/** Project a native import_bcs_editor result onto its report date. No fallback
 * to file dates, staff headcount, neighbouring days, or the editor's roster. */
export function parsePayBcs(raw: Record<string, unknown>, fileName: string): PayBcsFile {
  const { reportDate, blocks, peopleBySlot } = raw;
  if (raw.version !== 1 || raw.structureType !== "battalion") throw new Error("Оберіть зведений або батальйонний БЧС.");
  if (typeof reportDate !== "string" || !validCrewDate(reportDate)) throw new Error("Перевірте дату БЧС у заголовку Excel.");
  if (!Array.isArray(blocks) || !blocks.length || blocks.length > 2000 || !record(peopleBySlot)) {
    throw new Error("Не вдалося прочитати структуру БЧС або особовий склад.");
  }
  const sources = sourceUnits(raw.summaryUnits);
  const seenBlocks = new Set<string>();
  const seenPeople = new Map<string, string>();
  const people: PayBcsPerson[] = [];
  const warnings = new Set<string>();
  if (Array.isArray(raw.warnings)) for (const warning of raw.warnings) {
    // An unrecognised editor parent does not affect an explicit source label.
    if (typeof warning === "string" && !warning.includes("не вдалося однозначно визначити основний підрозділ")) warnings.add(warning);
  }
  let slots = 0;
  let rows = 0;
  let noName = 0;
  let noStatus = 0;
  let unknownStatus = 0;
  for (const block of blocks) {
    if (!record(block) || typeof block.id !== "string" || !block.id || seenBlocks.has(block.id)
      || typeof block.slots !== "number" || !Number.isInteger(block.slots) || block.slots < 1 || block.slots > 2000) {
      throw new Error("Перевірте блоки та кількість місць у БЧС.");
    }
    const unit = sources ? sources.get(block.id) : battalionNames.get(field(block.battalionUnit));
    if (!unit) throw new Error("Не вдалося визначити основний підрозділ для блоку БЧС.");
    const name = field(block.name);
    const section = block.kind === "crew" && name && !/^екіпаж(?:\s|$)/iu.test(name) ? "Екіпаж «" + name + "»" : name;
    seenBlocks.add(block.id);
    slots += block.slots;
    if (slots > 20000) throw new Error("У БЧС понад 20 000 місць.");
    for (let index = 0; index < block.slots; index++) {
      const key = personKey(block.id, index);
      if (!Object.hasOwn(peopleBySlot, key)) continue;
      rows++;
      const card = peopleBySlot[key];
      if (!record(card) || card.blockId !== block.id) throw new Error("Порушено прив’язку людини до блоку БЧС.");
      const fullName = formatFullName(field(card.fullName));
      if (!fullName) {
        if ([card.rank, card.location, card.duties, card.note].some((v) => field(v))) noName++;
        continue;
      }
      const identity = rosterNameKey(fullName);
      const previous = seenPeople.get(identity);
      if (previous) throw new Error(`Повтор ПІБ «${fullName}» у БЧС за один день («${previous}», «${unit}»). Уточніть дані у файлі.`);
      seenPeople.set(identity, unit);
      const text = field(card.location);
      const location = knownLocations.get(text.toLocaleUpperCase("uk-UA"));
      if (!text) noStatus++;
      else if (!location) unknownStatus++;
      if (discipline.test(field(card.note)) || discipline.test(field(card.duties))) {
        warnings.add(`${fullName} · перевірте згадку СЗЧ або АЛКО в додаткових полях БЧС. Позначку з тексту не встановлено.`);
      }
      people.push({ fullName, rank: field(card.rank), position: field(card.position), unit, location: location ?? text,
        ...(section ? { section } : {}) });
    }
  }
  if (sources && sources.size !== seenBlocks.size) throw new Error("Підрозділ зведеного БЧС посилається на відсутній блок.");
  if (Object.keys(peopleBySlot).length !== rows) throw new Error("У БЧС є картки за межами відповідних блоків.");
  if (!people.length) throw new Error("У БЧС немає жодного заповненого ПІБ.");
  if (noName) warnings.add(`Пропущено заповнених рядків без ПІБ — ${noName}. Уточніть стовпець M.`);
  if (noStatus) warnings.add(`Не вказано місце перебування для ${noStatus} осіб. Перевірте стовпець O.`);
  if (unknownStatus) warnings.add(`Нерозпізнаних статусів БЧС — ${unknownStatus}. Перевірте стовпець O.`);
  return { kind: "bcs", date: reportDate, fileName: fileName.split(/[\\/]/u).at(-1) ?? fileName, people, warnings: [...warnings] };
}
