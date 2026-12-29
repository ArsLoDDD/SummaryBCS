import { paymentAliasLookup } from "./paymentAliases";
import { validCrewDate } from "./crewRegister";
import { LOCATIONS } from "./structure";
import { paymentServiceDays, type BcsPaymentPerson, type BcsPaymentSnapshot, type PaymentRosterPerson } from "./paymentSources";
import type { PbdParticipant, PbdWorkspaceState } from "./pbdModel";
import { pbdPeriodBounds, type PbdMember, type PbdPeriod } from "./pbdStructured";
import { hasManualPaymentDay, paymentBcsEvidence, paymentDays, type AutomaticPaymentDay, type LegacyPbdPaymentHold, type PaymentCategory, type PaymentMonth, type PaymentPerson, type PaymentStatus, type PbdPaymentEvidence } from "./paymentsModel";

interface Identity {
  sourceKey: string; fullName: string; rank: string; position: string; unitName: string;
  category?: PaymentCategory;
}
interface Interval { start: string; end: string }
interface Candidate { person: Identity; date: string; group: string }
interface Fact {
  person: Identity; date: string; status: PaymentStatus; source: "pbd" | "bcs";
  priority: number; details: string; sourceId: string; exclusion?: boolean;
  interval?: Interval; workKey?: string; sourceIds?: string[];
  legacyPbdHold?: LegacyPbdPaymentHold; legacyPbdPriority?: true; bcsLocation?: string;
}
const canonical = (value: string) => value.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk");
const isTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(value);
const stamp = (date: string, time: string) => date + "T" + time;
const identityKey = (person: Identity) => JSON.stringify([person.sourceKey, canonical(person.fullName)]);
const knownLocations = new Set(LOCATIONS.map(canonical));
const dateLabel = (date: string) => date.split("-").reverse().join(".");
const sourceGroup = (fact: Fact) => fact.sourceId.split(":").slice(0, 2).join(":");

function pbdIdentity(person: PbdParticipant): Identity {
  // PBD snapshots intentionally contain both the mutable roster address and
  // the selected person's name. Never identify a replacement by slot alone.
  const suffix = "|" + person.fullName.trim();
  const sourceKey = person.id.endsWith(suffix) ? person.id.slice(0, -suffix.length) : person.id;
  return { sourceKey, fullName: person.fullName.trim(), rank: person.rank, position: person.position, unitName: person.unitName, ...(person.category ? { category: person.category } : {}) };
}
function validPeriods(periods: readonly PbdPeriod[], reportDate: string, label: string, warnings: Set<string>): Interval[] {
  const bounds = pbdPeriodBounds(reportDate);
  const minimum = stamp(bounds.startDate, bounds.startTime); const maximum = stamp(bounds.endDate, bounds.endTime);
  const result: Interval[] = [];
  if (!periods.length) warnings.add(`${label}: немає фактичного періоду участі; виплату з цього запису не визначено.`);
  for (const period of periods) {
    const start = stamp(period.startDate, period.startTime); const end = stamp(period.endDate, period.endTime);
    if (!validCrewDate(period.startDate) || !validCrewDate(period.endDate) || !isTime(period.startTime) || !isTime(period.endTime) || start > end || start < minimum || end > maximum) {
      warnings.add(`${label}: некоректний період участі або він виходить за межі доби ПБД 18:01–18:00; цей період не враховано.`);
    } else result.push({ start, end });
  }
  return result;
}
function intersectedDates(interval: Interval, days: readonly string[], today: string): string[] {
  return days.filter((date) => date <= today && interval.start <= date + "T23:59" && interval.end >= date + "T00:00");
}
function fromBcs(person: BcsPaymentPerson, date: string, warnings: Set<string>): Omit<Fact, "person" | "date" | "sourceId" | "source"> {
  const location = canonical(person.location); const label = `${dateLabel(date)}, ${person.fullName}`;
  const fact = paymentBcsEvidence(date, person.location, person.note);
  if (!fact.exclusion && !knownLocations.has(location) && location !== "АЛКО") warnings.add(`${label}: ${location ? "невідоме" : "порожнє"} місцезнаходження у БЧС. За правилом для решти складу враховано 30 лише за цю дату; уточніть поле БЧС.`);
  return { ...fact, bcsLocation: person.location.trim() };
}
function boundedDetails(value: string): string {
  const shortened = value.slice(0, 32766);
  return /[\uD800-\uDBFF]$/u.test(shortened) ? shortened.slice(0, -1) : shortened;
}
function stableId(key: string): string {
  // Stable, local snapshot ID: refreshing identical evidence is idempotent and
  // does not create a new historical person on every render.
  let hash = 2166136261;
  for (let index = 0; index < key.length; index += 1) hash = Math.imul(hash ^ key.charCodeAt(index), 16777619);
  return "source-" + (hash >>> 0).toString(16);
}

