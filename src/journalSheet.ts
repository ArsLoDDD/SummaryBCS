import { validCrewDate } from "./crewRegister";
import type { JournalEntry } from "./documentJournalModel";
import type { DocumentRequisites } from "./documentRequisites";
import { primarySigner } from "./documentSigner";
import headings from "./journalHeadings.json";
import { buildPbdDocument, PBD_SECTIONS, type PbdDay } from "./pbdModel";

export interface JournalSheet {
  date: string;
  time: string;
  title: string;
  note: string;
  position: string;
  rank: string;
  signer: string;
  fields: Record<string, string>;
  /** IDs of manual overrides. Legacy snapshots lack this list and stay protected. */
  manual?: string[];
}

const emptyValues = new Set([
  "не заповнено", "—", "Події ще не внесено.", "Позиції для донесення не вибрано.",
  "Екіпажі для донесення не вибрано.", "Чергових з управління боєм не зазначено.", "Склад охорони не зазначено.",
  "Зміни не описано", "Відомості про зміни не внесено", "Штурмові дії підрозділу не описано.",
  "Відомості про штурмові дії підрозділу не внесено.", "Наступальні дії противника не описано;",
  "Відомості про наступальні дії противника не внесено;",
]);

// Strip only a misplaced heading, never an item reference, quantity or date in body text.
function withoutOldHeading(text: string): string {
  return text.replace(/^[ \t]*9\.1\.?(?:[ \t]+Втрати своїх військ:[ \t]*(?:\r?\n)?|[ \t]*(?:\r?\n|$))/iu, "");
}

function reportFields(report: PbdDay): Record<string, string> {
  const { values } = buildPbdDocument(report);
  const get = (key: string) => {
    const value = values[key]?.trim() ?? "";
    // An explicitly entered dash or phrase can be identical to a generated prompt.
    if (value && report.values[key]?.trim() === value) return value;
    return emptyValues.has(value) ? "" : value;
  };
  const facts = report.facts;
  if (facts?.active.completeness && !Object.values(facts.completeness).some((value) => value.trim())) values.completeness = "";
  if (facts?.active.enemy_actions) {
    const { rocketStrikes, airStrikes, va, sha, aa } = facts.enemyActions;
    values.enemy_actions = values.enemy_actions.split("\n").filter((line, i) => {
      if (i === 0) return rocketStrikes.trim();
      if (i === 1) return [airStrikes, va, sha, aa].some((value) => value.trim());
      return !emptyValues.has(line);
    }).join("\n");
  }
  const sectionNumbers = (...ids: string[]) => PBD_SECTIONS.filter(({ id }) => ids.includes(id))
    .flatMap(({ fields }) => fields.filter(({ key, numeric }) => numeric && /^0*[1-9]\d*$/u.test(get(key)))
      .map(({ key, label }) => label + " — " + get(key))).join("\n");
  const detail = (key: string) => {
    const value = withoutOldHeading(get(key)).trim();
    return /^(?:0+|[—–-]|відсутні|немає|не заповнено)\.?$/iu.test(value) ? "" : value;
  };
  const paragraphs = (...keys: string[]) => [...new Set(keys.map(get).filter(Boolean))].join("\n");
  return {
    "1": facts?.active.composition_changes && facts.compositionChanges.state === "none" ? "" : get("composition_changes"),
    "2": paragraphs("force_composition", "completeness", "positions"),
    "6.1": get("enemy_actions"),
    "6.2": paragraphs("assault_actions", "period_events", "flight_count", "flight_operations", "command_duties", "guard_duties", "commissions", "fortification"),
    "10.1": [sectionNumbers("personnel-losses", "equipment-losses"), detail("equipment_losses_details")].filter(Boolean).join("\n"),
    "10.2": sectionNumbers("enemy"),
    "10.3": detail("ammunition_expenses"),
  };
}

/** Build the source text for one date, without changing previously saved sheets. */
export function createJournalSheet(date: string, report?: PbdDay, entries: readonly JournalEntry[] = [],
  unitName = "", settings?: DocumentRequisites): JournalSheet {
  if (!validCrewDate(date)) throw new Error("Вкажіть коректну дату ЖБД.");
  const day = report?.date === date ? report : undefined;
  const values = day?.values ?? {};
  const source: Record<string, string> = day ? reportFields(day) : {};
  // Defaults belong to the automatic source. A manually cleared field must stay empty.
  const fields = Object.fromEntries(headings.map(({ id, defaultText }) => [id, source[id] || defaultText || ""]));
  const seen = new Set([fields["6.2"], ...(day?.events ?? []).filter((event) => event.included).map((event) => event.text.trim())]);
  const additions = entries.filter((entry) => entry.date === date).reverse().flatMap(({ text }) => {
    const key = text.trim();
    if (!key || seen.has(key)) return [];
    seen.add(key);
    return [text];
  });
  fields["6.2"] = [fields["6.2"], ...additions].filter(Boolean).join("\n");

  const unit = settings?.unitFullNameGenitive?.trim() || values.unit_short_name?.trim() || settings?.unitFullName?.trim() || unitName.trim();
  const signer = [values.signer_given_name?.trim(), values.signer_surname?.trim().toLocaleUpperCase("uk-UA")].filter(Boolean).join(" ");
  const rank = values.signer_rank?.trim() ?? "";
  const position = values.signer_position?.trim() ?? "";
  const profile = primarySigner(settings);
  return {
    date, time: "23:59", title: ["ЖУРНАЛ БОЙОВИХ ДІЙ", unit.toLocaleUpperCase("uk-UA")].filter(Boolean).join(" "),
    note: "Карта\n1:100 000", fields,
    ...(signer || rank || position ? { signer, rank, position } : { signer: profile.fullName, rank: profile.rank, position: profile.position }),
  };
}

