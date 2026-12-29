import { hasManualPaymentDay, isPaymentDayMarker, type PaymentDayChoice, type PaymentMonth, type PaymentPerson } from "./paymentsModel";
import { paymentCellChoice, validatePaymentTable, type PaymentTable, type PaymentTablePerson } from "./paymentTable";
import { paymentName } from "./paymentAliases";
import { rosterNameKey } from "./rosterIdentity";

export interface TableDifference {
  date: string;
  current: PaymentDayChoice;
  incoming: PaymentDayChoice;
  manual: boolean;
}
export interface PaymentImportRow {
  incoming: PaymentTablePerson;
  person?: PaymentPerson;
  blocked: string;
  confirmName: boolean;
  rename: boolean;
  link: boolean;
  additions: string[];
  differences: TableDifference[];
  same: number;
}
export interface PaymentImportPlan { month: PaymentMonth; rows: PaymentImportRow[] }
export interface PaymentImportSelection {
  rows: Set<string>;
  replace: Set<string>;
}
export const dayKey = (id: string, date: string) => id + "/" + date;
const importedKey = (id: string) => "payment-table:" + id;

function indexPerson(index: Map<string, PaymentPerson | null>, key: string, person: PaymentPerson) {
  if (!key) return;
  if (!index.has(key)) index.set(key, person);
  else if (index.get(key) !== person) index.set(key, null);
}

// Do not use a row number, position or sourceKey to identify a person across
// workspaces. First try a known table ID, then a unique full name or alias.
export function planPaymentImport(month: PaymentMonth, table: PaymentTable): PaymentImportPlan {
  validatePaymentTable(table);
  if (month.month !== table.month) throw new Error("Місяць таблиці не збігається з місяцем виплат.");
  const names = new Map<string, PaymentPerson | null>();
  const ids = new Map<string, PaymentPerson | null>();
  const incomingNames = new Map<string, number>();
  for (const person of month.people) {
    indexPerson(ids, person.id, person);
    for (const id of person.paymentTableIds ?? []) indexPerson(ids, id, person);
    indexPerson(names, rosterNameKey(person.fullName), person);
    for (const alias of person.paymentAliases ?? []) indexPerson(names, rosterNameKey(alias.fullName), person);
  }
  for (const row of table.people) {
    const key = rosterNameKey(row.fullName);
    incomingNames.set(key, (incomingNames.get(key) ?? 0) + 1);
  }
  const linked = new Map<string, PaymentImportRow>();
  const rows = table.people.map((incoming): PaymentImportRow => {
    const name = rosterNameKey(incoming.fullName);
    const byId = ids.get(incoming.id);
    const byName = names.get(name);
    const person = byId ?? byName ?? undefined;
    let blocked = "";
    if (!name || incomingNames.get(name)! > 1) blocked = "ПІБ повторюється у файлі. Уточніть дані у відправника.";
    else if (byId === null || byName === null || (byId && byName && byId !== byName)) blocked = "Неможливо однозначно зіставити ПІБ з карткою.";
    else if (person?.discipline || incoming.discipline) blocked = "Є рішення про ненарахування за місяць. Звірте картку вручну.";
    else if (!incoming.includedInReport) blocked = "У файлі особу виключено з рапорту.";
    const confirmName = !!byId && !byName;
    const rename = confirmName && byId.sourceKey === importedKey(byId.id);
    const row: PaymentImportRow = {
      incoming, person, blocked, confirmName, rename, link: !!person && !byId, additions: [], differences: [], same: 0,
    };
    if (blocked) return row;
    if (person) {
      const prior = linked.get(person.id);
      if (prior) {
        prior.blocked = row.blocked = "Кілька рядків файлу відповідають одній картці.";
        return row;
      }
      linked.set(person.id, row);
    }
    for (const [date, value] of Object.entries(incoming.days).sort(([a], [b]) => a.localeCompare(b))) {
      const current = person && paymentCellChoice(person, date);
      if (!current) row.additions.push(date);
      else if (current === value) row.same++;
      else row.differences.push({ date, current, incoming: value, manual: hasManualPaymentDay(person!, date) });
    }
    return row;
  });
  return { month, rows };
}

export function actionableRow(row: PaymentImportRow) {
  return !row.blocked && (!row.person || row.link || row.rename || row.additions.length > 0 || row.differences.length > 0);
}

export function initialPaymentSelection(plan: PaymentImportPlan): PaymentImportSelection {
  return { rows: new Set(plan.rows.filter((row) => actionableRow(row) && !row.confirmName).map((row) => row.incoming.id)), replace: new Set() };
}

export function importCounts(plan: PaymentImportPlan, selection: PaymentImportSelection) {
  let people = 0, added = 0, days = 0, overwritten = 0;
  for (const row of plan.rows) {
    if (!actionableRow(row) || !selection.rows.has(row.incoming.id)) continue;
    const replaced = row.differences.filter(({ date }) => selection.replace.has(dayKey(row.incoming.id, date))).length;
    if (row.person && !row.link && !row.rename && !row.additions.length && !replaced) continue;
    people++;
    if (!row.person) added++;
    days += row.additions.length;
    overwritten += replaced;
  }
  return { people, added, days, overwritten };
}

export function applyPaymentTable(plan: PaymentImportPlan, selection: PaymentImportSelection): PaymentMonth {
  const { month, rows } = plan;
  const changed = new Map<string, PaymentPerson>();
  const added: PaymentPerson[] = [];
  for (const row of rows) {
    const { incoming, person } = row;
    if (!actionableRow(row) || !selection.rows.has(incoming.id)) continue;
    const replace = row.differences.filter(({ date }) => selection.replace.has(dayKey(incoming.id, date)));
    if (person && !row.link && !row.rename && !row.additions.length && !replace.length) continue;
    const { id, fullName, rank, position, unitName, category } = incoming;
    const target: PaymentPerson = person ? { ...person, days: { ...person.days } } : {
      id, sourceKey: importedKey(id), sourceName: paymentName(fullName), fullName, rank, position, unitName, category,
      includedInReport: true, discipline: "", days: {}, taxId: "",
    };
    if (row.link) target.paymentTableIds = [...target.paymentTableIds ?? [], incoming.id];
    if (row.rename) {
      target.paymentAliases = [...target.paymentAliases ?? [], { sourceKey: target.sourceKey, fullName: target.fullName }];
      target.fullName = fullName;
      target.sourceName = paymentName(fullName);
    }
    const markers = { ...target.dayMarkers };
    for (const date of [...row.additions, ...replace.map((diff) => diff.date)]) {
      const value = incoming.days[date];
      delete target.days[date];
      delete markers[date];
      if (isPaymentDayMarker(value)) markers[date] = value;
      else target.days[date] = value;
    }
    if (target.dayMarkers || Object.keys(markers).length) target.dayMarkers = markers;
    if (person) changed.set(target.id, target);
    else added.push(target);
  }
  if (!changed.size && !added.length) return month;
  if (month.people.length + added.length > 10000) throw new Error("Забагато людей для одного місяця. Зменште вибір.");
  const people = [...month.people.map((person) => changed.get(person.id) ?? person), ...added];
  return { ...month, people: [...people.filter((p) => p.category === "regular"), ...people.filter((p) => p.category !== "regular")] };
}
