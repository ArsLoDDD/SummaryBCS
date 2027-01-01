import { visiblePayRow } from "./summaryPayRemoval";
import { validCrewDate } from "./crewRegister";
import { validateReportPerson, type PayReportPerson } from "./summaryPayPerson";
import { currentBcsPaymentDate } from "./paymentSources";
import { currentPaymentMonth, isPaymentDayMarker, paymentBcsEvidence, paymentBcsStatusLabel,
  paymentDays, type PaymentDayChoice } from "./paymentsModel";
import { LOCATIONS } from "./structure";
import { payInService, payUnitOnDate, validatePayProfile } from "./summaryPayPeriods";
import { payPersonId, paySourceKey, validPayChoice } from "./summaryPayStorage";
import type { PayBcsFile, PayBcsPerson, PayCell, PayEditorRow, PayFile, PayPbdFact, PayPlacement, PayProfile, PayRow, SummaryPayState } from "./summaryPayTypes";

export { restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
export function newSummaryPay(): SummaryPayState {
  return { version: 1, month: currentPaymentMonth(), defaultStart: "", files: [], profiles: {}, edits: {} };
}

export function payChoiceLabel(choice: PaymentDayChoice): string {
  return ({ БР: "100", БР30: "БР 30", "30Б": "10", ПУСТО: "Без виплати" } as Partial<Record<PaymentDayChoice, string>>)[choice] ?? choice;
}

export function setPayProfile(state: SummaryPayState, id: string, value: PayProfile): SummaryPayState {
  const profile = validatePayProfile(value);
  const table = state.editorTables?.[state.month];
  if (table?.some((row) => row.id === id && row.profile)) {
    // A handoff affects this month's card, never the recipient's other months.
    const rows = table.map((row) => row.id === id ? { ...row, profile } : row);
    return { ...state, editorTables: { ...state.editorTables, [state.month]: rows } };
  }
  const profiles = { ...state.profiles };
  if (profile.periods?.length || profile.units?.length) profiles[id] = profile;
  else delete profiles[id];
  return { ...state, profiles };
}

export function savePayCard(state: SummaryPayState, id: string, profile: PayProfile, person: PayReportPerson) {
  const next = setPayProfile(state, id, profile);
  const reportPeople = { ...state.reportPeople };
  const details = validateReportPerson(person);
  if (details.taxId || details.sanctions || details.attachedMonths) reportPeople[id] = details;
  else delete reportPeople[id];
  if (Object.keys(reportPeople).length) next.reportPeople = reportPeople;
  else delete next.reportPeople;
  return next;
}

interface History {
  id: string;
  bcs: Map<string, PayBcsPerson>;
  dates: string[];
  pbd: Map<string, PayPbdFact[]>;
  editor?: PayEditorRow;
  ambiguousName?: boolean;
}
interface RosterOrder {
  month?: string;
  units: string[];
  placements: Map<string, Map<string, PayPlacement>>;
}
export interface PaySourceIndex extends RosterOrder {
  people: Map<string, History>;
  bcsDays: Set<string>;
  unmatched: { name: string; dates: string[] }[];
  earliest: string;
}
const nameCache = new WeakMap<PayBcsPerson | PayPbdFact, string>();
function idOf(entry: PayBcsPerson | PayPbdFact) {
  const cached = nameCache.get(entry);
  if (cached) return cached;
  const id = payPersonId(entry.fullName);
  nameCache.set(entry, id);
  return id;
}

// The newer sheet is authoritative. Insert a missing run beside its nearest
// surviving neighbour, without ever reordering rows from the newer sheet.
function extendOrder(current: string[], older: string[]) {
  if (!current.length) return older;
  const existing = new Set(current);
  const before = new Map<string, string[]>();
  let pending: string[] = [];
  let last: string | undefined;
  for (const key of older) {
    if (!existing.has(key)) pending.push(key);
    else {
      if (pending.length) before.set(key, pending);
      pending = [];
      last = key;
    }
  }
  if (last === undefined) return current.concat(pending);
  if (!pending.length && !before.size) return current;
  const result: string[] = [];
  for (const key of current) {
    const extra = before.get(key);
    if (extra) result.push(...extra);
    result.push(key);
    if (key === last) result.push(...pending);
  }
  return result;
}

// A person can occupy a different row and block in each reporting unit.
// Resolve each placement independently. The grid can show several company
// rows, while reports and transfers use one monthly card per person.
function rosterOrder(files: PayFile[], month?: string, aliases?: Map<string, string>): RosterOrder {
  const sheets = files.filter((file): file is PayBcsFile => file.kind === "bcs").sort((a, b) => b.date.localeCompare(a.date));
  const first = month ? sheets.findIndex((f) => f.date.slice(0, 7) <= month) : 0;
  const ordered = first < 0 ? sheets.reverse() : sheets.slice(first).concat(sheets.slice(0, first).reverse());
  let units: string[] = [];
  const sections = new Map<string, string[]>();
  const members = new Map<string, string[]>();
  const names = new Map<string, string>();
  const assigned = new Map<string, Map<string, string>>();
  for (const sheet of ordered) {
    const day = new Map<string, string[]>();
    const rows = new Map<string, string[]>();
    const repeats = new Map<string, number>();
    let previous = "", block = "";
    for (const person of sheet.people) {
      const { unit, section = "" } = person;
      const id = aliases?.get(idOf(person)) ?? idOf(person);
      const key = JSON.stringify([unit, section]);
      if (key !== previous) {
        previous = key;
        const occurrence = (repeats.get(key) ?? 0) + 1;
        repeats.set(key, occurrence);
        block = occurrence + key;
        names.set(block, section);
        if (!day.has(unit)) day.set(unit, []);
        day.get(unit)!.push(block);
        rows.set(block, []);
      }
      if (!assigned.has(unit)) assigned.set(unit, new Map());
      const byPerson = assigned.get(unit)!;
      if (!byPerson.has(id)) byPerson.set(id, block);
      if (byPerson.get(id) === block) rows.get(block)!.push(id);
    }
    units = extendOrder(units, [...day.keys()]);
    for (const [unit, labels] of day) sections.set(unit, extendOrder(sections.get(unit) ?? [], labels));
    for (const [label, ids] of rows) members.set(label, extendOrder(members.get(label) ?? [], ids));
  }
  const placements: RosterOrder["placements"] = new Map();
  let order = 0, sectionOrder = 0;
  for (const unit of units) {
    for (const block of sections.get(unit)!) {
      sectionOrder++;
      for (const id of members.get(block)!) {
        if (!placements.has(id)) placements.set(id, new Map());
        placements.get(id)!.set(unit, { order: order++, section: names.get(block)!, sectionOrder });
      }
    }
  }
  return { units, placements, month };
}

/** Link a corrected editor name to its original card. Two names in the same
 * roster are evidence of different people. Never collapse those BCS rows. */
function editorNames(files: PayFile[], table: PayEditorRow[]) {
  const aliases = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const row of table) {
    const name = payPersonId(row.fullName);
    if (name !== row.id) aliases.set(name, row.id);
    for (const key of row.aliases ?? []) aliases.set(key, row.id);
  }
  if (aliases.size) for (const file of files) {
    if (file.kind !== "bcs") continue;
    const seen = new Set<string>();
    for (const key of new Set(file.people.map(idOf))) {
      const id = aliases.get(key) ?? key;
      if (seen.has(id)) ambiguous.add(id);
      seen.add(id);
    }
  }
  for (const [key, id] of aliases) if (ambiguous.has(id)) aliases.delete(key);
  return { aliases, ambiguous };
}

