import { currentBcsPaymentDate } from "./paymentSources";
import { validatePaymentTable, type PaymentTable } from "./paymentTable";
import { paymentDays, type PaymentDayChoice } from "./paymentsModel";
import { marksOnlyTable, validateSharedTable, type SharedPayTable } from "./summaryPayTransfer";
import { indexPaySources, payMonthRows } from "./summaryPayModel";
import { reportPersonForMonth } from "./summaryPayPerson";
import { payUnitOnDate, sanctionCovers, validatePayProfile } from "./summaryPayPeriods";
import { payPersonId, restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import type { PayEditorRow, PayPeriod, SummaryPayState } from "./summaryPayTypes";

interface Difference {
  id: string;
  name: string;
  date: string;
  current: PaymentDayChoice;
  incoming: PaymentDayChoice;
  currentUnit?: string;
  incomingUnit?: string;
}

export type MonthlyPayTable = PaymentTable | SharedPayTable;

function incomingRows(table: MonthlyPayTable, marksOnly: boolean) {
  if ("format" in table) {
    validateSharedTable(table);
    const source = marksOnly ? marksOnlyTable(table) : table;
    return source.people.map((p, i) => ({ ...p, discipline: "", includedInReport: true, taxId: table.people[i].card?.taxId }));
  }
  validatePaymentTable(table);
  return table.people.map((p) => ({
    ...p, unitName: table.unitName.trim() || p.unitName, editorId: p.id, calendar: undefined, card: undefined, taxId: undefined,
    attached: p.category === "attached" || p.category === "operational",
  }));
}

// Separate units may each send part of a person's month. Extend coverage only
// into gaps. Keep the owner of an existing decision until a replacement is picked.
function mergedCalendar(previous: PayEditorRow | undefined, incoming: (string | null)[] | undefined,
  days: Record<string, PaymentDayChoice>, dates: string[], edits?: Record<string, PaymentDayChoice>) {
  if (!previous) return incoming?.slice();
  // XLSX has no service dates. Never fill a null day in a Summary calendar.
  if (!incoming || previous.profile) return previous.calendar?.slice();
  return dates.map((date, i) => {
    const before = previous.calendar ? previous.calendar[i] : previous.unit;
    const after = incoming[i];
    if (previous.days[date] || edits?.[date]) return before ?? previous.unit;
    if (days[date]) return after ?? before;
    return before ?? after;
  });
}

/** Preview in the source month even if a different month is open. No mutation
 * until confirmation, and no use of a local slot number as a person ID. */
export function preparePayTable(state: SummaryPayState, table: MonthlyPayTable, today = currentBcsPaymentDate(), marksOnly = false) {
  const people = incomingRows(table, marksOnly);
  const dates = paymentDays(table.month);
  const { month } = table;
  const full = !marksOnly && "format" in table && table.version === 2 ? {
    table, edits: { ...state.edits }, reportPeople: { ...state.reportPeople },
    changes: [] as { name: string; count: number; periods?: PayPeriod[] }[],
  } : undefined;
  const previous = state.editorTables?.[month] ?? [];
  const byEditorId = new Map(previous.map((row) => [row.editorId, row]));
  const byName = new Map(previous.map((row) => [payPersonId(row.fullName), row]));
  for (const row of previous) for (const key of row.aliases ?? []) byName.set(key, row);
  const projected = new Map(previous.map((row) => [row.id, row]));
  const index = indexPaySources(state.files, month, previous);
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const person of people) {
    const key = payPersonId(person.fullName);
    if (names.has(key)) duplicates.add(key);
    names.add(key);
  }
  const skipped: string[] = [];
  const renamed: string[] = [];
  const added: string[] = [];
  const linked = new Map<typeof people[number], PayEditorRow>();
  const used = new Set<string>();
  const attached: string[] = [];
  let updated = 0;
  for (const person of people) {
    const fullName = person.fullName.trim();
    const key = payPersonId(fullName);
    const skip = (reason: string) => skipped.push(fullName + " · " + reason);
    if (person.discipline) { skip("є рішення про ненарахування. Звірте стягнення окремо."); continue; }
    if (!person.includedInReport) { skip("виключено з рапорту в Редакторі."); continue; }
    if (duplicates.has(key)) { skip("повтор ПІБ у файлі."); continue; }
    const known = person.editorId ? byEditorId.get(person.editorId) : undefined;
    const other = byName.get(key) ?? projected.get(key);
    const prior = known ?? other;
    const id = prior?.id ?? key;
    const current = index.people.get(id);
    const alternative = index.people.get(key);
    // An updated BCS may already have arrived before the corrected export.
    // Link both names only where no roster or local card contradicts the ID.
    if (used.has(id) || (other && known && other !== known)
      || (other?.editorId && person.editorId && other.editorId !== person.editorId)
      || (!known && other && payPersonId(other.fullName) !== key) || current?.ambiguousName
      || key !== id && (state.profiles[key] || state.edits[key] || state.reportPeople?.[key]
        || alternative && current?.dates.some((date) => alternative.bcs.has(date)))) {
      skip("збіг ПІБ з іншою карткою. Перевірте особу в джерелах.");
      continue;
    }
    const { card } = person;
    const report = state.reportPeople?.[id];
    if (person.taxId && report?.taxId && person.taxId.trim() !== report.taxId) {
      skip("ПІБ збігається, але ІПН різні. Звірте картки.");
      continue;
    }
    used.add(id);
    const calendar = card ? person.calendar.slice() : mergedCalendar(prior, person.calendar, person.days, dates, state.edits[id]);
    const unit = prior && !card ? prior.unit : person.unitName.trim();
    const editor: PayEditorRow = {
      id, editorId: person.editorId ?? prior?.editorId, fullName,
      rank: card ? person.rank : prior?.rank || person.rank,
      position: card ? person.position : prior?.position || person.position,
      unit, ...(calendar && { calendar }), days: { ...prior?.days },
    };
    if (prior?.profile) editor.profile = prior.profile;
    if (prior?.blankDates && !card) editor.blankDates = prior.blankDates;
    if (prior) {
      const aliases = [...prior.aliases ?? [], payPersonId(prior.fullName)].filter((value) => value !== id && value !== key);
      if (aliases.length) editor.aliases = aliases;
    }
    if (!index.people.has(id)) {
      added.push(fullName);
      if (!card && person.attached) attached.push(id);
    }
    if (prior && prior.fullName !== fullName) renamed.push(prior.fullName + " → " + fullName);
    const changed = !prior || prior.fullName !== fullName || prior.rank !== editor.rank || prior.position !== editor.position
      || prior.unit !== unit || prior.editorId !== editor.editorId || calendar?.some((value, i) => value !== prior.calendar?.[i]);
    projected.set(id, editor);
    if (full && card) {
      // A full handoff replaces only this person's monthly decisions. Store
      // manual overrides separately so "За джерелами" still undoes them.
      editor.profile = validatePayProfile(card.profile);
      editor.days = { ...person.days };
      const edits = { ...state.edits[id] };
      for (const date of dates) {
        const fallback = card.manual?.[date];
        if (fallback === undefined) delete edits[date];
        else {
          edits[date] = person.days[date];
          if (fallback === null) delete editor.days[date];
          else editor.days[date] = fallback;
        }
      }
      // A local automatic suggestion must not fill a blank in a full transfer.
      // New BCS/PBD sources for other dates may still arrive afterwards.
      const blanks = dates.filter((date, i) => person.calendar[i] !== null && !editor.days[date]
        && (current?.bcs.has(date) || current?.pbd.has(date) || alternative?.bcs.has(date) || alternative?.pbd.has(date)));
      if (blanks.length) editor.blankDates = blanks;
      if (Object.keys(edits).length) full.edits[id] = edits;
      else delete full.edits[id];
      const details = reportPersonForMonth(report, month, card.taxId || report?.taxId || "", card.sanction, person.attached);
      if (Object.keys(details).length) full.reportPeople[id] = details;
      else delete full.reportPeople[id];
      if (changed || JSON.stringify(prior.blankDates) !== JSON.stringify(editor.blankDates)
        || JSON.stringify(prior.profile) !== JSON.stringify(editor.profile)
        || JSON.stringify(report ?? {}) !== JSON.stringify(details)
        || dates.some((d) => prior.days[d] !== editor.days[d] || state.edits[id]?.[d] !== edits[d])) {
        updated++;
        full.changes.push({ name: fullName, count: Object.keys(person.days).length, periods: editor.profile.periods });
      }
    } else {
      if (changed) updated++;
      linked.set(person, editor);
    }
  }
  if (projected.size > 20000) throw new Error("У таблиці за місяць понад 20 000 осіб. Перевірте склад підрозділів.");
  const conflicts: Difference[] = [];
  let filled = 0, identical = 0, protectedDays = 0, matched = 0;
  const outside: { name: string; date: string }[] = [];
  const result = () => ({ state, month, unitName: "format" in table ? "" : table.unitName.trim(),
    shared: "format" in table, full, projected, conflicts, skipped, renamed, added, attached, outside,
    updated, filled, identical, matched, protectedDays });
  if (full) return result();
  // Resolve matched PBD facts and service dates for the new rows before
  // comparing cells. A table can be imported before any BCS has been added.
  const preview = indexPaySources(state.files, month, [...projected.values()]);
  const rows = new Map(payMonthRows({ ...state, month }, preview, today).map((row) => [row.id, row]));
  for (const person of people) {
    const editor = linked.get(person);
    if (!editor) continue;
    const target = rows.get(editor.id)!;
    for (const [date, incoming] of Object.entries(person.days)) {
      const cell = target.cells[Number(date.slice(-2)) - 1];
      if (!cell.active || cell.manual || cell.bcs?.location === "СЗЧ" || cell.bcs?.location === "АЛКО" || sanctionCovers(target.sanction, date)) {
        if (!cell.active) outside.push({ name: person.fullName, date });
        protectedDays++;
        continue;
      }
      const dayIndex = Number(date.slice(-2)) - 1;
      const incomingUnit = person.calendar?.[dayIndex];
      const unitChange = !editor.profile && incomingUnit && cell.unit && incomingUnit !== cell.unit && !cell.bcs && !payUnitOnDate(state.profiles[editor.id], date);
      if (cell.choice === incoming && !unitChange) {
        // Keep the table as an independent source if BCS/PBD is later removed.
        if (!editor.days[date]) { editor.days[date] = incoming; matched++; }
        identical++;
        continue;
      }
      if (cell.choice) {
        conflicts.push({ id: editor.id, name: person.fullName, date, current: cell.choice, incoming,
          ...(unitChange && { currentUnit: cell.unit, incomingUnit }) });
      } else {
        editor.days[date] = incoming;
        filled++;
      }
    }
  }
  return result();
}

