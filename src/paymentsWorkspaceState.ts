import type { PbdWorkspaceState } from "./pbdModel";
import { refreshPaymentAutomatic } from "./paymentsAutomatic";
import { bcsPaymentPeople, currentBcsPaymentDate, restoreBcsPaymentSnapshots, snapshotBcsPayments, type BcsPaymentSnapshot, type PaymentRosterPerson } from "./paymentSources";
import type { BcsEditorData } from "./bcsEditorData";
import type { SharedEditorBridge } from "./editorShared";
import { validCrewDate } from "./crewRegister";
import { mergePaymentBaselineWindows, repairPaymentPeople, serializePaymentsWorkspace, syncPaymentPeople, validatePaymentsDraftPayload, type PaymentBaselineWindow, type PaymentPerson, type PaymentsWorkspaceState } from "./paymentsModel";
import { correctPaymentNames } from "./paymentAliases";
import { correctedPaymentAccounting, paymentAccountingPolicies, recordPaymentAccountingPeople, type PaymentBcsAccounting } from "./paymentBcsAccounting";

const canonicalName = (value: string) => value.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk");
/** Observe committed membership, never Payments opening or a partially typed
 * name. Compact windows describe only the default policy, not attendance.
 */
export function observePaymentBaselines(state: PaymentsWorkspaceState, roster: BcsEditorData | null | undefined, today: string, accounting?: PaymentBcsAccounting, current: PaymentRosterPerson[] | null = roster ? bcsPaymentPeople(roster) : null): PaymentsWorkspaceState {
  if (!validCrewDate(today)) throw new Error("Некоректна поточна дата базового обліку виплат.");
  let base = state;
  const repaired = Object.fromEntries(Object.entries(state.months).map(([key, month]) =>
    [key, correctPaymentNames(repairPaymentPeople(month), current ?? [])]));
  if (Object.entries(repaired).some(([key, month]) => month !== state.months[key])) base = { ...state, months: repaired };
  if (roster) {
    const selected = base.months[base.selectedMonth]; const ids = new Set(selected.people.map((person) => person.id));
    const added = syncPaymentPeople(selected, roster).people.filter((person) => !ids.has(person.id));
    if (added.length) base = { ...base, months: { ...base.months, [base.selectedMonth]: { ...selected, people: [...selected.people, ...added] } } };
  }
  if (accounting) accounting = correctedPaymentAccounting(accounting, base.months[base.selectedMonth].people);
  const membership = accounting ? paymentAccountingPolicies(accounting, today) : [];
  if (accounting && membership.length) {
    const selected = base.months[base.selectedMonth];
    const known = new Set(selected.people.map((person) => JSON.stringify([person.sourceKey, canonicalName(person.fullName)])));
    const knownNames = new Map<string, number>();
    selected.people.forEach((person) => knownNames.set(canonicalName(person.fullName), (knownNames.get(canonicalName(person.fullName)) ?? 0) + 1));
    const counts = new Map<string, number>();
    accounting.people.forEach((person) => counts.set(canonicalName(person.fullName), (counts.get(canonicalName(person.fullName)) ?? 0) + 1));
    const metadata = new Map(accounting.people.map((person) => [JSON.stringify([person.sourceKey, canonicalName(person.fullName)]), person]));
    const added: PaymentPerson[] = [];
    for (const policy of membership) {
      const identity = JSON.stringify([policy.sourceKey, canonicalName(policy.fullName)]);
      if (known.has(identity) || !policy.windows.some((window) => window.from.slice(0, 7) <= base.selectedMonth && window.through.slice(0, 7) >= base.selectedMonth)) continue;
      // A unique person may have moved slots since their historical record.
      if (counts.get(canonicalName(policy.fullName)) === 1 && knownNames.get(canonicalName(policy.fullName)) === 1) continue;
      const person = metadata.get(identity)!;
      added.push({ id: globalThis.crypto.randomUUID(), sourceKey: person.sourceKey, sourceName: canonicalName(person.fullName), fullName: person.fullName, rank: person.rank ?? "", position: person.position ?? "", unitName: person.unitName ?? "", category: person.category ?? "regular", taxId: "", includedInReport: true, days: {}, discipline: "" });
      known.add(identity);
    }
    if (added.length) {
      const people = [...selected.people, ...added];
      base = { ...base, months: { ...base.months, [base.selectedMonth]: { ...selected, people: [...people.filter((person) => person.category === "regular"), ...people.filter((person) => person.category !== "regular")] } } };
    }
  }
  const ambiguous = new Set<string>(); const duplicatedExact = new Set<string>();
  for (const rows of [...Object.values(base.months).map((month) => month.people), ...(current ? [current] : []), membership]) {
    const names = new Set<string>(); const identities = new Set<string>();
    for (const row of rows) {
      const name = canonicalName(row.fullName); if (names.has(name)) ambiguous.add(name); names.add(name);
      const identity = JSON.stringify([row.sourceKey, name]); if (identities.has(identity)) duplicatedExact.add(identity); identities.add(identity);
    }
  }
  const key = (person: { sourceKey: string; fullName: string }) => ambiguous.has(canonicalName(person.fullName)) ? JSON.stringify([person.sourceKey, canonicalName(person.fullName)]) : canonicalName(person.fullName);
  const tracked = new Set(membership.map(key));
  const datedCards = new Set(Object.values(base.months).flatMap((month) => month.people.filter((person) => person.staffSince).map(key)));
  const legacyCards = new Set(current?.filter((row) => row.legacyBattalion || row.service && !row.service.staffSince && !datedCards.has(key(row))).map(key));
  const lastConfirmed = new Map(accounting?.people.filter((person) => legacyCards.has(key(person))).map((person) => [key(person), person.changes.filter((change) => change.date <= today && change.present).at(-1)?.date]));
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
      if (legacyCards.has(id)) { if (previous) previous.active = false; continue; }
      if (previous?.active && windows.length) { const last = windows[windows.length - 1]; if (today > last.through) last.through = today; }
      // A current roster is not proof of its first inclusion date. New windows
      // come only from completed BCS edits (or the one-time legacy recovery).
      if (previous) policies.set(id, { windows: mergePaymentBaselineWindows(windows), active: previous.active, latest: today });
    }
    for (const [id, policy] of policies) if (!present.has(id) && !tracked.has(id)) policy.active = false;
  }
  for (const member of membership) {
    const id = key(member); if (duplicatedExact.has(id)) continue;
    const previous = policies.get(id);
    // Preserve already recorded windows and confirmed membership on untouched
    // older battalion cards. Do not extend them by viewing another day.
    if (legacyCards.has(id)) {
      const last = lastConfirmed.get(id);
      const confirmed = last ? member.windows.filter((window) => window.from <= last).map((window) => ({ ...window, through: window.through < last ? window.through : last })) : [];
      const windows = mergePaymentBaselineWindows([...(previous?.windows ?? []), ...confirmed]);
      if (windows.length) policies.set(id, { windows, active: false, latest: windows.at(-1)!.through });
      continue;
    }
    const from = member.from;
    const cutoff = new Date(from + "T12:00:00Z"); cutoff.setUTCDate(cutoff.getUTCDate() - 1);
    const through = cutoff.toISOString().slice(0, 10);
    // New dated membership is authoritative from its first real edit onward;
    // older justified policy remains, without rewriting any manual decisions.
    const older = (previous?.windows ?? []).filter((window) => window.from < from).map((window) => ({ ...window, through: window.through < from ? window.through : through }));
    const windows = mergePaymentBaselineWindows([...older, ...member.windows]);
    if (windows.length || previous) policies.set(id, { windows, active: from <= today ? member.active : Boolean(previous?.active), latest: today });
  }
  // The service card is authoritative, including a correction to a later
  // admission, a future admission or an explicitly cleared date.
  const admissions = new Map<string, string | null>();
  for (const row of current ?? []) {
    if (!row.service || duplicatedExact.has(key(row))) continue;
    const since = row.service.staffSince;
    admissions.set(key(row), since);
    if (!since && legacyCards.has(key(row)) && policies.has(key(row))) continue;
    const windows = since && since <= today ? [{ from: since, through: today }] : [];
    policies.set(key(row), { windows, active: Boolean(windows.length), latest: today });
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
      const since = admissions.get(key(person));
      if (!policy || (since === undefined || since === person.staffSince) && person.baseline30Active === policy.active && JSON.stringify(person.baseline30Windows) === JSON.stringify(policy.windows)) return person;
      monthChanged = true;
      const automaticDays = since && since !== person.staffSince && person.automaticDays
        ? Object.fromEntries(Object.entries(person.automaticDays).filter(([date]) => date >= since)) : undefined;
      return { ...person, ...(since !== undefined ? { staffSince: since } : {}), ...(automaticDays ? { automaticDays } : {}), baseline30Windows: policy.windows.map((window) => ({ ...window })), baseline30Active: policy.active };
    });
    if (!monthChanged) return [id, month];
    changed = true; return [id, { ...month, people }];
  }));
  return changed ? { ...base, months } : base;
}

