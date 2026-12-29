import { paymentAliasLookup, type PaymentAlias } from "./paymentAliases";
import { validCrewDate } from "./crewRegister";
import { bcsPaymentPeople, type BcsPaymentPerson, type PaymentRosterPerson } from "./paymentSources";
import type { BcsEditorData } from "./bcsEditorData";

interface AccountingChange { date: string; present: boolean }
type AccountingIdentity = Pick<BcsPaymentPerson, "sourceKey" | "fullName"> & Partial<Pick<BcsPaymentPerson, "rank" | "position" | "unitName" | "category">>;
type AccountingRow = AccountingIdentity & Pick<PaymentRosterPerson, "service" | "legacyBattalion" | "paymentAliases">;
export interface PaymentBcsAccountingPerson extends AccountingIdentity { changes: AccountingChange[] }
/** Membership policy, not attendance. Written only by completed BCS edits. */
export interface PaymentBcsAccounting { version: 1; people: PaymentBcsAccountingPerson[] }
export const emptyPaymentBcsAccounting = (): PaymentBcsAccounting => ({ version: 1, people: [] });
export const paymentAccountingName = (value: string): string => value.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk");
const identity = (person: { sourceKey: string; fullName: string }): string => JSON.stringify([person.sourceKey, paymentAccountingName(person.fullName)]);

export function validPaymentBcsAccounting(value: unknown): value is PaymentBcsAccounting {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1 || !Array.isArray(raw.people) || raw.people.length > 20_000) return false;
  const seen = new Set<string>();
  return raw.people.every((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const person = value as Record<string, unknown>;
    if (typeof person.sourceKey !== "string" || !person.sourceKey.trim() || person.sourceKey.length > 1024
      || typeof person.fullName !== "string" || !person.fullName.trim() || person.fullName.length > 32_768
      || ["rank", "position", "unitName"].some((key) => person[key] !== undefined && (typeof person[key] !== "string" || (person[key] as string).length > 32_768))
      || person.category !== undefined && !["regular", "attached", "operational", "temporary"].includes(String(person.category))
      || !Array.isArray(person.changes) || person.changes.length < 1 || person.changes.length > 10_000) return false;
    const key = identity(person as unknown as PaymentBcsAccountingPerson);
    if (seen.has(key)) return false;
    seen.add(key);
    let last = "";
    return person.changes.every((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const change = value as Record<string, unknown>;
      if (typeof change.date !== "string" || !validCrewDate(change.date) || change.date <= last
        || typeof change.present !== "boolean") return false;
      last = change.date; return true;
    });
  });
}

function setPresence(changes: readonly AccountingChange[], date: string, present: boolean): AccountingChange[] {
  const values = [...changes.filter((change) => change.date !== date), { date, present }].sort((left, right) => left.date.localeCompare(right.date));
  // Keep later confirmations even when their state is unchanged: a backdated
  // correction inserted later must not erase that later membership evidence.
  return values.map((change) => ({ ...change }));
}

/** Keep the original admission when the existing card is corrected. For a
 * user-confirmed legacy duplicate, current confirmations win on the same day. */
