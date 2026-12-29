import { currentBcsPaymentDate } from "./paymentSources";
import { validatePaymentTable, type PaymentTable } from "./paymentTable";
import type { PaymentDayChoice } from "./paymentsModel";
import { indexPaySources, payMonthRows } from "./summaryPayModel";
import { sanctionCovers } from "./summaryPayPeriods";
import { payPersonId, restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import type { PayEditorRow, SummaryPayState } from "./summaryPayTypes";

interface Difference {
  id: string;
  name: string;
  date: string;
  current: PaymentDayChoice;
  incoming: PaymentDayChoice;
}

/** Preview in the source month even if a different month is open. No mutation
 * until confirmation, and no use of a local slot number as a person ID. */
export function preparePayTable(state: SummaryPayState, table: PaymentTable, today = currentBcsPaymentDate()) {
  validatePaymentTable(table);
  const { month } = table;
  const previous = state.editorTables?.[month] ?? [];
  const byEditorId = new Map(previous.map((row) => [row.editorId, row]));
  const byName = new Map(previous.map((row) => [payPersonId(row.fullName), row]));
  for (const row of previous) for (const key of row.aliases ?? []) byName.set(key, row);
  const projected = new Map(previous.map((row) => [row.id, row]));
  const index = indexPaySources(state.files, month, previous);
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const person of table.people) {
    const key = payPersonId(person.fullName);
    if (names.has(key)) duplicates.add(key);
    names.add(key);
  }
  const skipped: string[] = [];
  const renamed: string[] = [];
  const added: string[] = [];
  const linked = new Map<string, PayEditorRow>();
  const attached: string[] = [];
  let updated = 0;
  for (const person of table.people) {
    const fullName = person.fullName.trim();
    const key = payPersonId(fullName);
    const skip = (reason: string) => skipped.push(fullName + " · " + reason);
    if (person.discipline) { skip("є рішення про ненарахування. Звірте стягнення окремо."); continue; }
    if (!person.includedInReport) { skip("виключено з рапорту в Редакторі."); continue; }
    if (duplicates.has(key)) { skip("повтор ПІБ у файлі."); continue; }
    const prior = byEditorId.get(person.id);
    const id = prior?.id ?? key;
    const other = byName.get(key) ?? projected.get(key);
    const current = index.people.get(id);
    const alternative = index.people.get(key);
    // An updated BCS may already have arrived before the corrected export.
    // Link both names only where no roster or local card contradicts the ID.
    if (other && other.editorId !== person.id || current?.ambiguousName
      || key !== id && (state.profiles[key] || state.edits[key] || state.reportPeople?.[key]
        || alternative && current?.dates.some((date) => alternative.bcs.has(date)))) {
      skip("збіг ПІБ з іншою карткою. Перевірте особу в джерелах.");
      continue;
    }
    const unit = table.unitName.trim() || person.unitName.trim();
    const editor: PayEditorRow = { id, editorId: person.id, fullName, rank: person.rank, position: person.position, unit, days: { ...prior?.days } };
    if (prior) {
      const aliases = [...prior.aliases ?? [], payPersonId(prior.fullName)].filter((value) => value !== id && value !== key);
      if (aliases.length) editor.aliases = aliases;
    }
    if (!index.people.has(id)) {
      added.push(fullName);
      if (person.category === "attached" || person.category === "operational") attached.push(id);
    }
    if (prior && prior.fullName !== fullName) renamed.push(prior.fullName + " → " + fullName);
    if (!prior || prior.fullName !== fullName || prior.rank !== editor.rank || prior.position !== editor.position || prior.unit !== unit) updated++;
    projected.set(id, editor);
    linked.set(person.id, editor);
  }
  if (projected.size > 20000) throw new Error("У таблиці за місяць понад 20 000 осіб. Перевірте склад підрозділів.");
  // Resolve matched PBD facts and service dates for the new rows before
  // comparing cells. A table can be imported before any BCS has been added.
  const preview = indexPaySources(state.files, month, [...projected.values()]);
  const rows = new Map(payMonthRows({ ...state, month }, preview, today).map((row) => [row.id, row]));
  const conflicts: Difference[] = [];
  let filled = 0, identical = 0, protectedDays = 0, matched = 0;
  for (const person of table.people) {
    const editor = linked.get(person.id);
    if (!editor) continue;
    const target = rows.get(editor.id)!;
    for (const [date, incoming] of Object.entries(person.days)) {
      const cell = target.cells[Number(date.slice(-2)) - 1];
      if (!cell.active || cell.manual || cell.bcs?.location === "СЗЧ" || cell.bcs?.location === "АЛКО" || sanctionCovers(target.sanction, date)) {
        protectedDays++;
        continue;
      }
      if (cell.choice === incoming) {
        // Keep the table as an independent source if BCS/PBD is later removed.
        if (!editor.days[date]) { editor.days[date] = incoming; matched++; }
        identical++;
        continue;
      }
      if (cell.choice) {
        conflicts.push({ id: editor.id, name: person.fullName, date, current: cell.choice, incoming });
      } else {
        editor.days[date] = incoming;
        filled++;
      }
    }
  }
  return { state, month, unitName: table.unitName.trim(), projected, conflicts, skipped, renamed, added, attached,
    updated, filled, identical, matched, protectedDays };
}

export type PayTablePlan = ReturnType<typeof preparePayTable>;

export function applyPayTable(plan: PayTablePlan, selected: ReadonlySet<number>): SummaryPayState {
  const { state, month, projected, conflicts } = plan;
  if (!plan.updated && !plan.filled && !plan.matched && !selected.size) return state;
  const rows = new Map(projected);
  for (const index of selected) {
    const { id, date, incoming } = conflicts[index];
    const row = rows.get(id)!;
    rows.set(id, { ...row, days: { ...row.days, [date]: incoming } });
  }
  const next: SummaryPayState = { ...state, month, editorTables: { ...state.editorTables, [month]: [...rows.values()] } };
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