/** Unavailable PBD retains its independent proof; current BCS still updates. */
export function refreshPaymentWorkspace(state: PaymentsWorkspaceState, pbd: PbdWorkspaceState | null, today: string, roster?: BcsEditorData | null, accounting?: PaymentBcsAccounting): { state: PaymentsWorkspaceState; warnings: string[] } {
  const current = roster ? bcsPaymentPeople(roster) : null;
  const observed = observePaymentBaselines(migrateLegacyPaymentBaselines(state, today), roster, today, accounting, current);
  const previous = observed.months[observed.selectedMonth];
  const refreshed = refreshPaymentAutomatic(previous, pbd, observed.bcsSnapshots ?? {}, today, { preserveUnavailablePbd: pbd === null, roster: current });
  const changed = JSON.stringify(refreshed.month) !== JSON.stringify(previous);
  return { state: changed ? { ...observed, months: { ...observed.months, [observed.selectedMonth]: refreshed.month } } : observed, warnings: refreshed.warnings };
}

/** Resolve sources before rendering or saving a calculation. Separate React
 * effects used to race the baseline refresh and silently lose a source update. */
export function resolvePaymentWorkspace(state: PaymentsWorkspaceState, pbd: PbdWorkspaceState | null, today: string, source: SharedEditorBridge | null, now = new Date()): { state: PaymentsWorkspaceState; warnings: string[] } {
  // Recover only snapshots already saved by an old release. A newly generated
  // live snapshot on this render must not become a fabricated first edit.
  let captured = migrateLegacyPaymentBaselines(state, today);
  if (source?.paymentSnapshot) captured = mergePaymentBcsSnapshot(captured, source.paymentSnapshot);
  const available = Boolean(source?.ready && !source.blocked && !source.busy);
  if (available && source?.paymentLiveSource) captured = mergeLivePaymentBcsSource(captured, source.paymentLiveSource, now);
  const result = refreshPaymentWorkspace(captured, pbd, today, available ? source?.paymentRosterData ?? source?.paymentLiveSource?.data : undefined, available ? source?.paymentAccounting : undefined);
  if (available && source && validCrewDate(source.reportDate) && source.reportDate <= today && !source.paymentLiveSource && bcsPaymentPeople(source.data).length) {
    result.warnings.unshift("БЧС за обраний день не передано у виплати: є незавершене редагування збережених даних. Завершіть редагування картки або місцезнаходження у БЧС; базове 30 не підтверджує стан людини.");
  }
  return result;
}

