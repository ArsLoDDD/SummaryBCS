import type { PbdWorkspaceState } from "./pbdModel";
import { refreshPaymentAutomatic } from "./paymentsAutomatic";
import { bcsPaymentPeople, currentBcsPaymentDate, restoreBcsPaymentSnapshots, snapshotBcsPayments, type BcsPaymentSnapshot } from "./paymentSources";
import type { BcsEditorData } from "./bcsEditorData";
import type { SharedEditorBridge } from "./editorShared";
import { validCrewDate } from "./crewRegister";
import { mergePaymentBaselineWindows, repairPaymentPeople, syncPaymentPeople, validatePaymentsDraftPayload, type PaymentBaselineWindow, type PaymentPerson, type PaymentsWorkspaceState } from "./paymentsModel";

const canonicalName = (value: string) => value.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk");
/** Observe committed identities, never a BCS date or a partially typed name.
 * Compact windows describe only the agreed default policy, not attendance.
 */
export function observePaymentBaselines(state: PaymentsWorkspaceState, roster: BcsEditorData | null | undefined, today: string): PaymentsWorkspaceState {
  if (!validCrewDate(today)) throw new Error("Некоректна поточна дата базового обліку виплат.");
  let base = state;
  const repaired = Object.fromEntries(Object.entries(state.months).map(([key, month]) => [key, repairPaymentPeople(month)]));
  if (Object.entries(repaired).some(([key, month]) => month !== state.months[key])) base = { ...state, months: repaired };
  if (roster) {
    const selected = base.months[base.selectedMonth]; const ids = new Set(selected.people.map((person) => person.id));
    const added = syncPaymentPeople(selected, roster).people.filter((person) => !ids.has(person.id));
    if (added.length) base = { ...base, months: { ...base.months, [base.selectedMonth]: { ...selected, people: [...selected.people, ...added] } } };
  }
  const current = roster ? bcsPaymentPeople(roster) : null;
  const ambiguous = new Set<string>(); const duplicatedExact = new Set<string>();
  for (const rows of [...Object.values(base.months).map((month) => month.people), ...(current ? [current] : [])]) {
    const names = new Set<string>(); const identities = new Set<string>();
    for (const row of rows) {
      const name = canonicalName(row.fullName); if (names.has(name)) ambiguous.add(name); names.add(name);
      const identity = JSON.stringify([row.sourceKey, name]); if (identities.has(identity)) duplicatedExact.add(identity); identities.add(identity);
    }
  }
  const key = (person: { sourceKey: string; fullName: string }) => ambiguous.has(canonicalName(person.fullName)) ? JSON.stringify([person.sourceKey, canonicalName(person.fullName)]) : canonicalName(person.fullName);
  const policies = new Map<string, { windows: PaymentBaselineWindow[]; active: boolean; latest: string }>();
  for (const month of Object.values(base.months)) for (const person of month.people) {
    if (!person.baseline30Windows?.length || duplicatedExact.has(key(person))) continue;
    const id = key(person); const previous = policies.get(id); const latest = person.baseline30Windows.at(-1)!.through;
    const active = latest > (previous?.latest ?? "") ? Boolean(person.baseline30Active) : latest < (previous?.latest ?? "") ? previous!.active : Boolean(previous?.active) && Boolean(person.baseline30Active);
    policies.set(id, { windows: mergePaymentBaselineWindows([...(previous?.windows ?? []), ...person.baseline30Windows]), active, latest: latest > (previous?.latest ?? "") ? latest : previous!.latest });
  }
  if (current) {
    const present = new Set(current.map(key).filter((identity) => !duplicatedExact.has(identity)));
    for (const id of present) {
      const previous = policies.get(id); const windows = [...previous?.windows ?? []].map((window) => ({ ...window }));
      if (previous?.active && windows.length) { const last = windows[windows.length - 1]; if (today > last.through) last.through = today; }
      else windows.push({ from: today, through: today });
      policies.set(id, { windows: mergePaymentBaselineWindows(windows), active: true, latest: today });
    }
    for (const [id, policy] of policies) if (!present.has(id)) policy.active = false;
  }
  let changed = base !== state;
  const months = Object.fromEntries(Object.entries(base.months).map(([id, month]) => {
    let monthChanged = false;
    const people = month.people.map((person) => {
      if (duplicatedExact.has(key(person))) {
        if (!person.baseline30Windows || person.baseline30Active === false) return person;
        monthChanged = true; return { ...person, baseline30Active: false };
      }
      const policy = policies.get(key(person));
      if (!policy || person.baseline30Active === policy.active && JSON.stringify(person.baseline30Windows) === JSON.stringify(policy.windows)) return person;
      monthChanged = true;
      return { ...person, baseline30Windows: policy.windows.map((window) => ({ ...window })), baseline30Active: policy.active };
    });
    if (!monthChanged) return [id, month];
    changed = true; return [id, { ...month, people }];
  }));
  return changed ? { ...base, months } : base;
}

