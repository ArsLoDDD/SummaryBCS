import type { PaymentMonth } from "./paymentsModel";
import type { BcsEditorData } from "./bcsEditorData";
import type { PersonInput } from "./structure";

export interface PaymentAlias { sourceKey: string; fullName: string }
type Named = PaymentAlias & { paymentAliases?: PaymentAlias[] };
export const paymentName = (s: string) => s.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk");
const key = (row: PaymentAlias) => JSON.stringify([row.sourceKey, paymentName(row.fullName)]);

export function validPaymentAliases(value: unknown): value is PaymentAlias[] {
  const valid = (text: unknown) => typeof text === "string" && !!text.trim() && text.length <= 32767 && !/[\p{Cc}\p{Cs}]/u.test(text);
  return Array.isArray(value) && value.length <= 1000 && value.every((row) => row && valid(row.sourceKey) && valid(row.fullName));
}

/** Preserve evidence of an explicit edit of this card. Replacing a slot,
 * importing a spreadsheet or reordering the roster is never a name edit. */
export function withPreviousName(person: PersonInput, before: PersonInput | undefined, sourceKey: string): PersonInput {
  if (!before?.fullName.trim() || !person.fullName.trim() || paymentName(before.fullName) === paymentName(person.fullName)) return person;
  const paymentAliases = combinedAliases(person, [{ sourceKey, fullName: before.fullName }], before.paymentAliases);
  return { ...person, paymentAliases };
}

export function combinedAliases(owner: { fullName: string; sourceKey?: string; paymentAliases?: PaymentAlias[] }, ...lists: (PaymentAlias[] | undefined)[]) {
  const result = new Map<string, PaymentAlias>();
  const name = paymentName(owner.fullName);
  for (const list of [owner.paymentAliases, ...lists]) for (const alias of list ?? []) {
    if ((paymentName(alias.fullName) !== name || (owner.sourceKey && alias.sourceKey !== owner.sourceKey)) && alias.sourceKey && alias.fullName.trim()) {
      result.set(key(alias), { sourceKey: alias.sourceKey, fullName: alias.fullName.trim() });
    }
  }
  return [...result.values()];
}

/** Inline typing is a draft. Only compare the two committed names on blur. */
export function commitInlinePaymentNames(before: BcsEditorData | undefined, data: BcsEditorData): BcsEditorData {
  if (!before) return data;
  let next = data;
  for (const [sourceKey, person] of Object.entries(data.peopleBySlot)) {
    const updated = withPreviousName(person, before.peopleBySlot[sourceKey], sourceKey);
    if (updated === person) continue;
    if (next === data) next = { ...data, peopleBySlot: { ...data.peopleBySlot } };
    next.peopleBySlot[sourceKey] = updated;
  }
  return next;
}

/** Resolve former names without ever using a roster address alone. A current
 * exact identity wins. An explicit correction wins over a name in another slot. */
export function paymentAliasLookup<T extends Named>(rows: readonly T[]) {
  const direct = new Map<string, T | null>();
  const byName = new Map<string, T | null>();
  const current = new Set(rows.map((row) => paymentName(row.fullName)));
  const identities = new Set(rows.map(key));
  const claim = (map: Map<string, T | null>, id: string, row: T) =>
    map.set(id, map.has(id) && map.get(id) !== row ? null : row);
  for (const row of rows) for (const alias of row.paymentAliases ?? []) {
    const name = paymentName(alias.fullName);
    const id = key(alias);
    if (!identities.has(id)) claim(direct, id, row);
    if (!current.has(name)) claim(byName, name, row);
  }
  return (person: PaymentAlias, unique = true) => {
    const id = key(person);
    if (direct.has(id)) return direct.get(id) ?? undefined;
    return unique ? byName.get(paymentName(person.fullName)) ?? undefined : undefined;
  };
}

/** Update the name in place, preserving IDs, decisions and month-specific
 * metadata. An already-existing second payment card requires reconciliation. */
export function correctPaymentNames(month: PaymentMonth, roster: readonly Named[]): PaymentMonth {
  if (!roster.some((person) => person.paymentAliases?.length)) return month;
  const lookup = paymentAliasLookup(roster);
  const counts = new Map<string, number>();
  for (const person of month.people) {
    const name = paymentName(person.fullName);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const matches = new Map<Named, number>();
  const mapped = month.people.map((person) => {
    const name = paymentName(person.fullName);
    const target = lookup(person, counts.get(name) === 1);
    if (!target || counts.has(paymentName(target.fullName))) return;
    matches.set(target, (matches.get(target) ?? 0) + 1);
    return target;
  });
  if (!matches.size) return month;
  const people = month.people.map((person, i) => {
    const target = mapped[i];
    if (!target || matches.get(target) !== 1) return person;
    return { ...person, fullName: target.fullName, sourceKey: target.sourceKey, sourceName: paymentName(target.fullName),
      paymentAliases: combinedAliases(target, person.paymentAliases, [person]) };
  });
  return people.some((row, i) => row !== month.people[i]) ? { ...month, people } : month;
}
