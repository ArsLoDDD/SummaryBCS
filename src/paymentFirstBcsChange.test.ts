import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeEditorData, updateEditorPerson } from "./bcsEditorData";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { emptyPaymentBcsAccounting, paymentAccountingPolicies, recordPaymentBcsAccounting, validPaymentBcsAccounting } from "./paymentBcsAccounting";
import { applyPaymentBcsEdit, commitPaymentBcsMetadata, confirmedPaymentBcsBinding, paymentBcsFingerprint, rebindPaymentBcsDate, restoredPaymentBcsBinding, type PaymentBcsLiveBinding } from "./paymentBcsLive";
import { snapshotBcsPayments } from "./paymentSources";
import { createPaymentsWorkspace, effectivePaymentStatus, openPaymentsMonth, paymentCounts, restorePaymentsWorkspace, type PaymentsWorkspaceState } from "./paymentsModel";
import { migrateLegacyPaymentBaselines, refreshPaymentWorkspace, resolvePaymentWorkspace } from "./paymentsWorkspaceState";
import { createBlock, emptyPerson } from "./structure";

function roster(names = ["ПЕРШИЙ Іван"], blockId = "company") {
  const block = { ...createBlock("companyManagement"), id: blockId, slots: Math.max(1, names.length) };
  return normalizeEditorData([block], Object.fromEntries(names.map((fullName, index) => [`${blockId}:${index}`, { ...emptyPerson(blockId), fullName, rank: "солдат", location: "ОХ" }])));
}
const now = () => new Date("2027-01-14T10:00:00Z");
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now()); });
afterEach(() => vi.useRealTimers());