/** Unavailable PBD retains its independent proof; current BCS still updates. */
export function refreshPaymentWorkspace(state: PaymentsWorkspaceState, pbd: PbdWorkspaceState | null, today: string, roster?: BcsEditorData | null): { state: PaymentsWorkspaceState; warnings: string[] } {
  const observed = observePaymentBaselines(state, roster, today);
  const previous = observed.months[observed.selectedMonth];
  const refreshed = refreshPaymentAutomatic(previous, pbd, observed.bcsSnapshots ?? {}, today, { preserveUnavailablePbd: pbd === null });
  const changed = JSON.stringify(refreshed.month) !== JSON.stringify(previous);
  return { state: changed ? { ...observed, months: { ...observed.months, [observed.selectedMonth]: refreshed.month } } : observed, warnings: refreshed.warnings };
}

/** Resolve sources before rendering or saving a calculation. Separate React
 * effects used to race the baseline refresh and silently lose a source update. */
export function resolvePaymentWorkspace(state: PaymentsWorkspaceState, pbd: PbdWorkspaceState | null, today: string, source: SharedEditorBridge | null, now = new Date()): { state: PaymentsWorkspaceState; warnings: string[] } {
  let captured = state;
  if (source?.paymentSnapshot) captured = mergePaymentBcsSnapshot(captured, source.paymentSnapshot);
  const available = Boolean(source?.ready && !source.blocked && !source.busy);
  if (available && source?.paymentLiveSource) captured = mergeLivePaymentBcsSource(captured, source.paymentLiveSource, now);
  const result = refreshPaymentWorkspace(captured, pbd, today, available ? source?.paymentRosterData : undefined);
  if (available && source && validCrewDate(source.reportDate) && source.reportDate <= today && !source.paymentLiveSource && bcsPaymentPeople(source.data).length) {
    result.warnings.unshift("БЧС за обраний день не передано у виплати: є незавершене редагування збережених даних. Завершіть редагування картки або місцезнаходження у БЧС; базове 30 не підтверджує стан людини.");
  }
  return result;
}

/** A late bridge publication must not roll back a newer persisted capture. */
export function mergePaymentBcsSnapshot(state: PaymentsWorkspaceState, snapshot: BcsPaymentSnapshot): PaymentsWorkspaceState {
  const valid = restoreBcsPaymentSnapshots({ [snapshot.date]: snapshot })[snapshot.date];
  const previous = state.bcsSnapshots?.[valid.date];
  if (previous && previous.capturedAt > valid.capturedAt || JSON.stringify(previous) === JSON.stringify(valid)) return state;
  if (previous?.capturedAt === valid.capturedAt) {
    if (JSON.stringify(previous.people) === JSON.stringify(valid.people) || previous.origin === "live" && valid.origin !== "live") return state;
    throw new Error("Два різні джерела БЧС мають однаковий час фіксації. Підтвердьте актуальний БЧС повторно.");
  }
  const next = { ...state, bcsSnapshots: { ...state.bcsSnapshots, [valid.date]: valid } };
  validatePaymentsDraftPayload(JSON.stringify(next));
  return next;
}

/** Synchronize a committed BCS revision, not the date currently being viewed.
 * Content comparison prevents timestamp/save loops on ordinary rerenders.
 */
export function mergeLivePaymentBcsSource(state: PaymentsWorkspaceState, source: { date: string; data: BcsEditorData }, now = new Date()): PaymentsWorkspaceState {
  if (!validCrewDate(source.date) || source.date > currentBcsPaymentDate(now)) return state;
  const candidate = snapshotBcsPayments(source.date, source.data, "live", now);
  const previous = state.bcsSnapshots?.[source.date];
  if (previous && JSON.stringify(previous.people) === JSON.stringify(candidate.people)) return state;
  // A discrete edit and an export can occur within the same millisecond.
  // Never reject a new live value just because the clock tick is identical.
  if (previous && previous.capturedAt >= candidate.capturedAt) candidate.capturedAt = new Date(Date.parse(previous.capturedAt) + 1).toISOString();
  return mergePaymentBcsSnapshot(state, candidate);
}

/** A modal opened earlier cannot restore stale day decisions or source facts. */
export function applyPaymentPersonMetadata(state: PaymentsWorkspaceState, edited: PaymentPerson): PaymentsWorkspaceState {
  const month = state.months[state.selectedMonth];
  return { ...state, months: { ...state.months, [state.selectedMonth]: { ...month, people: month.people.map((person) => person.id !== edited.id ? person : {
    ...person, taxId: edited.taxId, category: edited.category, includedInReport: edited.includedInReport, discipline: edited.discipline,
  }) } } };
}