/** Derive identities from BCS and monthly editor tables before linking PBD.
 * Never turn a table value into an attendance fact or a fabricated BCS. */
export function indexPaySources(files: PayFile[], month?: string, table: PayEditorRow[] = []): PaySourceIndex {
  const { aliases, ambiguous } = editorNames(files, table);
  const people = new Map<string, History>();
  const bcsDays = new Set<string>();
  const ids = new Set<string>();
  const unmatched = new Map<string, { name: string; dates: string[] }>();
  let earliest = "";
  function observe(date: string) { if (!earliest || date < earliest) earliest = date; }
  for (const file of [...files].sort((a, b) => a.date.localeCompare(b.date))) {
    if (ids.has(paySourceKey(file))) throw new Error("Два файли одного типу за одну дату. Виберіть потрібну версію.");
    ids.add(paySourceKey(file));
    observe(file.date);
    if (file.kind !== "bcs") continue;
    bcsDays.add(file.date);
    for (const entry of file.people) {
      const id = aliases.get(idOf(entry)) ?? idOf(entry);
      let history = people.get(id);
      if (!history) {
        history = { id, bcs: new Map(), dates: [], pbd: new Map() };
        people.set(id, history);
      }
      if (history.bcs.has(file.date)) throw new Error("Повтор ПІБ за один день у БЧС.");
      history.dates.push(file.date);
      history.bcs.set(file.date, entry);
    }
  }
  const order = rosterOrder(files, month, aliases);
  const units = new Set(order.units);
  if (month && table.length) observe(month + "-01");
  for (const editor of table) {
    const id = editor.id;
    const history = people.get(id) ?? { id, bcs: new Map(), dates: [], pbd: new Map() };
    people.set(id, { ...history, editor, ambiguousName: ambiguous.has(id) });
    if (editor.unit && !editor.calendar && (!history.dates.length || Object.keys(editor.days).length)) units.add(editor.unit);
    if (editor.unit && !history.dates.length && editor.calendar && !editor.otherEditors) units.add(editor.unit);
    if (!ambiguous.has(id)) {
      for (const unit of editor.calendar ?? []) if (unit) units.add(unit);
      for (const entry of editor.profile?.units ?? []) units.add(entry.unit);
    }
  }
  for (const file of files) {
    if (file.kind !== "pbd") continue;
    for (const fact of file.facts) {
      const id = aliases.get(idOf(fact)) ?? idOf(fact);
      const person = people.get(id);
      if (!person) {
        const item = unmatched.get(id) ?? { name: fact.fullName, dates: [] as string[] };
        if (!item.dates.includes(fact.date)) item.dates.push(fact.date);
        unmatched.set(id, item);
        continue;
      }
      const facts = person.pbd.get(fact.date) ?? [];
      facts.push(fact);
      person.pbd.set(fact.date, facts);
    }
  }
  return { people, bcsDays, ...order, units: [...units], unmatched: [...unmatched.values()], earliest };
}