/** Optional version-1 metadata keeps old drafts readable. Missing historical
 * evidence cannot be reconstructed from a file timestamp or today's roster. */
export function migrateLegacyPaymentBaselines(state: PaymentsWorkspaceState, today: string): PaymentsWorkspaceState {
  if (state.baselineBcsMigration === 1) return state;
  let accounting: PaymentBcsAccounting | undefined;
  for (const snapshot of Object.values(state.bcsSnapshots ?? {}).filter((item) => item.origin !== "periods" && item.date <= today).sort((left, right) => left.date.localeCompare(right.date))) {
    accounting = recordPaymentAccountingPeople(accounting, snapshot.people, snapshot.date);
  }
  const migrated: PaymentsWorkspaceState = { ...state, baselineBcsMigration: 1 };
  return accounting ? observePaymentBaselines(migrated, undefined, today, accounting) : migrated;
}

/** A late bridge publication must not roll back a newer persisted capture. */
export function mergePaymentBcsSnapshot(state: PaymentsWorkspaceState, snapshot: BcsPaymentSnapshot): PaymentsWorkspaceState {
  const valid = restoreBcsPaymentSnapshots({ [snapshot.date]: snapshot })[snapshot.date];
  const previous = state.bcsSnapshots?.[valid.date];
  if (valid.partial) {
    // The service card already supplies the dated facts for every month. Do
    // not duplicate an entire battalion in the archive on every date change.
    valid.people = valid.people.filter((person) => !person.fromHistory);
    if (!valid.people.length) return state;
    const keys = new Set(valid.people.map((person) => person.sourceKey));
    valid.people.push(...previous?.people.filter((person) => !keys.has(person.sourceKey)) ?? []);
    if (previous && JSON.stringify(previous.people) === JSON.stringify(valid.people)) return state;
  }
  if (previous && previous.capturedAt > valid.capturedAt || JSON.stringify(previous) === JSON.stringify(valid)) return state;
  if (previous?.capturedAt === valid.capturedAt) {
    if (JSON.stringify(previous.people) === JSON.stringify(valid.people) || previous.origin === "live" && valid.origin !== "live") return state;
    throw new Error("Два різні джерела БЧС мають однаковий час фіксації. Підтвердьте актуальний БЧС повторно.");
  }
  const next = { ...state, bcsSnapshots: { ...state.bcsSnapshots, [valid.date]: valid } };
  validatePaymentsDraftPayload(serializePaymentsWorkspace(next));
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