/** The Word renderer only accepts document content. Ownership stays in the local draft. */
export function journalDocument(sheet: JournalSheet): JournalSheet {
  const { date, time, title, note, position, rank, signer, fields } = sheet;
  return { date, time, title, note, position, rank, signer, fields: { ...fields } };
}

const headerKeys = ["time", "title", "note"] as const;
const signerKeys = ["position", "rank", "signer"] as const;
const editableKeys = [...headerKeys, "signer", ...headings.map(({ id }) => id)];

function matches(left: JournalSheet, right: JournalSheet, key: string): boolean {
  if (key === "signer") return signerKeys.every((part) => left[part] === right[part]);
  if (key === "time" || key === "title" || key === "note") return left[key] === right[key];
  return left.fields[key] === right.fields[key];
}

function hasText(sheet: JournalSheet, key: string): boolean {
  if (key === "signer") return signerKeys.some((part) => !!sheet[part]);
  if (key === "time" || key === "title" || key === "note") return !!sheet[key];
  return !!sheet.fields[key];
}

function mergeDay(previous: JournalSheet | undefined, source: JournalSheet, edit?: JournalSheet): JournalSheet {
  const prior = previous?.date === source.date ? previous : undefined;
  // There is no reliable way to tell which legacy fields were cleared on purpose.
  const manual = new Set(prior ? prior.manual ?? editableKeys : []);
  const base = prior ?? source;
  let changed = false;
  if (edit) {
    for (const key of editableKeys) {
      if (matches(base, edit, key)) continue;
      changed = true;
      // Only an explicit edit back to the source releases a manual override.
      if (matches(edit, source, key) && hasText(edit, key)) manual.delete(key);
      else manual.add(key);
    }
  }
  if (prior && !changed && editableKeys.every((key) => manual.has(key) || matches(prior, source, key))) return prior;

  const next = journalDocument(source);
  const overrides = edit ?? base;
  for (const key of headerKeys) if (manual.has(key)) next[key] = overrides[key];
  // Position, rank and name must always identify the same signatory.
  if (manual.has("signer")) for (const key of signerKeys) next[key] = overrides[key];
  for (const { id } of headings) if (manual.has(id)) next.fields[id] = overrides.fields[id];
  next.manual = [...manual];
  return next;
}

export function syncJournalSheet(previous: JournalSheet | undefined, source: JournalSheet): JournalSheet {
  return mergeDay(previous, source);
}

export function editJournalSheet(previous: JournalSheet | undefined, edited: JournalSheet, source: JournalSheet): JournalSheet {
  if (edited.date !== source.date) throw new Error("Дата зміненого аркуша ЖБД не збігається з датою джерела.");
  return mergeDay(previous, source, edited);
}

const sheetKeys = ["date", "time", "title", "note", "position", "rank", "signer", "fields"];
const validText = (value: unknown): value is string => typeof value === "string" && value.length <= 256 * 1024
  && !/[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(value.replace(/[\r\n\t]/gu, ""));
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

export function restoreJournalSheets(value: unknown): Record<string, JournalSheet> | undefined {
  if (value === undefined) return undefined;
  const invalid = (): never => { throw new Error("Пошкоджено дані ЖБД за добу. Попередні дані не змінено."); };
  if (!record(value) || Object.keys(value).length > 4_000) return invalid();
  const result: Record<string, JournalSheet> = {};
  for (const [date, sheet] of Object.entries(value)) {
    if (!validCrewDate(date) || !record(sheet)
      || Object.keys(sheet).some((key) => key !== "manual" && !sheetKeys.includes(key))
      || !sheetKeys.every((key) => Object.hasOwn(sheet, key)) || sheet.date !== date
      || typeof sheet.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/u.test(sheet.time)
      || !validText(sheet.title) || !validText(sheet.note) || !validText(sheet.rank)
      || !validText(sheet.position) || !validText(sheet.signer) || !record(sheet.fields)
      || Object.keys(sheet.fields).length !== headings.length) return invalid();
    const oldNumber = Object.hasOwn(sheet.fields, "9.1") && !Object.hasOwn(sheet.fields, "10.1");
    const manual = oldNumber && Array.isArray(sheet.manual)
      ? sheet.manual.map((key) => key === "9.1" ? "10.1" : key) : sheet.manual;
    if (manual !== undefined && (!Array.isArray(manual) || manual.length > editableKeys.length
      || Array.from(manual).some((key) => !editableKeys.includes(key)) || new Set(manual).size !== manual.length)) return invalid();
    const fields: Record<string, string> = {};
    for (const { id, defaultText } of headings) {
      const key = oldNumber && id === "10.1" ? "9.1" : id;
      const text = sheet.fields[key];
      if (!Object.hasOwn(sheet.fields, key) || !validText(text)) return invalid();
      const body = id === "10" || id === "10.1" ? withoutOldHeading(text) : text;
      fields[id] = text && !body ? defaultText ?? "" : body;
    }
    result[date] = { date, time: sheet.time, title: sheet.title, note: sheet.note, rank: sheet.rank,
      position: sheet.position, signer: sheet.signer, fields, ...(manual === undefined ? {} : { manual: [...manual] }) };
  }
  return result;
}