export function payDefaultStart(state: SummaryPayState, index: PaySourceIndex) {
  return state.defaultStart || (index.earliest.slice(0, 7) || state.month) + "-01";
}

function resolveCell(date: string, bcs: PayBcsPerson | undefined, pbd: PayPbdFact[], manual: PaymentDayChoice | undefined,
  active: boolean, autoUnit: string, unit: string, hasBcs: boolean, today: string): PayCell {
  const issues: string[] = [];
  const status = bcs?.location ?? "";
  const marker = paymentBcsStatusLabel(status);
  const pbdCode = pbd.some((fact) => fact.status === "БР") ? "БР"
    : pbd.some((fact) => fact.status === "БР30") ? "БР30" : undefined;
  let automatic: PaymentDayChoice | undefined;
  if (date > today) {
    if (bcs || pbd.length) issues.push("Майбутня дата. Автоматичну позначку відкладено.");
  } else if (isPaymentDayMarker(marker)) {
    automatic = marker;
    if (pbdCode) issues.push("У БЧС є позначка відсутності, а в ПБД є участь. Звірте обидва джерела.");
  } else if (status === "СЗЧ" || status === "АЛКО") {
    issues.push("Перевірте позначку " + status + " у БЧС. Потрібне ручне рішення.");
  } else {
    if (bcs && !LOCATIONS.includes(status)) issues.push("У БЧС відсутній або невідомий статус.");
    if (pbdCode) automatic = pbdCode;
    else if (bcs && LOCATIONS.includes(status)) automatic = paymentBcsEvidence(date, status).status;
  }
  if (pbd.some((f) => !f.status)) issues.push("За ПБД є непідтверджені підстави.");
  if (pbd.length && hasBcs && !bcs) issues.push("Є запис ПБД, але за цей день людини немає у БЧС.");
  const choice = active ? manual ?? automatic : undefined;
  const issue = !active
    ? (bcs || pbd.length || manual ? "Є дані поза періодом у штаті. Перевірте дати в картці." : undefined)
    : !unit && (choice || pbd.length) ? "Уточніть підрозділ за цей день у картці."
    : manual ? undefined : issues.join(" ") || undefined;
  return { date, bcs, pbd, manual, automatic, active, autoUnit, unit, choice, issue };
}