describe("baseline starts with a completed BCS edit, not Payments opening", () => {
  it("does not start on a template, date navigation, reopening or an untouched legacy roster", () => {
    const data = roster();
    const binding = restoredPaymentBcsBinding(data, undefined, "2026-11-17", paymentBcsFingerprint(data), emptyPaymentBcsAccounting());
    const navigated = rebindPaymentBcsDate(binding, "2027-01-14");
    expect(navigated.paymentAccounting).toEqual(emptyPaymentBcsAccounting());
    const source = { unitName: "Рота", reportDate: "2027-01-14", data, commanderByBlock: {}, paymentRosterData: data, paymentAccounting: navigated.paymentAccounting, paymentLiveSource: { date: "2027-01-14", data }, ready: true, blocked: false, busy: false, setUnitName: () => {}, setReportDate: () => {} };
    let state = resolvePaymentWorkspace(createPaymentsWorkspace("2027-01", "Рота", data), null, "2027-01-14", source, now()).state;
    expect(state.months["2027-01"].people[0].baseline30Windows).toBeUndefined();
    state = restorePaymentsWorkspace(JSON.parse(JSON.stringify(state)));
    state = resolvePaymentWorkspace(state, null, "2027-01-14", source, now()).state;
    expect(effectivePaymentStatus(state.months["2027-01"].people[0], "2027-01-13")).toBeUndefined();
    expect(state.months["2027-01"].people[0].baseline30Windows).toBeUndefined();
  });

  it("remembers the selected first BCS edit for weeks before Payments is first opened, across months", () => {
    const data = roster();
    const changed = updateEditorPerson(data, "company", 0, { location: "ВІДП" });
    const binding = applyPaymentBcsEdit({ paymentMetadataPending: false, paymentAccounting: emptyPaymentBcsAccounting() }, data, changed, "2026-11-17", true);
    const draft = restoreWorkspaceDraft({ version: 1, unitName: "Рота", reportDate: "2026-11-17", structureType: "company", authorizedStrength: 10, ...changed, paymentAccounting: binding.paymentAccounting })!;
    expect(draft).not.toBeNull();
    const reopened = restoredPaymentBcsBinding(draft.data, undefined, draft.draft.reportDate, draft.draft.paymentDataFingerprint, draft.draft.paymentAccounting);
    let state = refreshPaymentWorkspace(createPaymentsWorkspace("2026-11", "Рота", draft.data), null, "2027-01-14", draft.data, reopened.paymentAccounting).state;
    expect(paymentCounts(state.months["2026-11"].people[0], "2026-11").thirty).toBe(14);
    state = openPaymentsMonth(state, "2026-12", "Рота", data);
    state = refreshPaymentWorkspace(state, null, "2027-01-14", data, reopened.paymentAccounting).state;
    expect(paymentCounts(state.months["2026-12"].people[0], "2026-12").thirty).toBe(31);
    state = openPaymentsMonth(state, "2027-01", "Рота", data);
    state = refreshPaymentWorkspace(state, null, "2027-01-14", data, reopened.paymentAccounting).state;
    const person = state.months["2027-01"].people[0];
    expect(effectivePaymentStatus(person, "2026-11-16")).toBeUndefined();
    expect(effectivePaymentStatus(person, "2026-11-17")).toBe("30");
    expect(paymentCounts(person, "2027-01").thirty).toBe(14);
    expect(effectivePaymentStatus(person, "2027-01-15")).toBeUndefined();
    expect(person.automaticDays).toEqual({});
  });

  it("does not count an uncommitted text input, unchanged save, reverted edit or date switch as a first edit", () => {
    const data = roster(); const binding = confirmedPaymentBcsBinding(data, "2026-11-17", emptyPaymentBcsAccounting());
    const changed = updateEditorPerson(data, "company", 0, { note: "П" });
    const pending = applyPaymentBcsEdit(binding, data, changed, "2026-11-18", false);
    expect(pending.paymentAccounting?.people).toEqual([]);
    expect(applyPaymentBcsEdit(binding, data, structuredClone(data), "2026-11-18", true).paymentAccounting?.people).toEqual([]);
    const reverted = applyPaymentBcsEdit(pending, changed, data, "2026-11-18", false);
    expect(commitPaymentBcsMetadata(reverted, data, "2026-11-18").paymentAccounting?.people).toEqual([]);
    const committed = commitPaymentBcsMetadata(pending, changed, "2026-11-18");
    expect(committed.paymentAccounting?.people[0].changes).toEqual([{ date: "2026-11-18", present: true }]);
    expect(rebindPaymentBcsDate(committed, "2026-11-10").paymentAccounting).toBe(committed.paymentAccounting);
  });

  it("records newcomers separately, preserves removal/rejoin gaps and backdated edits preserve later transitions", () => {
    const original = roster(); const both = roster(["ПЕРШИЙ Іван", "НОВИЙ Петро"]);
    let tracking = recordPaymentBcsAccounting(undefined, original, "2026-11-17");
    tracking = recordPaymentBcsAccounting(tracking, both, "2026-12-02");
    tracking = recordPaymentBcsAccounting(tracking, roster([]), "2026-12-07");
    tracking = recordPaymentBcsAccounting(tracking, both, "2026-12-12");
    tracking = recordPaymentBcsAccounting(tracking, original, "2026-11-15");
    const state = refreshPaymentWorkspace(createPaymentsWorkspace("2026-12", "Рота", both), null, "2027-01-14", both, tracking).state;
    const [first, added] = state.months["2026-12"].people;
    expect(effectivePaymentStatus(first, "2026-11-14")).toBeUndefined(); expect(effectivePaymentStatus(first, "2026-11-15")).toBe("30");
    expect(effectivePaymentStatus(added, "2026-12-01")).toBeUndefined(); expect(effectivePaymentStatus(added, "2026-12-02")).toBe("30");
    for (const person of [first, added]) {
      expect(effectivePaymentStatus(person, "2026-12-07")).toBeUndefined(); expect(effectivePaymentStatus(person, "2026-12-11")).toBeUndefined();
      expect(effectivePaymentStatus(person, "2026-12-12")).toBe("30");
    }
    expect(validPaymentBcsAccounting(tracking)).toBe(true);
    expect(tracking.people.find((person) => person.fullName === "НОВИЙ Петро")!.changes).toEqual([{ date: "2026-11-15", present: false }, { date: "2026-12-02", present: true }, { date: "2026-12-07", present: false }, { date: "2026-12-12", present: true }]);
  });

  it("keeps a future first edit pending until its selected calendar day", () => {
    const data = roster(); const tracking = recordPaymentBcsAccounting(undefined, data, "2027-01-16");
    let state = refreshPaymentWorkspace(createPaymentsWorkspace("2027-01", "Рота", data), null, "2027-01-14", data, tracking).state;
    expect(state.months["2027-01"].people[0].baseline30Windows).toBeUndefined();
    vi.setSystemTime(new Date("2027-01-18T10:00:00Z"));
    state = refreshPaymentWorkspace(state, null, "2027-01-18", data, tracking).state;
    expect(effectivePaymentStatus(state.months["2027-01"].people[0], "2027-01-15")).toBeUndefined();
    expect(state.months["2027-01"].people[0].baseline30Windows).toEqual([{ from: "2027-01-16", through: "2027-01-18" }]);
  });

  it("closes same-day inclusion without leaving a phantom paid day and follows a unique person moving slots", () => {
    const data = roster(); let tracking = recordPaymentBcsAccounting(undefined, data, "2026-12-02");
    let state = refreshPaymentWorkspace(createPaymentsWorkspace("2026-12", "Рота", data), null, "2027-01-14", data, tracking).state;
    tracking = recordPaymentBcsAccounting(tracking, roster([]), "2026-12-02");
    state = refreshPaymentWorkspace(state, null, "2027-01-14", roster([]), tracking).state;
    expect(effectivePaymentStatus(state.months["2026-12"].people[0], "2026-12-02")).toBeUndefined();
    tracking = recordPaymentBcsAccounting(tracking, roster(["ПЕРШИЙ Іван"], "moved"), "2026-12-12");
    expect(tracking.people).toHaveLength(1);
    expect(paymentAccountingPolicies(tracking, "2027-01-14")[0].windows).toEqual([{ from: "2026-12-12", through: "2027-01-14" }]);
  });

  it("recovers old first inclusion only from already saved BCS snapshots and preserves manual decisions", () => {
    const data = roster(); const added = roster(["ПЕРШИЙ Іван", "НОВИЙ Петро"]);
    const legacy: PaymentsWorkspaceState = createPaymentsWorkspace("2026-12", "Рота", added); delete legacy.baselineBcsMigration;
    legacy.months["2026-12"].people[0].days["2026-12-05"] = "БР";
    legacy.months["2026-12"].people[0].baseline30Windows = [{ from: "2026-12-09", through: "2026-12-09" }];
    legacy.months["2026-12"].people[0].baseline30Active = true;
    legacy.bcsSnapshots = {
      "2026-12-03": snapshotBcsPayments("2026-12-03", data, "live", now()),
      "2026-12-08": snapshotBcsPayments("2026-12-08", added, "export", now()),
    };
    const state = migrateLegacyPaymentBaselines(restorePaymentsWorkspace(JSON.parse(JSON.stringify(legacy))), "2027-01-14");
    const [first, newPerson] = state.months["2026-12"].people;
    expect(first.baseline30Windows?.[0].from).toBe("2026-12-03");
    expect(newPerson.baseline30Windows?.[0].from).toBe("2026-12-08");
    expect(effectivePaymentStatus(first, "2026-12-05")).toBe("БР");
    expect(effectivePaymentStatus(newPerson, "2026-12-07")).toBeUndefined();
    expect(migrateLegacyPaymentBaselines(state, "2027-01-14")).toBe(state);
    expect(restorePaymentsWorkspace(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });

  it("does not invent an old start date when legacy drafts have no history; a new actual edit starts accounting", () => {
    const data = roster(); const legacy = createPaymentsWorkspace("2027-01", "Рота", data); delete legacy.baselineBcsMigration;
    const recovered = migrateLegacyPaymentBaselines(legacy, "2027-01-14");
    expect(recovered.months["2027-01"].people[0].baseline30Windows).toBeUndefined();
    const changed = updateEditorPerson(data, "company", 0, { location: "ПТЗ" });
    const binding: PaymentBcsLiveBinding = { paymentMetadataPending: false };
    const actual = applyPaymentBcsEdit(binding, data, changed, "2027-01-13", true);
    const state = refreshPaymentWorkspace(recovered, null, "2027-01-14", changed, actual.paymentAccounting).state;
    expect(state.months["2027-01"].people[0].baseline30Windows).toEqual([{ from: "2027-01-13", through: "2027-01-14" }]);
  });

  it("uses an explicitly imported workbook's reporting day, including a historical or future BCS", () => {
    const data = roster();
    const raw = { version: 1, unitName: "Рота", reportDate: "2026-12-03", structureType: "company", authorizedStrength: 10, ...data };
    const imported = restoreWorkspaceDraft(raw)!;
    // This is the explicit import branch; ordinary startup restoration above
    // deliberately leaves this field absent when there is no historical proof.
    const accounting = recordPaymentBcsAccounting(emptyPaymentBcsAccounting(), imported.data, imported.draft.reportDate);
    const saved = restoreWorkspaceDraft(JSON.parse(JSON.stringify({ ...imported.draft, paymentAccounting: accounting })))!;
    expect(saved.draft.paymentAccounting?.people[0].changes[0].date).toBe("2026-12-03");
    const future = recordPaymentBcsAccounting(emptyPaymentBcsAccounting(), imported.data, "2027-01-16");
    expect(paymentAccountingPolicies(future, "2027-01-14")[0].windows).toEqual([]);
  });

  it("rejects invalid optional metadata but accepts old missing fields unchanged", () => {
    const data = roster(); const base = { version: 1, unitName: "Рота", reportDate: "2026-12-03", structureType: "company", authorizedStrength: 10, ...data };
    const old = restoreWorkspaceDraft(base)!;
    expect(old.draft.paymentAccounting).toBeUndefined();
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(old.draft)))).toEqual(old);
    const valid = recordPaymentBcsAccounting(undefined, data, "2026-12-03");
    expect(restoreWorkspaceDraft({ ...base, paymentAccounting: valid })!.draft.paymentAccounting).toEqual(valid);
    for (const broken of [{ version: 2, people: [] }, { version: 1, people: [valid.people[0], valid.people[0]] }, { version: 1, people: [{ ...valid.people[0], changes: [{ date: "2026-02-30", present: true }] }] }, { version: 1, people: [{ ...valid.people[0], changes: [{ date: "2026-12-03", present: true }, { date: "2026-12-03", present: false }] }] }]) expect(restoreWorkspaceDraft({ ...base, paymentAccounting: broken })).toBeNull();
    expect(() => restorePaymentsWorkspace({ ...createPaymentsWorkspace("2027-01"), baselineBcsMigration: 2 })).toThrow();
  });
});