export function correctedPaymentAccounting(accounting: PaymentBcsAccounting, roster: readonly (PaymentAlias & { paymentAliases?: PaymentAlias[] })[]): PaymentBcsAccounting {
  if (!roster.some((row) => row.paymentAliases?.length)) return accounting;
  const lookup = paymentAliasLookup(roster);
  const names = new Map<string, number>();
  for (const row of accounting.people) {
    const name = paymentAccountingName(row.fullName);
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  let changed = false;
  const result = new Map<string, PaymentBcsAccountingPerson>();
  for (const row of accounting.people) {
    const target = lookup(row, names.get(paymentAccountingName(row.fullName)) === 1);
    const current = target ? { ...row, fullName: target.fullName, sourceKey: target.sourceKey } : row;
    const id = identity(current);
    const existing = result.get(id);
    if (target) changed = true;
    if (!existing) { result.set(id, current); continue; }
    const [earlier, kept] = target ? [current, existing] : [existing, current];
    const entries = new Map([...earlier.changes, ...kept.changes].map((change) => [change.date, change]));
    result.set(id, { ...kept, changes: [...entries.values()].sort((a, b) => a.date.localeCompare(b.date)) });
  }
  return changed ? { ...accounting, people: [...result.values()] } : accounting;
}

/** A date is captured by the editing action, never by opening Payments. Future
 * membership changes can be saved but are not a current-day calculation. */
export function recordPaymentBcsAccounting(accounting: PaymentBcsAccounting | undefined, data: BcsEditorData, date: string, before?: BcsEditorData): PaymentBcsAccounting {
  return recordPaymentAccountingPeople(accounting, bcsPaymentPeople(data), date, before ? bcsPaymentPeople(before) : undefined);
}

/** Also used once to recover membership from already archived legacy BCS. */
export function recordPaymentAccountingPeople(accounting: PaymentBcsAccounting | undefined, current: readonly AccountingRow[], date: string, before?: readonly AccountingRow[]): PaymentBcsAccounting {
  if (!validCrewDate(date)) return accounting ?? emptyPaymentBcsAccounting();
  const old = correctedPaymentAccounting(accounting ?? emptyPaymentBcsAccounting(), current);
  const names = new Map<string, number>(); const oldNames = new Map<string, number>();
  current.forEach((person) => names.set(paymentAccountingName(person.fullName), (names.get(paymentAccountingName(person.fullName)) ?? 0) + 1));
  old.people.forEach((person) => oldNames.set(paymentAccountingName(person.fullName), (oldNames.get(paymentAccountingName(person.fullName)) ?? 0) + 1));
  const exact = new Map(old.people.map((person, index) => [identity(person), index]));
  const unique = new Map(old.people.map((person, index) => [paymentAccountingName(person.fullName), index]));
  const used = new Set<number>(); const people: PaymentBcsAccountingPerson[] = [];
  const currentIdentities = new Set<string>();
  const previousById = new Map((before ?? []).map((person) => [identity(person), person]));
  for (const person of current) {
    const id = identity(person); if (currentIdentities.has(id)) continue; currentIdentities.add(id);
    const name = paymentAccountingName(person.fullName);
    const index = exact.get(id) ?? (names.get(name) === 1 && oldNames.get(name) === 1 ? unique.get(name) : undefined);
    const previous = index !== undefined && !used.has(index) ? old.people[index] : undefined;
    if (previous && index !== undefined) used.add(index);
    const oldInput = previousById.get(id);
    // Editing a status on an old card must not discard a prior accounting
    // record. Removing an explicit admission, on the other hand, is an edit.
    if (person.legacyBattalion || person.service && !person.service.staffSince && oldInput && !oldInput.service?.staffSince) {
      if (previous) people.push(previous);
      continue;
    }
    // A partial battalion import is not a fresh membership confirmation for
    // everyone. An edited admission date replaces its previous value, even if
    // moved later or cleared. Dated attendance lives on the service card.
    if (person.service) {
      const { sourceKey, fullName, rank, position, unitName, category } = person;
      const since = person.service.staffSince;
      if (since) people.push({ sourceKey, fullName, rank, position, unitName, category, changes: [{ date: since, present: true }] });
      continue;
    }
    // An unrelated historical status edit must not move a later newcomer's
    // admission back in time merely because today's roster contains them.
    const unchanged = oldInput && JSON.stringify(oldInput) === JSON.stringify(person);
    if (previous && date < previous.changes[0].date && unchanged) { people.push(previous); continue; }
    const { sourceKey, fullName, rank, position, unitName, category } = person;
    people.push({ sourceKey, fullName, ...(rank === undefined ? {} : { rank }), ...(position === undefined ? {} : { position }), ...(unitName === undefined ? {} : { unitName }), ...(category === undefined ? {} : { category }), changes: setPresence(previous?.changes ?? [], date, true) });
  }
  old.people.forEach((person, index) => {
    if (used.has(index)) return;
    if (before && date < person.changes[0].date && !previousById.has(identity(person))) { people.push(person); return; }
    const changes = setPresence(person.changes, date, false);
    if (changes.length) people.push({ ...person, changes });
  });
  const next: PaymentBcsAccounting = { version: 1, people };
  return JSON.stringify(next) === JSON.stringify(old) ? old : next;
}

export function paymentAccountingPolicies(accounting: PaymentBcsAccounting, today: string): Array<{ sourceKey: string; fullName: string; from: string; windows: Array<{ from: string; through: string }>; active: boolean }> {
  if (!validCrewDate(today)) return [];
  return accounting.people.map((person) => {
    const windows: Array<{ from: string; through: string }> = [];
    const transitions = person.changes.filter((change, index) => index === 0 || change.present !== person.changes[index - 1].present);
    transitions.forEach((change, index) => {
      if (!change.present || change.date > today) return;
      const next = transitions[index + 1];
      let through = today;
      if (next && next.date <= today) {
        const end = new Date(next.date + "T12:00:00Z"); end.setUTCDate(end.getUTCDate() - 1);
        through = end.toISOString().slice(0, 10);
      }
      if (through >= change.date) windows.push({ from: change.date, through });
    });
    return { sourceKey: person.sourceKey, fullName: person.fullName, from: person.changes[0].date, windows, active: person.changes.filter((change) => change.date <= today).at(-1)?.present ?? false };
  });
}