// A change of unit proves neither the transfer date in a gap nor any payment.
// Use a stable neighbouring unit only if the observations agree.
function rowFor(history: History, state: SummaryPayState, index: PaySourceIndex, days: string[], start: string, today: string): PayRow {
  const { id, bcs, dates, pbd, editor, ambiguousName } = history;
  const firstSeen = dates[0] ?? "", lastSeen = dates.at(-1) ?? "";
  const monthly = ambiguousName ? undefined : editor?.profile;
  const profile = monthly ?? state.profiles[id];
  const edits = state.edits[id];
  let cursor = 0;
  let display = bcs.get(firstSeen) ?? editor!;
  let group = "";
  const cells = days.map((date, i) => {
    while (cursor < dates.length && dates[cursor] <= date) display = bcs.get(dates[cursor++])!;
    const fact = bcs.get(date);
    const next = bcs.get(dates[cursor]);
    const sharedUnit = ambiguousName ? undefined : editor?.calendar?.[i];
    const localUnit = next && next.unit !== display.unit ? "" : display.unit;
    // A chosen Excel owner belongs to the accepted mark, even if the BCS
    // shows the sending unit on that date. Explicit card periods still win.
    const excelUnit = !ambiguousName && editor?.days[date] && (!editor.calendar || editor.otherEditors)
      ? sharedUnit || editor.unit : undefined;
    const autoUnit = monthly && sharedUnit != null ? sharedUnit
      : excelUnit || (fact?.unit ?? (dates.length && (edits?.[date] || editor?.otherEditors) ? localUnit : sharedUnit ?? localUnit));
    const unit = payUnitOnDate(profile, date) ?? autoUnit;
    // Legacy tables carry gaps but no card. A complete card with an explicit
    // empty list means the person was outside service for the entire month.
    const outsideTable = monthly ? monthly.periods?.length === 0
      : sharedUnit === null && !fact && !pbd.has(date) && !edits?.[date];
    const active = payInService(profile, start, date) && (!outsideTable || !!profile?.periods?.length);
    if (active && unit) group = unit;
    const cell = resolveCell(date, fact, pbd.get(date) ?? [], edits?.[date], active, autoUnit, unit, index.bcsDays.has(date), today);
    if (outsideTable) cell.outsideTable = true;
    const imported = editor?.days[date];
    if (ambiguousName) cell.issue = "У БЧС є обидва варіанти ПІБ. Імпортовані позначки пропущено.";
    else if (!imported && editor?.blankDates?.includes(date)) {
      cell.tableBlank = true;
      if (active && !cell.manual && cell.automatic) {
        cell.choice = undefined;
        cell.issue = "У Зведенні за цей день порожньо. Звірте позначку за БЧС або ПБД.";
      }
    } else if (imported && fact?.location !== "СЗЧ" && fact?.location !== "АЛКО") {
      cell.imported = imported;
      if (active && !cell.manual) {
        cell.choice = imported;
        if (!unit) cell.issue = "Уточніть підрозділ за цей день у картці.";
        else if (cell.automatic && cell.automatic !== imported) cell.issue = "Імпортована позначка і дані БЧС чи ПБД різняться. Звірте цей день.";
      }
    }
    return cell;
  });
  const sanction = state.reportPeople?.[id]?.sanctions?.[state.month];
  const fullName = editor && !ambiguousName && (monthly || payPersonId(editor.fullName) !== id) ? editor.fullName : display.fullName;
  const rank = (monthly && editor?.rank) || display.rank || editor?.rank || "";
  let servicePeriods = profile?.periods?.length ? profile.periods : [{ from: start }];
  if (!profile?.periods?.length && cells.some((cell) => cell.outsideTable)) {
    // Old JSON files only recorded the active days, without explicit ranges.
    servicePeriods = [];
    for (const [i, cell] of cells.entries()) {
      if (!cell.active) continue;
      if (!cells[i - 1]?.active) servicePeriods.push({ from: cell.date });
      servicePeriods[servicePeriods.length - 1].through = cell.date;
    }
  }
  return { id, ...(sanction ? { sanction } : {}), fullName, rank, unit: group || (monthly && editor?.unit) || display.unit,
    cells, firstSeen, lastSeen, servicePeriods, unitPeriods: profile?.units };
}

