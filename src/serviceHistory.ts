import { displayCrewDate, validCrewDate } from "./crewRegister";
import { LOCATIONS, type PersonInput } from "./structure";

export interface ServiceEvent {
  id: string;
  date: string;
  through?: string;
  time?: string;
  location?: string;
  territory?: string;
  note?: string;
  source: "manual" | "import" | "bcs";
}

type Fields = Pick<PersonInput, "staffSince" | "territory" | "serviceHistory">;

function field(value: unknown, max: number, label: string): string {
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > max || /[\p{Cs}\ufffe\uffff]/u.test(value)
    || /\p{Cc}/u.test(max === 1000 ? value.replace(/[\r\n\t]/g, "") : value)) {
    throw new Error(`Перевірте поле «${label}» (до ${max} символів).`);
  }
  return value.trim();
}

function order(a: ServiceEvent, b: ServiceEvent) {
  const left = a.date + (a.time ?? "");
  const right = b.date + (b.time ?? "");
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The same checks apply to card edits, old drafts and transferred data. An empty
 * history is distinct from a legacy card which never collected daily evidence. */
export function serviceFields(value: unknown): Fields {
  if (!value || typeof value !== "object") return {};
  const raw = value as Record<string, unknown>;
  const staffSince = field(raw.staffSince, 10, "У штаті з");
  if (staffSince && !validCrewDate(staffSince)) throw new Error("Перевірте дату зарахування до штату.");
  const territory = field(raw.territory, 250, "Територіальне місце");
  const result: Fields = { ...(staffSince && { staffSince }), ...(territory && { territory }) };
  if (raw.serviceHistory === undefined) return result;
  if (!Array.isArray(raw.serviceHistory) || raw.serviceHistory.length > 20000) throw new Error("Перевірте історію служби.");
  const ids = new Set<string>();
  const history = raw.serviceHistory.map((entry): ServiceEvent => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Некоректний запис історії.");
    const id = field(entry.id, 100, "Код запису");
    const source = entry.source;
    if (!id || ids.has(id) || !["manual", "import", "bcs"].includes(source)) throw new Error("Некоректний або повторний запис історії.");
    ids.add(id);
    const date = field(entry.date, 10, "Дата події");
    const through = field(entry.through, 10, "Кінець періоду");
    const time = field(entry.time, 5, "Час");
    const location = field(entry.location, 250, "Статус БЧС");
    const place = field(entry.territory, 250, "Територіальне місце");
    const note = field(entry.note, 1000, "Подія");
    if (!validCrewDate(date)) throw new Error("Вкажіть дату кожної події.");
    if (through && (!validCrewDate(through) || through < date || !location)) {
      throw new Error("Для періоду виберіть статус БЧС і кінцеву дату, не ранішу за початкову.");
    }
    if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("Перевірте час події.");
    if (location && !LOCATIONS.includes(location)) throw new Error("Оберіть статус із переліку БЧС.");
    if (!location && !place && !note) throw new Error("Вкажіть статус, місце або опис події.");
    return { id, source, date, ...(through && through !== date && { through }), ...(time && { time }),
      ...(location && { location }), ...(place && { territory: place }), ...(note && { note }) };
  }).sort(order);
  let end = "";
  for (const event of history) {
    if (!event.location) continue;
    if (end >= event.date) throw new Error(`На ${displayCrewDate(event.date)} вже є статус БЧС. Уточніть період або додайте подію без статусу.`);
    end = event.through ?? event.date;
  }
  return { ...result, serviceHistory: history };
}

export function serviceDayStatus(person: PersonInput, date: string) {
  return person.serviceHistory?.find((e) => e.location && e.date <= date && date <= (e.through ?? e.date));
}

function shiftDay(date: string, amount: number) {
  return new Date(Date.parse(date) + amount * 86400000).toISOString().slice(0, 10);
}

function compact(history: ServiceEvent[]) {
  const result: ServiceEvent[] = [];
  let previous: ServiceEvent | undefined;
  for (const event of history.sort(order)) {
    if (event.location && event.source === "import" && !event.time && !event.territory && !event.note) {
      if (previous && previous.location === event.location && shiftDay(previous.through ?? previous.date, 1) === event.date) {
        previous.through = event.through ?? event.date;
        continue;
      }
      previous = { ...event };
      result.push(previous);
    } else {
      if (event.location) previous = undefined;
      result.push(event);
    }
  }
  return result;
}

/** An import confirms exactly one report day. A correction inside an imported
 * range must keep evidence on both sides, including across month boundaries. */
export function recordServiceDay(person: PersonInput, date: string, location: string, source: "bcs" | "import"): PersonInput {
  if (!validCrewDate(date)) throw new Error("Перевірте дату БЧС перед збереженням статусу.");
  if (location && !LOCATIONS.includes(location)) throw new Error("Оберіть статус із переліку БЧС.");
  const history = person.serviceHistory ?? [];
  const old = serviceDayStatus(person, date);
  if (old?.location === location || (!old && !location)) return person;
  if (old?.source === "manual") throw new Error(`На ${displayCrewDate(date)} вже задано ручний статус. Відредагуйте його в історії людини.`);
  const next = history.filter((e) => e !== old);
  if (old && old.date < date) {
    const end = shiftDay(date, -1);
    next.push({ ...old, through: end === old.date ? undefined : end });
  }
  if (old?.through && old.through > date) {
    const start = shiftDay(date, 1);
    next.push({ ...old, id: crypto.randomUUID(), date: start, through: start === old.through ? undefined : old.through });
  }
  if (location) next.push({ id: crypto.randomUUID(), date, location, source });
  return { ...person, serviceHistory: compact(next) };
}

export function saveServiceCard(before: PersonInput | undefined, draft: PersonInput, date: string): PersonInput {
  const base = { ...draft };
  delete base.staffSince;
  delete base.territory;
  delete base.serviceHistory;
  let person = { ...base, ...serviceFields(draft) };
  if (before?.staffSince && !person.staffSince && !person.serviceHistory) person.serviceHistory = [];
  const explicit = serviceDayStatus(person, date);
  if (person.location !== (before?.location ?? "")) {
    person = recordServiceDay(person, date, person.location, "bcs");
  } else if (explicit && explicit.location !== (before && serviceDayStatus(before, date)?.location)) {
    person.location = explicit.location!;
  }
  if (person.territory && before?.territory !== person.territory) {
    if (!validCrewDate(date)) throw new Error("Вкажіть дату БЧС для зміни місця.");
    const history = person.serviceHistory ?? [];
    if (!history.some((e) => e.date === date && e.territory === person.territory)) {
      person.serviceHistory = [...history, { id: crypto.randomUUID(), date, territory: person.territory, source: "bcs" as const }].sort(order);
    }
  }
  return person;
}