/** Rebuild source facts, never mutate operational data or manual decisions.
 * No snapshot is treated as proof for an unrecorded day or for a future day.
 * These are the prototype's remuneration rules, not an independent legal rulebook.
 */
export function refreshPaymentAutomatic(
  month: PaymentMonth,
  pbdWorkspace: PbdWorkspaceState | null,
  bcsSnapshots: Record<string, BcsPaymentSnapshot>,
  todayISO: string,
  options: { preserveUnavailablePbd?: boolean; roster?: readonly PaymentRosterPerson[] | null } = {},
): { month: PaymentMonth; warnings: string[] } {
  if (!validCrewDate(todayISO)) throw new Error("Вкажіть коректну поточну дату для розрахунку виплат.");
  const days = paymentDays(month.month); const allowed = new Set(days);
  const warnings = new Set<string>(); const facts: Fact[] = []; const metadata = new Map<string, Identity>();
  const candidates = new Map<string, Candidate>();
  const observe = (person: Identity, date: string, group: string) => {
    if (allowed.has(date) && date <= todayISO && person.fullName.trim()) candidates.set(JSON.stringify([group, date, identityKey(person)]), { person, date, group });
  };
  const add = (fact: Fact) => {
    if (allowed.has(fact.date) && fact.date <= todayISO && fact.person.fullName.trim()) { facts.push(fact); observe(fact.person, fact.date, sourceGroup(fact)); }
  };

  // Expand only this month. The last visible BCS value and the day selected
  // in the editor are never evidence for a battalion service card.
  const actualDays = days.filter((date) => date <= todayISO);
  const aliases = paymentAliasLookup(month.people);
  const managedNames = new Set(month.people.filter((person) => person.staffSince !== undefined).map((person) => canonical(person.fullName)));
  const currentNames = new Set<string>();
  const serviceFact = (person: BcsPaymentPerson, date: string, location: string | null) => {
    const sourceId = `service:${date}:${person.sourceKey}`;
    if (location === null) {
      const details = `${dateLabel(date)}, ${person.fullName}: в історії є різні стани за один день. Перевірте картку або встановіть значення вручну.`;
      warnings.add(details);
      add({ person, date, source: "bcs", sourceId, status: "ПУСТО", priority: 950, exclusion: true, details });
    } else {
      const fact = fromBcs({ ...person, location, note: "" }, date, warnings);
      add({ ...fact, person, date, source: "bcs", sourceId });
    }
  };
  for (const person of options.roster ?? []) {
    if (person.legacyBattalion && actualDays.length) {
      warnings.add(`${person.fullName}: не вказано дату зарахування та історію. Для нових днів додайте статус у картці або імпортуйте БЧС підрозділу.`);
    }
    if (!person.service) continue;
    currentNames.add(canonical(person.fullName));
    managedNames.add(canonical(person.fullName));
    for (const [date, location] of paymentServiceDays(person.service, actualDays)) serviceFact(person, date, location);
  }
  // Keep an already calculated person's evidence while the editor is busy
  // or after removal. An available, empty card explicitly revokes old events.
  for (const person of month.people) {
    if (person.staffSince === undefined || currentNames.has(canonical(person.fullName))) continue;
    for (const [date, day] of Object.entries(person.automaticDays ?? {})) {
      if (allowed.has(date) && date <= todayISO && day.sourceIds.some((id) => id.startsWith("service:"))) {
        serviceFact({ ...person, location: "", note: "" }, date, day.bcsLocation ?? null);
      }
    }
  }

  // BCS records exactly its selected day. Old range metadata is readable in
  // saved archives but never expanded into attendance, including after reload.
  for (const [date, snapshot] of Object.entries(bcsSnapshots).sort(([left], [right]) => left.localeCompare(right))) {
    if (!allowed.has(date) || date > todayISO || snapshot.date !== date || snapshot.version !== 1 || !["export", "confirmed", "live"].includes(snapshot.origin)) continue;
    for (const person of snapshot.people) {
      if (person.fromHistory && managedNames.has(canonical(aliases(person)?.fullName ?? person.fullName))) continue;
      metadata.set(identityKey(person), person);
      observe(person, date, `bcs:${date}`);
      const fact = fromBcs(person, date, warnings);
      add({ ...fact, person, date, source: "bcs", sourceId: `bcs:${date}:${person.sourceKey}` });
    }
  }

  if (pbdWorkspace === null && options.preserveUnavailablePbd) for (const person of month.people) for (const [date, automatic] of Object.entries(person.automaticDays ?? {})) {
    if (!allowed.has(date) || date > todayISO) continue;
    const identity: Identity = { sourceKey: person.sourceKey, fullName: person.fullName, rank: person.rank, position: person.position, unitName: person.unitName, category: person.category };
    const evidence = automatic.pbdEvidence;
    if (evidence) {
      if (evidence.legacy) warnings.add(`${dateLabel(date)}, ${person.fullName}: ПБД недоступне; збережено останню підставу ПБД зі старої чернетки. Точний пріоритет у старому форматі відсутній; перевірте після завантаження ПБД.`);
      add({ person: identity, date, status: evidence.status, source: "pbd", priority: evidence.priority, details: evidence.details, sourceId: evidence.sourceIds[0], sourceIds: [...evidence.sourceIds], ...(evidence.legacy ? { legacyPbdPriority: true } : {}) });
    } else if (!automatic.legacyPbdHold && automatic.source === "pbd" && ["БР", "БР30"].includes(automatic.status)) {
      const sourceIds = automatic.sourceIds.filter((id) => id.startsWith("pbd:"));
      if (!sourceIds.length) sourceIds.push(`pbd:${date}:legacy:${person.id}`);
      warnings.add(`${dateLabel(date)}, ${person.fullName}: ПБД недоступне; збережено останню підставу ПБД зі старої чернетки. Точний пріоритет у старому форматі відсутній; перевірте після завантаження ПБД.`);
      add({ person: identity, date, status: automatic.status, source: "pbd", priority: automatic.status === "БР" ? 900 : 600, details: automatic.details, sourceId: sourceIds[0], sourceIds, legacyPbdPriority: true });
    } else if (automatic.legacyPbdHold || automatic.sourceIds.some((id) => id.startsWith("pbd:"))) {
      // Old mixed records contain only the final BCS result, not the defeated
      // PBD rate. Do not manufacture the missing independent proof. A newly
      // recorded absence still has higher priority (950); otherwise hold the
      // old decision until the authoritative PBD can be read again.
      warnings.add(`${dateLabel(date)}, ${person.fullName}: ПБД недоступне, а старий запис змішує підстави БЧС і ПБД без окремого знімка. Попередній результат збережено до перевірки ПБД; нова підтверджена відсутність без ДВ має пріоритет.`);
      const previous = automatic.legacyPbdHold ?? automatic;
      const hold: LegacyPbdPaymentHold = { status: previous.status, source: previous.source, details: previous.details, sourceIds: [...previous.sourceIds] };
      add({ person: identity, date, status: hold.status, source: hold.source, priority: 949, details: hold.details, sourceId: `legacy:${date}:${person.id}`, sourceIds: [...hold.sourceIds], legacyPbdHold: hold });
    }
  }

  for (const [reportDate, day] of Object.entries(pbdWorkspace?.days ?? {}).sort(([left], [right]) => left.localeCompare(right))) {
    if (!validCrewDate(reportDate) || day.date !== reportDate || reportDate > todayISO || !day.structured) continue;
    const bounds = pbdPeriodBounds(reportDate);
    if (bounds.endDate < days[0] || bounds.startDate > days[days.length - 1]) continue;
    const structured = day.structured;
    const addPeriods = (member: PbdMember, intervals: Interval[], status: PaymentStatus, priority: number, details: string, id: string, workKey: string) => {
      if (member.included === false) return;
      for (const interval of intervals) for (const date of intersectedDates(interval, days, todayISO)) add({ person: pbdIdentity(member.person), date, status, priority, details: `ПБД ${dateLabel(reportDate)}: ${details} Період: ${interval.start.replace("T", " ")} — ${interval.end.replace("T", " ")}.`, source: "pbd", sourceId: id, interval, workKey });
    };
    if (structured.modes.flight_operations === "structured") for (const strip of structured.strips) for (const crew of strip.crews) {
      const label = `ПБД ${dateLabel(reportDate)}, екіпаж «${crew.crewName || "без назви"}»`;
      const flights = crew.flightState === "recorded" ? crew.flights.filter((flight) => {
        const at = stamp(flight.date, flight.time);
        const valid = validCrewDate(flight.date) && isTime(flight.time) && at >= stamp(bounds.startDate, bounds.startTime) && at <= stamp(bounds.endDate, bounds.endTime);
        if (!valid) warnings.add(`${label}: некоректну дату або час вильоту не враховано.`);
        return valid;
      }) : [];
      if (crew.dutyTask !== "propertyGuard" && crew.flightState === "unconfirmed") warnings.add(`${label}: вильоти ще не підтверджено; з коректного періоду враховано лише присутність, без підстави на 100.`);
      const place = `екіпаж «${crew.crewName || "без назви"}», позиція «${crew.positionName || "не вказано"}»${strip.name ? ", смуга «" + strip.name + "»" : ""}`;
      for (const member of crew.members) {
        if (member.included === false) continue;
        const intervals = validPeriods(member.periods, reportDate, label + ", " + member.person.fullName, warnings);
        for (const interval of intervals) for (const date of intersectedDates(interval, days, todayISO)) observe(pbdIdentity(member.person), date, `pbd:${reportDate}`);
        const workKey = `crew:${crew.sourceCrewId || canonical(crew.crewName)}:${crew.sourcePositionId || canonical(crew.positionName)}`;
        if (crew.dutyTask === "propertyGuard") {
          if (crew.inBro === undefined) warnings.add(`${label}: для охорони майна не підтверджено, чи позиція в БРО; підставу 100/30 з цього завдання не визначено.`);
          else addPeriods(member, intervals, crew.inBro ? "БР" : "БР30", crew.inBro ? 800 : 500, `${place}; бойове чергування та охорона майна; ${crew.inBro ? "у БРО — 100" : "поза БРО — 30"}.`, `pbd:${reportDate}:crew:${crew.id}:${member.id}:guard`, workKey);
        } else addPeriods(member, intervals, "БР30", 600, `${place}; фактична присутність на позиції — 30 без підтвердженого особистого вильоту цього дня.`, `pbd:${reportDate}:crew:${crew.id}:${member.id}:presence`, workKey);
        for (const date of days.filter((date) => date <= todayISO)) {
          const personalFlights = new Set(flights.filter((flight) => flight.date === date && intervals.some((interval) => stamp(flight.date, flight.time) >= interval.start && stamp(flight.date, flight.time) <= interval.end)).map((flight) => stamp(flight.date, flight.time)));
          for (const at of personalFlights) add({ person: pbdIdentity(member.person), date, status: "БР", priority: 900, source: "pbd", sourceId: `pbd:${reportDate}:crew:${crew.id}:${member.id}:flight:${at}`, details: `ПБД ${dateLabel(reportDate)}: ${place}; ${dateLabel(date)} вильотів під час особистої участі: ${personalFlights.size} (${[...personalFlights].map((time) => time.slice(11)).join(", ")}) — 100 незалежно від БРО.`, workKey, interval: { start: at, end: at } });
        }
      }
    }
    for (const duty of structured.duties) {
      if (structured.modes[duty.kind === "command" ? "command_duties" : "guard_duties"] !== "structured" || !duty.person) continue;
      const name = duty.kind === "command" ? "управління боєм" : "охорона КСП";
      const label = `ПБД ${dateLabel(reportDate)}, ${name}, ${duty.person.fullName}`;
      const intervals = validPeriods(duty.periods, reportDate, label, warnings);
      for (const interval of intervals) for (const date of intersectedDates(interval, days, todayISO)) observe(pbdIdentity(duty.person), date, `pbd:${reportDate}`);
      if (duty.inBro === undefined) { warnings.add(`${label}: не підтверджено, чи КСП у БРО; підставу 100/30 з цього завдання не визначено.`); continue; }
      addPeriods({ id: duty.id, person: duty.person, periods: [], role: "task" }, intervals, duty.inBro ? "БР" : "БР30", duty.inBro ? 780 : 480, `${name}, КСП «${duty.kspName || "без назви"}»; ${duty.inBro ? "у БРО — 100" : "поза БРО — 30"}.`, `pbd:${reportDate}:duty:${duty.id}`, `ksp:${duty.kind}:${duty.sourcePositionId || canonical(duty.kspName)}`);
    }
    for (const event of structured.events) {
      if (!event.included || event.overrideText !== null || !["recon", "arrangement", "kspCommand", "kspGuard"].includes(event.kind)) continue;
      const at = stamp(event.date, event.time); const label = `ПБД ${dateLabel(reportDate)}, подія ${event.id}`;
      if (!validCrewDate(event.date) || !isTime(event.time) || at < stamp(bounds.startDate, bounds.startTime) || at > stamp(bounds.endDate, bounds.endTime) || !["start", "continue", "finish"].includes(event.phase)) { warnings.add(`${label}: для фактичної події потрібні коректні дата, час і фаза виконання; її не враховано.`); continue; }
      const name = event.kind === "recon" ? "рекогностування" : event.kind === "arrangement" ? "облаштування" : event.kind === "kspGuard" ? "охорона КСП" : "управління боєм";
      if (event.inBro === undefined) warnings.add(`${label}, ${name}: не підтверджено БРО; підставу 100/30 з цього завдання не визначено.`);
      for (const member of event.members) {
        if (member.included === false) continue;
        const intervals = validPeriods(member.periods, reportDate, label + ", " + member.person.fullName, warnings).filter((interval) => {
          if (event.phase === "start" && interval.start < at || event.phase === "finish" && interval.end > at) { warnings.add(`${label}, ${member.person.fullName}: період участі суперечить часу початку/завершення події; цей період не враховано.`); return false; }
          return true;
        });
        for (const interval of intervals) for (const date of intersectedDates(interval, days, todayISO)) observe(pbdIdentity(member.person), date, `pbd:${reportDate}`);
        if (event.inBro === undefined) continue;
        const ksp = event.kind === "kspCommand" || event.kind === "kspGuard";
        const role = member.role === "guard" && !ksp ? "; охорона залучених до завдання" : "";
        addPeriods(member, intervals, event.inBro ? "БР" : "БР30", event.inBro ? ksp ? 780 : 800 : ksp ? 480 : 500, `${name}${role}, ${event.locationKind === "area" ? "смуга «" + event.workStrip : "позиція «" + event.positionName}»; ${event.inBro ? "у БРО — 100" : "поза БРО — 30"}.`, `pbd:${reportDate}:event:${event.id}:${member.id}`, `${event.kind}:${event.sourcePositionId || canonical(event.positionName || event.workStrip)}`);
      }
    }
  }

  // A name is only a fallback when it is unique in both the target and the
  // evidence for that date. Shared names never silently receive each other's pay.
  const namesBySource = new Map<string, Set<string>>();
  for (const candidate of candidates.values()) {
    const key = candidate.group + "|" + canonical(candidate.person.fullName);
    const identities = namesBySource.get(key) ?? new Set<string>(); identities.add(identityKey(candidate.person)); namesBySource.set(key, identities);
  }
  const people = month.people.map((person): PaymentPerson => ({ ...person, days: { ...person.days }, automaticDays: {} }));
  const peopleByName = new Map<string, PaymentPerson[]>(); const peopleByIdentity = new Map<string, PaymentPerson[]>();
  const indexPerson = (person: PaymentPerson) => {
    const name = canonical(person.fullName); const key = identityKey(person);
    peopleByName.set(name, [...peopleByName.get(name) ?? [], person]);
    peopleByIdentity.set(key, [...peopleByIdentity.get(key) ?? [], person]);
  };
  people.forEach(indexPerson);
  const usedIds = new Set(people.map((person) => person.id));
  const identities = new Map<string, PaymentPerson>();
  const sourceCategories = new Map<string, Set<PaymentCategory>>();
  const assigned = new Map<string, Map<string, Fact[]>>();
  for (const candidate of candidates.values()) {
    const name = canonical(candidate.person.fullName); const key = identityKey(candidate.person); const lookupKey = candidate.group + "|" + key;
    let person = identities.get(lookupKey);
    if (!person) {
      const exact = peopleByIdentity.get(key) ?? [];
      const byName = peopleByName.get(name) ?? [];
      // A slot move between two independent snapshots is not proof of two
      // people. Ambiguity means simultaneous namesakes within one source.
      const ambiguousSource = (namesBySource.get(candidate.group + "|" + name)?.size ?? 0) > 1;
      if (exact.length === 1) person = exact[0];
      else if (!exact.length) person = aliases(candidate.person, !ambiguousSource) ?? (byName.length === 1 && !ambiguousSource ? byName[0] : undefined);
      if (!person && (byName.length || ambiguousSource)) { warnings.add(`${dateLabel(candidate.date)}, ${candidate.person.fullName}: неоднозначне зіставлення однофамільців; виплату з цього джерела не призначено. Перевірте записи осіб.`); continue; }
      if (!person) {
        const bcsMetadata = metadata.get(key);
        if (people.length >= 10000) { warnings.add("У місяці вже 10000 осіб: додавання історичних осіб з джерел призупинено. Початкові записи збережено."); continue; }
        let id = stableId(key); let suffix = 0;
        while (usedIds.has(id)) id = stableId(key) + "-" + String(++suffix);
        person = { id, sourceKey: candidate.person.sourceKey, sourceName: name, fullName: candidate.person.fullName, rank: candidate.person.rank, position: candidate.person.position, unitName: candidate.person.unitName, category: bcsMetadata?.category ?? candidate.person.category ?? "regular", taxId: "", includedInReport: true, days: {}, discipline: "", automaticDays: {} };
        if (!bcsMetadata?.category && !candidate.person.category) warnings.add(`${candidate.person.fullName}: історичну особу відновлено з ПБД, але категорії штатний/прикомандирований там немає. Перевірте категорію у картці виплат перед рапортом.`);
        people.push(person);
        usedIds.add(person.id); indexPerson(person);
      }
      identities.set(lookupKey, person);
    }
    if (candidate.person.category) {
      const categories = sourceCategories.get(person.id) ?? new Set<PaymentCategory>(); categories.add(candidate.person.category); sourceCategories.set(person.id, categories);
    }
  }
  for (const person of people) {
    const categories = sourceCategories.get(person.id);
    if (categories && (categories.size > 1 || !categories.has(person.category))) warnings.add(`${person.fullName}: категорія обліку у джерелах змінювалася або відрізняється від обраної категорії місяця. Збережено категорію картки виплат; перевірте її перед рапортом. Автоматичного поділу особи на категорії всередині місяця немає.`);
  }
  for (const fact of facts) {
    const person = identities.get(sourceGroup(fact) + "|" + identityKey(fact.person));
    if (!person) continue;
    if (person.staffSince && fact.date < person.staffSince) {
      warnings.add(`${person.fullName}: є записи раніше за дату зарахування до штату (${dateLabel(person.staffSince)}). Їх не враховано в автоматичному розрахунку.`);
      continue;
    }
    const personFacts = assigned.get(person.id) ?? new Map<string, Fact[]>();
    const dateFacts = personFacts.get(fact.date) ?? []; dateFacts.push(fact); personFacts.set(fact.date, dateFacts); assigned.set(person.id, personFacts);
  }
  for (const person of people) for (const [date, daily] of assigned.get(person.id) ?? []) {
    // An explicit service-card correction replaces only this person's old BCS
    // observation for this date. Keep independent PBD and all other dates.
    const current = daily.find((fact) => fact.sourceId.startsWith("service:"));
    let entries = daily;
    if (current && daily.length > 1) {
      entries = daily.filter((fact) => {
        if (!fact.sourceId.startsWith("bcs:")) return true;
        if (fact.bcsLocation !== current.bcsLocation) warnings.add(`${dateLabel(date)}, ${person.fullName}: статус в історії відрізняється від попереднього БЧС. Враховано статус із картки. Перевірте запис.`);
        return false;
      });
    }
    const exclusion = entries.find((fact) => fact.source === "bcs" && fact.exclusion);
    const pbdWork = entries.filter((fact) => fact.source === "pbd" && !fact.legacyPbdHold);
    const actualHundred = pbdWork.some((fact) => fact.status === "БР");
    if (exclusion && pbdWork.length) warnings.add(`${dateLabel(date)}, ${person.fullName}: конфлікт БЧС та ПБД — одночасно зазначено позначку стану БЧС і участь у ПБД. ${actualHundred ? "Враховано підтверджену роботу на 100; позначку БЧС збережено для перевірки." : "Враховано позначку БЧС; сама присутність у ПБД без підстави на 100 її не перекриває."} Ручне рішення залишається можливим.`);
    for (let index = 0; index < pbdWork.length; index += 1) {
      const left = pbdWork[index];
      if (!left.interval) continue;
      if (pbdWork.slice(index + 1).some((right) => right.interval && right.workKey !== left.workKey && left.interval!.start <= right.interval.end && right.interval.start <= left.interval!.end)) { warnings.add(`${dateLabel(date)}, ${person.fullName}: у ПБД перетинаються періоди різних завдань/позицій. Перевірте фактичне залучення; день не подвоюється.`); break; }
    }
    // A roster presence in PBD is not proof that a leave/medical marker is wrong.
    // Only confirmed work at the 100 rate may supersede those five BCS markers.
    const eligible = pbdWork.length && (!exclusion || actualHundred) ? pbdWork : entries;
    const maximum = eligible.reduce((highest, fact) => Math.max(highest, fact.priority), 0);
    const selected = eligible.filter((fact) => fact.priority === maximum);
    const conflicting = new Set(selected.map((fact) => fact.status)).size > 1;
    if (conflicting) warnings.add(`${dateLabel(date)}, ${person.fullName}: суперечливі рівнозначні джерела; автоматично нуль до уточнення або ручного рішення.`);
    const references = (rows: readonly Fact[]) => [...new Set(rows.flatMap((fact) => fact.sourceIds ?? [fact.sourceId]).map((id) => id.length <= 2048 ? id : boundedDetails(id.slice(0, 2000)) + ":" + stableId(id)))];
    const sourceIds = references(entries);
    if (sourceIds.length > 1000) warnings.add(`${dateLabel(date)}, ${person.fullName}: забагато джерел одного дня; показано перші 1000 посилань, день враховано один раз.`);
    const selectedDetails = [...new Set(selected.map((fact) => fact.details))];
    const additionalDetails = [...new Set(entries.filter((fact) => !selected.includes(fact)).map((fact) => fact.details))];
    let pbdEvidence: PbdPaymentEvidence | undefined;
    if (pbdWork.length) {
      const priority = pbdWork.reduce((highest, fact) => Math.max(highest, fact.priority), 0);
      const winning = pbdWork.filter((fact) => fact.priority === priority);
      const other = pbdWork.filter((fact) => fact.priority !== priority);
      pbdEvidence = { status: new Set(winning.map((fact) => fact.status)).size > 1 ? "ПУСТО" : winning[0].status, priority, details: boundedDetails([...new Set([...winning, ...other].map((fact) => fact.details))].join("\n")), sourceIds: references(pbdWork).filter((id) => id.startsWith("pbd:")).slice(0, 1000), ...(winning.some((fact) => fact.legacyPbdPriority) ? { legacy: true } : {}) };
    }
    const legacyPbdHold = entries.find((fact) => fact.legacyPbdHold)?.legacyPbdHold;
    const bcsLocation = entries.find((fact) => fact.source === "bcs" && fact.bcsLocation)?.bcsLocation;
    const automatic: AutomaticPaymentDay = { status: conflicting ? "ПУСТО" : selected[0].status, source: selected[0].source, details: boundedDetails([...selectedDetails, ...(additionalDetails.length ? ["Інші підтверджені дані за день (не визначають ставку):", ...additionalDetails] : []), ...(exclusion && pbdWork.length ? [actualHundred ? "УВАГА: враховано підтверджену роботу на 100; суперечливий стан БЧС потребує перевірки." : "УВАГА: враховано позначку БЧС; присутність у ПБД без підстави на 100 потребує перевірки."] : [])].join("\n")), sourceIds: sourceIds.slice(0, 1000), ...(pbdEvidence ? { pbdEvidence } : {}), ...(legacyPbdHold ? { legacyPbdHold } : {}), ...(bcsLocation ? { bcsLocation } : {}) };
    person.automaticDays![date] = automatic;
  }
  for (const person of people) {
    if (person.staffSince === undefined || !actualDays.length) continue;
    if (!person.staffSince) {
      warnings.add(`${person.fullName}: не вказано дату зарахування до штату. Враховано лише датовані записи та ручні рішення.`);
      continue;
    }
    const missing = actualDays.filter((date) => person.baseline30Windows?.some((window) => date >= window.from && date <= window.through)
      && !person.automaticDays?.[date] && !hasManualPaymentDay(person, date) && !person.discipline);
    if (missing.length) warnings.add(`${person.fullName}: немає підтвердження БЧС або ПБД за дні ${missing.map((date) => date.slice(-2)).join(", ")}. Застосовано базове 30. Перевірте історію.`);
  }
  return { month: { ...month, people: [...people.filter((person) => person.category === "regular"), ...people.filter((person) => person.category !== "regular")] }, warnings: [...warnings] };
}