export function payMonthRows(state: SummaryPayState, index = indexPaySources(state.files, state.month, state.editorTables?.[state.month]), today = currentBcsPaymentDate()): PayRow[] {
  const days = paymentDays(state.month);
  const start = payDefaultStart(state, index);
  const order = index.month === state.month ? index : rosterOrder(state.files, state.month);
  const groups = new Map(order.units.map((unit, i) => [unit, i]));
  const rows: PayRow[] = [];
  for (const history of index.people.values()) {
    const row = visiblePayRow(rowFor(history, state, index, days, start, today), state.removedRows?.[state.month]?.[history.id]);
    if (!row) continue;
    row.placementByUnit = order.placements.get(row.id);
    if (!groups.has(row.unit)) groups.set(row.unit, groups.size);
    rows.push(row);
  }
  const position = (row: PayRow) => row.placementByUnit?.get(row.unit)?.order ?? Number.MAX_SAFE_INTEGER;
  return rows.sort((a, b) => groups.get(a.unit)! - groups.get(b.unit)! || position(a) - position(b));
}

export function changePayDays(state: SummaryPayState, id: string, from: string, through: string,
  choice: PaymentDayChoice | undefined, filterUnit: string | null = "", index = indexPaySources(state.files, state.month, state.editorTables?.[state.month])): SummaryPayState {
  if (!validCrewDate(from) || !validCrewDate(through) || from > through
    || from.slice(0, 7) !== state.month || through.slice(0, 7) !== state.month
    || (choice !== undefined && !validPayChoice(choice))) throw new Error("Вкажіть правильний проміжок у межах вибраного місяця.");
  const history = index.people.get(id);
  if (!history) throw new Error("ПІБ не знайдено в таблиці виплат.");
  const original = rowFor(history, state, index, paymentDays(state.month), payDefaultStart(state, index), currentBcsPaymentDate());
  const row = visiblePayRow(original, state.removedRows?.[state.month]?.[id]);
  if (!row) throw new Error("Рядок видалено з виплат за цей місяць.");
  const selected = row.cells.filter((c) => c.date >= from && c.date <= through && c.active && (filterUnit === "" || c.unit === (filterUnit ?? "")));
  if (!selected.length) throw new Error("У цьому проміжку немає доступних днів.");
  const edits = { ...state.edits };
  const values = { ...edits[id] };
  for (const { date } of selected) {
    if (choice === undefined) delete values[date];
    else values[date] = choice;
  }
  if (Object.keys(values).length) edits[id] = values;
  else delete edits[id];
  return { ...state, edits };
}