export type PayTablePlan = ReturnType<typeof preparePayTable>;

export function applyPayTable(plan: PayTablePlan, selected: ReadonlySet<number>): SummaryPayState {
  const { state, month, projected, conflicts } = plan;
  if (!plan.updated && !plan.filled && !plan.matched && !selected.size) return state;
  const rows = new Map(projected);
  for (const index of selected) {
    const { id, date, incoming, incomingUnit } = conflicts[index];
    const row = rows.get(id)!;
    const calendar = row.calendar?.slice();
    if (calendar && incomingUnit) calendar[Number(date.slice(-2)) - 1] = incomingUnit;
    rows.set(id, { ...row, ...(calendar && { calendar }), days: { ...row.days, [date]: incoming } });
  }
  const next: SummaryPayState = { ...state, month, editorTables: { ...state.editorTables, [month]: [...rows.values()] } };
  if (plan.full) {
    next.edits = plan.full.edits;
    if (Object.keys(plan.full.reportPeople).length) next.reportPeople = plan.full.reportPeople;
    else delete next.reportPeople;
  }
  if (plan.attached.length) {
    next.reportPeople = { ...state.reportPeople };
    for (const id of plan.attached) {
      const person = next.reportPeople[id];
      if (person?.attachedMonths?.includes(month)) continue;
      next.reportPeople[id] = { ...person, attachedMonths: [...person?.attachedMonths ?? [], month] };
    }
  }
  restoreSummaryPay(JSON.parse(serializeSummaryPay(next)));
  return next;
}

export function removePayTable(state: SummaryPayState, month: string): SummaryPayState {
  const editorTables = { ...state.editorTables };
  delete editorTables[month];
  return { ...state, editorTables: Object.keys(editorTables).length ? editorTables : undefined };
}
