import type { WorkspaceDraft } from "./bcsWorkspaceDraft";
import type { EditorDataBundle } from "./editorDataTransfer";
import { paymentName, type PaymentAlias } from "./paymentAliases";
import { blankPaymentParameters, type PaymentsWorkspaceState } from "./paymentsModel";

type Roster = WorkspaceDraft["peopleBySlot"];
const identity = (row: PaymentAlias) => JSON.stringify([row.sourceKey, paymentName(row.fullName)]);

/** A slot may have been reused. Prefer the current identity and explicit
 * corrections. A move is only identifiable by name when both sides agree
 * on a single person, including the rest of the battalion. */
export function unitPersonFilter(bundle: EditorDataBundle, people: Roster) {
  const current = new Map<string, string>();
  const aliases = new Map<string, string | null>();
  const names = new Map<string, string | null>();
  function claim(index: Map<string, string | null>, key: string, owner: string) {
    index.set(key, index.has(key) && index.get(key) !== owner ? null : owner);
  }
  for (const [sourceKey, person] of Object.entries(bundle.workspaces.editor.peopleBySlot)) {
    if (!person.fullName.trim()) continue;
    current.set(identity({ sourceKey, fullName: person.fullName }), sourceKey);
    claim(names, paymentName(person.fullName), sourceKey);
    for (const alias of person.paymentAliases ?? []) {
      claim(aliases, identity(alias), sourceKey);
      claim(names, paymentName(alias.fullName), sourceKey);
    }
  }
  return function filter<T extends PaymentAlias>(rows: readonly T[]): T[] {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const name = paymentName(row.fullName);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return rows.filter((row) => {
      const key = identity(row);
      const name = paymentName(row.fullName);
      const owner = current.get(key) ?? (aliases.has(key) ? aliases.get(key) :
        counts.get(name) === 1 ? names.get(name) : undefined);
      return owner != null && Object.hasOwn(people, owner);
    });
  };
}

export function unitPayments(bundle: EditorDataBundle, people: Roster, unitName = "") {
  const filter = unitPersonFilter(bundle, people);
  const accounting = bundle.workspaces.editor.paymentAccounting;
  const paymentAccounting = accounting && { version: accounting.version, people: filter(accounting.people) };
  const source = bundle.workspaces["payments-editor"];
  if (!source) return { payments: null, paymentAccounting };

  const months: PaymentsWorkspaceState["months"] = {};
  for (const [month, ledger] of Object.entries(source.months)) {
    const rows = filter(ledger.people);
    // Signers, report text and areas belong to the battalion, not the card.
    if (rows.length) months[month] = { month, people: rows, parameters: blankPaymentParameters(unitName) };
  }
  const bcsSnapshots: NonNullable<PaymentsWorkspaceState["bcsSnapshots"]> = {};
  for (const [date, snapshot] of Object.entries(source.bcsSnapshots ?? {})) {
    const rows = filter(snapshot.people);
    if (rows.length) bcsSnapshots[date] = { ...snapshot, people: rows };
  }
  const available = Object.keys(months).sort();
  if (!available.length && !Object.keys(bcsSnapshots).length) return { payments: null, paymentAccounting };
  const selectedMonth = months[source.selectedMonth] ? source.selectedMonth : available.at(-1) ?? source.selectedMonth;
  // Historical snapshots can exist before a monthly ledger has been created.
  months[selectedMonth] ??= { month: selectedMonth, people: [], parameters: blankPaymentParameters(unitName) };
  const payments: PaymentsWorkspaceState = { ...source, months, selectedMonth,
    ...(source.bcsSnapshots && { bcsSnapshots }) };
  return { payments, paymentAccounting };
}
