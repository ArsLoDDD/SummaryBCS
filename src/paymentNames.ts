import { editorPersonnelRows, type BcsEditorData } from "./bcsEditorData";
import { combinedAliases, paymentName } from "./paymentAliases";
import { mergePaymentBaselineWindows, type PaymentPerson, type PaymentsWorkspaceState } from "./paymentsModel";

export function relatedPaymentRows(a: PaymentPerson, b: PaymentPerson) {
  return a.id !== b.id && !!a.fullName.trim() && !!b.fullName.trim()
    && (a.sourceKey && a.sourceKey === b.sourceKey || paymentName(a.fullName) === paymentName(b.fullName));
}

/** Old versions did not record whether the change was a correction or a new
 * occupant. Never resolve those pairs without an explicit user decision. */
export function mergePaymentDuplicates(state: PaymentsWorkspaceState, keepId: string, oldId: string, roster?: BcsEditorData): PaymentsWorkspaceState {
  const month = state.months[state.selectedMonth];
  const keep = month.people.find((person) => person.id === keepId);
  const old = month.people.find((person) => person.id === oldId);
  if (!keep || !old || !relatedPaymentRows(keep, old)) throw new Error("Виберіть два пов’язані рядки цього місяця.");
  if (roster) {
    const rows = editorPersonnelRows(roster);
    const oldActive = rows.some(({ key, person }) => key === old.sourceKey && paymentName(person.fullName) === paymentName(old.fullName));
    if (oldActive && (keep.sourceKey !== old.sourceKey || paymentName(keep.fullName) !== paymentName(old.fullName))) {
      throw new Error("Попередній рядок належить чинній картці. Залиште актуальну картку з «Даних».");
    }
  }
  if (keep.taxId.trim() && old.taxId.trim() && keep.taxId.trim() !== old.taxId.trim()) throw new Error("У картках різні ІПН. Об’єднання неможливе.");
  if (keep.discipline && old.discipline && keep.discipline !== old.discipline) throw new Error("Спочатку звірте дисциплінарні позначки.");
  if (keep.staffSince && old.staffSince && keep.staffSince !== old.staffSince) throw new Error("У картках різні дати зарахування. Звірте їх у «Даних».");
  const manual = new Set([...Object.keys(old.days), ...Object.keys(old.dayMarkers ?? {})]);
  for (const date of manual) {
    const value = keep.days[date] ?? keep.dayMarkers?.[date];
    if (value && value !== (old.days[date] ?? old.dayMarkers?.[date])) {
      throw new Error("Різні ручні рішення за " + date.split("-").reverse().join(".") + ". Спочатку звірте цей день.");
    }
  }
  for (const [date, fact] of Object.entries(old.automaticDays ?? {})) {
    const chosen = keep.automaticDays?.[date];
    if (chosen && (fact.status !== chosen.status || fact.source !== chosen.source || fact.bcsLocation !== chosen.bcsLocation ||
        JSON.stringify(fact.pbdEvidence) !== JSON.stringify(chosen.pbdEvidence) || JSON.stringify(fact.legacyPbdHold) !== JSON.stringify(chosen.legacyPbdHold))) {
      throw new Error("Різні джерела за " + date.split("-").reverse().join(".") + ". Спочатку звірте дані БЧС і ПБД.");
    }
  }
  const aliases = combinedAliases(keep, old.paymentAliases, [old]);
  const ids = [...new Set([...(keep.paymentTableIds ?? []), ...(old.paymentTableIds ?? []), old.id])];
  const windows = mergePaymentBaselineWindows([...(old.baseline30Windows ?? []), ...(keep.baseline30Windows ?? [])]);
  const merged: PaymentPerson = {
    ...keep, taxId: keep.taxId.trim() ? keep.taxId : old.taxId,
    discipline: keep.discipline || old.discipline,
    includedInReport: keep.includedInReport && old.includedInReport,
    days: { ...old.days, ...keep.days },
    ...(old.dayMarkers && { dayMarkers: { ...old.dayMarkers, ...keep.dayMarkers } }),
    ...(old.automaticDays && { automaticDays: { ...old.automaticDays, ...keep.automaticDays } }),
    ...(keep.staffSince === undefined && old.staffSince !== undefined && { staffSince: old.staffSince }),
    ...(old.baseline30Windows && { baseline30Windows: windows, baseline30Active: keep.baseline30Active ?? old.baseline30Active }),
    ...(aliases.length && { paymentAliases: aliases }), paymentTableIds: ids,
  };
  const people = month.people.filter((person) => person !== old).map((person) => person === keep ? merged : person);
  return { ...state, months: { ...state.months, [month.month]: { ...month, people } } };
}
