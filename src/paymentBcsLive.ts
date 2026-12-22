import type { BcsEditorData } from "./bcsEditorData";
import { validCrewDate } from "./crewRegister";
import { bcsPaymentPeople } from "./paymentSources";
import { recordPaymentBcsAccounting, type PaymentBcsAccounting } from "./paymentBcsAccounting";

export interface PaymentBcsLiveSource { date: string; data: BcsEditorData }
export interface PaymentBcsLiveBinding {
  paymentDataDate?: string;
  paymentLiveData?: BcsEditorData;
  paymentDataFingerprint?: string;
  paymentMetadataPending: boolean;
  paymentMetadataCommitReady?: boolean;
  paymentAccounting?: PaymentBcsAccounting;
}

/** Presentation, position and aircraft edits are not attendance facts. */
export function paymentBcsFingerprint(data: BcsEditorData): string {
  // The implicit mode marker was absent from previously saved fingerprints.
  const projection = JSON.stringify(bcsPaymentPeople(data).sort((left, right) => left.sourceKey < right.sourceKey ? -1 : left.sourceKey > right.sourceKey ? 1 : 0),
    (key, value) => key === "legacyBattalion" ? undefined : value);
  // A compact accidental-incomplete-edit detector, not a security/authenticity hash.
  let first = 0x811c9dc5;
  let second = 0x1505;
  for (let index = 0; index < projection.length; index += 1) {
    const code = projection.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = (Math.imul(second, 33) ^ code) >>> 0;
  }
  return `bcs1:${projection.length}:${first.toString(16).padStart(8, "0")}${second.toString(16).padStart(8, "0")}`;
}

export const validPaymentBcsFingerprint = (value: unknown): value is string => typeof value === "string" && /^bcs1:(?:0|[1-9]\d{0,8}):[0-9a-f]{16}$/u.test(value);

export function confirmedPaymentBcsBinding(data: BcsEditorData, date: string, accounting?: PaymentBcsAccounting): PaymentBcsLiveBinding {
  return {
    paymentDataDate: validCrewDate(date) ? date : undefined,
    paymentLiveData: structuredClone(data),
    paymentDataFingerprint: paymentBcsFingerprint(data),
    paymentMetadataPending: false,
    paymentMetadataCommitReady: false,
    ...(accounting ? { paymentAccounting: accounting } : {}),
  };
}

/** A crash during typing may save canonical text before blur. Do not turn it
 * into a payroll identity merely because that draft has been reopened. */
export function restoredPaymentBcsBinding(data: BcsEditorData, _legacyDate: string | null | undefined, reportDate: string, fingerprint?: string, accounting?: PaymentBcsAccounting): PaymentBcsLiveBinding {
  const current = paymentBcsFingerprint(data);
  const pending = fingerprint !== undefined && fingerprint !== current;
  return {
    // The visible BCS is the source for its selected reporting day. Older
    // hidden bindings may be null, stale or future and must not override it.
    paymentDataDate: validCrewDate(reportDate) ? reportDate : undefined,
    ...(pending ? {} : { paymentLiveData: structuredClone(data) }),
    paymentDataFingerprint: fingerprint ?? current,
    paymentMetadataPending: pending,
    paymentMetadataCommitReady: false,
    ...(accounting ? { paymentAccounting: accounting } : {}),
  };
}

/** Restore the selected day only; never expand periods or fill other dates. */
export function adoptRestoredBcsAttendance(data: BcsEditorData, date: string | null | undefined, reportDate: string, fingerprint?: string, accounting?: PaymentBcsAccounting): { data: BcsEditorData; binding: PaymentBcsLiveBinding } {
  return { data, binding: restoredPaymentBcsBinding(data, date, reportDate, fingerprint, accounting) };
}

/** Date changes reuse only the last committed clone. In-progress text in the
 * visible editor is intentionally not an argument, so navigation cannot turn
 * a partially typed name into a payroll identity. Future-day gating remains
 * the responsibility of the strict payment snapshot writer. */
export function rebindPaymentBcsDate(binding: PaymentBcsLiveBinding, date: string): PaymentBcsLiveBinding {
  const selected = validCrewDate(date) ? date : undefined;
  return selected === binding.paymentDataDate ? binding : { ...binding, paymentDataDate: selected };
}

const name = (value: string) => value.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk");
/** Compare locations independently of name corrections and structural moves. */
export function bcsPaymentStatusChanged(before: BcsEditorData, after: BcsEditorData): boolean {
  const previous = bcsPaymentPeople(before); const next = bcsPaymentPeople(after);
  const byKey = new Map(previous.map((person) => [person.sourceKey, person]));
  const byName = new Map<string, typeof previous>(); const nextNames = new Map<string, number>();
  previous.forEach((person) => byName.set(name(person.fullName), [...byName.get(name(person.fullName)) ?? [], person]));
  next.forEach((person) => nextNames.set(name(person.fullName), (nextNames.get(name(person.fullName)) ?? 0) + 1));
  return next.some((person) => {
    const sameSlot = byKey.get(person.sourceKey); const matches = byName.get(name(person.fullName)) ?? [];
    const old = sameSlot && name(sameSlot.fullName) === name(person.fullName) ? sameSlot : matches.length === 1 && nextNames.get(name(person.fullName)) === 1 ? matches[0] : sameSlot;
    if (!old) return Boolean(person.location.trim());
    return name(old.location) !== name(person.location);
  });
}

/** A completed card/save belongs to the visible BCS day. Date is captured by
 * the event caller; neither an old hidden date nor an unrelated field edit
 * may leave current statuses disconnected from that reporting day. */
export function applyPaymentBcsEdit(binding: PaymentBcsLiveBinding, before: BcsEditorData, after: BcsEditorData, date: string, publish: boolean, forceDay = false): PaymentBcsLiveBinding {
  if (publish) {
    if (!forceDay && before === after && date === binding.paymentDataDate && binding.paymentLiveData && !binding.paymentMetadataPending) return binding;
    const changed = paymentBcsFingerprint(before) !== paymentBcsFingerprint(after);
    const accounting = changed ? recordPaymentBcsAccounting(binding.paymentAccounting, after, date, before) : binding.paymentAccounting;
    return confirmedPaymentBcsBinding(after, date, accounting);
  }
  if (paymentBcsFingerprint(before) === paymentBcsFingerprint(after)) return binding;
  return { ...binding, paymentMetadataPending: true, paymentMetadataCommitReady: true };
}

/** Inline text is a draft until blur; typed partial names never become payroll people. */
export function commitPaymentBcsMetadata(binding: PaymentBcsLiveBinding, data: BcsEditorData, date: string): PaymentBcsLiveBinding {
  if (!binding.paymentMetadataPending || !binding.paymentMetadataCommitReady) return binding;
  const accounting = paymentBcsFingerprint(data) !== binding.paymentDataFingerprint
    ? recordPaymentBcsAccounting(binding.paymentAccounting, data, date, binding.paymentLiveData) : binding.paymentAccounting;
  return confirmedPaymentBcsBinding(data, date, accounting);
}

export function paymentBcsLiveSource(binding: Pick<PaymentBcsLiveBinding, "paymentDataDate" | "paymentLiveData">, ready: boolean, blocked: boolean): PaymentBcsLiveSource | undefined {
  return ready && !blocked && binding.paymentLiveData && binding.paymentDataDate && validCrewDate(binding.paymentDataDate)
    ? { date: binding.paymentDataDate, data: binding.paymentLiveData }
    : undefined;
}
