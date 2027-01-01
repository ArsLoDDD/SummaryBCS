import { BATTALION_UNITS } from "./battalion";
import { visiblePayUnits } from "./summaryPayRemoval";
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

function unitKey(label: string) {
  return label.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk-UA");
}

// Prefer the spelling already present in the Summary, including the legacy
// names for the three companies. Never guess from a soldier's block name.
function reportingUnit(title: string, units: string[]) {
  const name = title.trim().replace(/\s+/gu, " ");
  if (!name || /^екіпаж(?:\s|«|$)/iu.test(name)) return "";
  if (units.includes(name)) return name;
  const key = unitKey(name);
  const exact = units.filter((label) => unitKey(label) === key);
  if (exact.length) return exact.length === 1 ? exact[0] : "";
  const alias = BATTALION_UNITS.find((u) => u.legacyName && [u.name, u.legacyName].some((v) => unitKey(v) === key));
  if (!alias?.legacyName) return name;
  const keys = [unitKey(alias.name), unitKey(alias.legacyName)];
  const matches = units.filter((label) => keys.includes(unitKey(label)));
  return matches.length > 1 ? "" : matches[0] ?? name;
}

function incomingRows(table: MonthlyPayTable, marksOnly: boolean, unitName: string) {
  if ("format" in table) {
    validateSharedTable(table);
    const source = marksOnly ? marksOnlyTable(table) : table;
    return source.people.map((p, i) => ({ ...p, discipline: "", includedInReport: true, taxId: table.people[i].card?.taxId }));
  }
  validatePaymentTable(table);
  if (!unitName) return [];
  return table.people.map((p) => ({
    ...p, unitName, editorId: p.id, calendar: undefined, card: undefined, taxId: undefined,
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
  const dates = paymentDays(table.month);
  const { month } = table;
  const full = !marksOnly && "format" in table && table.version === 2 ? {
    table, edits: { ...state.edits }, reportPeople: { ...state.reportPeople },
    changes: [] as { name: string; count: number; periods?: PayPeriod[] }[],
  } : undefined;
  const previous = state.editorTables?.[month] ?? [];
  const byEditorId = new Map<string, PayEditorRow>();
  for (const row of previous) {
    if (row.editorId) byEditorId.set(row.editorId, row);
    for (const link of row.otherEditors ?? []) byEditorId.set(link.id, row);
  }
  const byName = new Map(previous.map((row) => [payPersonId(row.fullName), row]));
  for (const row of previous) for (const key of row.aliases ?? []) byName.set(key, row);
  const projected = new Map(previous.map((row) => [row.id, row]));
  const index = indexPaySources(state.files, month, previous);
  const removed = state.removedRows?.[month];
  const excel = "format" in table ? undefined : {
    table, today,
    units: visiblePayUnits([...new Set([...index.units, ...Object.values(state.profiles).flatMap((p) =>
      p.units?.map((u) => u.unit) ?? [])])], removed ? payMonthRows({ ...state, month }, index, today) : [], removed),
  };
  const unitName = excel ? reportingUnit(excel.table.unitName, excel.units) : "";
  const people = incomingRows(table, marksOnly, unitName);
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
    const sourceUnit = person.unitName.trim();
    // A second company can issue its own local ID. Only join an unambiguous
    // name, and never accept a different ID for a unit already linked.
    const anotherUnit = !person.calendar && !!prior?.editorId && (!prior.calendar || !!prior.otherEditors)
      && !!prior.unit && !!sourceUnit && sourceUnit !== prior.unit;
    const sourceLink = anotherUnit ? prior.otherEditors?.find((link) => link.unit === sourceUnit) : undefined;
    const expectedId = anotherUnit ? sourceLink?.id : prior?.editorId;
    const id = prior?.id ?? key;
    const current = index.people.get(id);
    const alternative = index.people.get(key);
    // An updated BCS may already have arrived before the corrected export.
    // Link both names only where no roster or local card contradicts the ID.
    if (used.has(id) || (other && known && other !== known)
      || (expectedId && person.editorId && expectedId !== person.editorId)
      || (anotherUnit && !sourceLink && known && known !== other)
      || (!known && other && payPersonId(other.fullName) !== key) || current?.ambiguousName
      || key !== id && (state.profiles[key] || state.edits[key] || state.reportPeople?.[key]
        || alternative && current?.dates.some((date) => alternative.bcs.has(date)))) {
      skip("збіг ПІБ з іншою карткою. Перевірте особу в джерелах.");
      continue;
    }
    if (excel && removed?.[id]?.includes(sourceUnit)) {
      skip("рядок цього підрозділу видалено. Щоб імпортувати його знову, відновіть рядок у «Джерела → Видалені рядки».");
      continue;
    }
    const { card } = person;
    const report = state.reportPeople?.[id];
    if (person.taxId && report?.taxId && person.taxId.trim() !== report.taxId) {
      skip("ПІБ збігається, але ІПН різні. Звірте картки.");
      continue;
    }
    used.add(id);
    const calendar = card ? person.calendar.slice() : mergedCalendar(prior, person.calendar, person.days, dates, state.edits[id])
      ?? (anotherUnit ? dates.map(() => prior.unit) : undefined);
    const unit = prior?.unit && !card ? prior.unit : sourceUnit;
    const addLink = anotherUnit && !sourceLink && person.editorId;
    const otherEditors = addLink ? [...prior?.otherEditors ?? [], { unit: sourceUnit, id: addLink }] : prior?.otherEditors;
    const editor: PayEditorRow = {
      id, editorId: anotherUnit ? prior.editorId : person.editorId ?? prior?.editorId, fullName,
      ...(!card && otherEditors && { otherEditors }),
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
      || !!addLink || prior.unit !== unit || prior.editorId !== editor.editorId || calendar?.some((value, i) => value !== prior.calendar?.[i]);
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
  const result = () => ({ state, month, unitName, excel,
    shared: "format" in table, full, projected, conflicts, skipped, renamed, added, attached, outside,
    updated, filled, identical, matched, protectedDays });
  if (full) return result();
  // Resolve matched PBD facts and service dates for the new rows before
  // comparing cells. A table can be imported before any BCS has been added.
  const preview = indexPaySources(state.files, month, [...projected.values()]);
  // Compare with source data even for an omitted row. Its removal still
  // applies to the resulting month until the user restores that unit.
  const rows = new Map(payMonthRows({ ...state, month, removedRows: undefined }, preview, today).map((row) => [row.id, row]));
  for (const person of people) {
    const editor = linked.get(person);
    if (!editor) continue;
    const target = rows.get(editor.id)!;
    const excel = !person.calendar && (!editor.calendar || !!editor.otherEditors) && !editor.profile;
    for (const [date, incoming] of Object.entries(person.days)) {
      const dayIndex = Number(date.slice(-2)) - 1;
      const cell = target.cells[dayIndex];
      if (!cell.active || cell.manual || cell.bcs?.location === "СЗЧ" || cell.bcs?.location === "АЛКО" || sanctionCovers(target.sanction, date)) {
        if (!cell.active) outside.push({ name: person.fullName, date });
        protectedDays++;
        continue;
      }
      const incomingUnit = excel ? person.unitName.trim() : person.calendar?.[dayIndex] ?? undefined;
      const canAssign = !!incomingUnit && !editor.profile && !payUnitOnDate(state.profiles[editor.id], date);
      // An accepted XLSX mark owns exactly one date. Compare the units even
      // when both companies have supplied the same payment code.
      const currentUnit = cell.unit;
      const unitChange = canAssign && currentUnit && incomingUnit !== currentUnit && (excel || !cell.bcs);
      if (cell.choice && (cell.choice !== incoming || unitChange)) {
        const updateOwner = unitChange || (excel && canAssign && editor.calendar && editor.calendar[dayIndex] !== incomingUnit);
        conflicts.push({ id: editor.id, name: person.fullName, date, current: cell.choice, incoming,
          ...(unitChange && { currentUnit }), ...(updateOwner && { incomingUnit }) });
        continue;
      }
      if (cell.choice) identical++;
      // Keep the table as an independent source if BCS/PBD is later removed.
      if (!editor.days[date]) {
        editor.days[date] = incoming;
        if (excel && canAssign && editor.calendar) editor.calendar[dayIndex] = incomingUnit;
        if (cell.choice) matched++;
        else filled++;
      }
    }
  }
  return result();
}

export type PayTablePlan = ReturnType<typeof preparePayTable>;

export function retargetPayTable(plan: PayTablePlan, unitName: string) {
  if (!plan.excel) return plan;
  return preparePayTable(plan.state, { ...plan.excel.table, unitName }, plan.excel.today);
}

// XLSX files have no staffing periods. For empty cells use the same rule as
// the roster: only extend a unit when the observations around the gap agree.
// Never synthesize payment marks or change a manually assigned day.
function fillExcelGaps(row: PayEditorRow, dates: string[], edits?: Record<string, PaymentDayChoice>) {
  const calendar = row.calendar?.slice();
  if (!calendar || calendar.includes(null)) return row;
  let previous = -1;
  for (let i = 0; i < dates.length; i++) {
    if (!row.days[dates[i]] && !edits?.[dates[i]]) continue;
    const unit = previous < 0 || calendar[previous] === calendar[i] ? calendar[i] : "";
    calendar.fill(unit, previous + 1, i);
    previous = i;
  }
  if (previous >= 0) calendar.fill(calendar[previous], previous + 1);
  return { ...row, calendar };
}

export function applyPayTable(plan: PayTablePlan, selected: ReadonlySet<number>): SummaryPayState {
  const { state, month, projected, conflicts } = plan;
  if (plan.excel && !plan.unitName) throw new Error("Оберіть підрозділ для імпорту виплат.");
  if (!plan.updated && !plan.filled && !plan.matched && !selected.size) return state;
  const rows = new Map(projected);
  for (const index of selected) {
    const { id, date, incoming, incomingUnit } = conflicts[index];
    const row = rows.get(id)!;
    const calendar = row.calendar?.slice();
    if (calendar && incomingUnit) calendar[Number(date.slice(-2)) - 1] = incomingUnit;
    rows.set(id, { ...row, ...(calendar && { calendar }), days: { ...row.days, [date]: incoming } });
  }
  if (!plan.shared) {
    const dates = paymentDays(month);
    const previous = new Set(state.editorTables?.[month]);
    for (const [id, row] of rows) {
      if (!previous.has(row) && row.otherEditors) {
        rows.set(id, fillExcelGaps(row, dates, state.edits[id]));
      }
    }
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
