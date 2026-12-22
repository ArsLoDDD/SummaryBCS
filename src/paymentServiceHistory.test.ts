import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeEditorData, type BcsEditorData } from "./bcsEditorData";
import type { SharedEditorBridge } from "./editorShared";
import { paymentAccountingPolicies, recordPaymentBcsAccounting } from "./paymentBcsAccounting";
import { applyPaymentBcsEdit, confirmedPaymentBcsBinding, paymentBcsFingerprint } from "./paymentBcsLive";
import { restoreBcsPaymentSnapshots, snapshotBcsPayments } from "./paymentSources";
import { buildPaymentReport, createPaymentsWorkspace, effectivePaymentDay, effectivePaymentStatus, openPaymentsMonth, paymentCounts, restorePaymentsWorkspace, serializePaymentsWorkspace, setPaymentDays, validatePaymentsDraftPayload } from "./paymentsModel";
import { mergePaymentBcsSnapshot, refreshPaymentWorkspace, resolvePaymentWorkspace } from "./paymentsWorkspaceState";
import type { PbdWorkspaceState } from "./pbdModel";
import { createPbdCrew, emptyPbdStructured } from "./pbdStructured";
import { createEditorResetBundle, parseEditorDataImport, serializeEditorDataBundle } from "./editorDataTransfer";
import { recordServiceDay, type ServiceEvent } from "./serviceHistory";
import { createBlock, emptyPerson, type PersonInput } from "./structure";

const month = "2026-12";
const today = "2026-12-09";
const now = new Date(today + "T11:00:00Z");
const yesterday = "2026-12-08";
const day = (date: string, location: string, through?: string): ServiceEvent => ({
  date, location, through, source: "manual", id: date + location,
});
function roster(...rows: Partial<PersonInput>[]) {
  const blocks = rows.map((_, i) => ({ ...createBlock("crew"), id: "unit-" + i, slots: 1, name: "Підрозділ " + i }));
  return normalizeEditorData(blocks, Object.fromEntries(blocks.map(({ id }, i) => [id + ":0", {
    ...emptyPerson(id), fullName: "ОСОБА " + i, rank: "солдат", location: "ОХ", serviceHistory: [], ...rows[i],
  }])));
}
function bridge(data: BcsEditorData, date = today): SharedEditorBridge {
  return { data, unitName: "Батальйон", reportDate: date, paymentRosterData: data, paymentLiveSource: { data, date },
    ready: true, blocked: false, busy: false, commanderByBlock: {}, setUnitName() {}, setReportDate() {} };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
afterEach(() => vi.useRealTimers());

describe("battalion payroll from dated service cards", () => {
  it("uses only the reported unit on a partial import, even after navigating to an unreported day", () => {
    const initial = roster(
      { serviceHistory: [{ ...day(yesterday, "ВІДП"), source: "import" }], location: "ВІДП" },
      { staffSince: "2026-12-02", serviceHistory: [day(yesterday, "ОХ")] },
    );
    const previous = recordPaymentBcsAccounting(undefined, initial, yesterday);
    const updated = structuredClone(initial);
    updated.peopleBySlot["unit-0:0"] = recordServiceDay(updated.peopleBySlot["unit-0:0"], today, "ВІДП", "import");
    expect(updated.peopleBySlot["unit-0:0"].serviceHistory).toHaveLength(1);
    const binding = applyPaymentBcsEdit(confirmedPaymentBcsBinding(initial, yesterday, previous), initial, updated, today, true);
    expect(binding.paymentAccounting).toEqual(previous);
    expect(previous.people).toHaveLength(1);
    expect(previous.people[0].changes).toEqual([{ date: "2026-12-02", present: true }]);
    const state = resolvePaymentWorkspace(createPaymentsWorkspace(month), null, today, bridge(updated), now).state;
    const captured = snapshotBcsPayments(today, updated, "live", now);
    expect(captured.people.map((p) => p.sourceKey)).toEqual(["unit-0:0"]);
    expect(captured.people[0]).not.toHaveProperty("service");
    expect(restoreBcsPaymentSnapshots(JSON.parse(JSON.stringify({ [today]: captured })))[today]).toEqual(captured);
    expect(state.bcsSnapshots).toBeUndefined();
    const [first, second] = state.months[month].people;
    expect(Object.keys(first.automaticDays!)).toEqual([yesterday, today]);
    expect(Object.keys(second.automaticDays!)).toEqual([yesterday]);
    expect(effectivePaymentDay(second, today).source).toBe("default");
    expect(resolvePaymentWorkspace(state, null, today, bridge(updated, "2026-12-05"), now).state).toBe(state);
    const unavailable = resolvePaymentWorkspace(state, null, today, { ...bridge(updated), busy: true }, now);
    expect(unavailable.state).toEqual(state);
    expect(resolvePaymentWorkspace(restorePaymentsWorkspace(JSON.parse(JSON.stringify(state))), null, today, bridge(updated), now).state).toEqual(state);
  });

  it("does not infer attendance from admission, territorial place, notes, a current status or a future event", () => {
    const privateText = "Приватна примітка";
    const data = roster({ staffSince: yesterday, territory: privateText, note: privateText, location: "На позиції", serviceHistory: [
      { date: yesterday, id: "text", note: "ВІДП " + privateText, source: "manual", territory: privateText },
      { ...day("2026-12-10", "ПТЗ Новостав"), note: privateText },
    ] }, {});
    const result = resolvePaymentWorkspace(createPaymentsWorkspace(month), null, today, bridge(data), now);
    const [one, two] = result.state.months[month].people;
    expect(result.state.bcsSnapshots).toBeUndefined();
    expect(one.automaticDays).toEqual({});
    expect(effectivePaymentDay(one, yesterday)).toMatchObject({ source: "default", status: "30" });
    expect(effectivePaymentStatus(one, "2026-12-10")).toBeUndefined();
    expect(effectivePaymentStatus(two, today)).toBeUndefined();
    expect(result.warnings.join(" ")).toContain("немає підтвердження");
    expect(result.warnings.join(" ")).toContain("не вказано дату");
    expect(JSON.stringify(result)).not.toContain(privateText);
    expect(JSON.stringify(buildPaymentReport(result.state.months[month], "duty"))).not.toContain(privateText);
    expect(snapshotBcsPayments(today, data, "confirmed", now).people).toEqual([]);
  });

  it("clips explicit inclusive ranges to each month and today, recalculating a corrected or cleared admission both ways", () => {
    const data = roster({ staffSince: "2026-12-06", serviceHistory: [
      day("2026-11-28", "На позиції", "2026-12-07"), day(yesterday, "ЛІК", "2026-12-20"),
    ] });
    const first = refreshPaymentWorkspace(createPaymentsWorkspace(month), null, today, data);
    let state = first.state;
    expect(paymentCounts(state.months[month].people[0], month).thirty).toBe(2);
    expect(first.warnings.join(" ")).toContain("раніше за дату");
    expect(Object.keys(state.months[month].people[0].automaticDays!)).toEqual(["2026-12-06", "2026-12-07", yesterday, today]);
    state.months[month] = setPaymentDays(state.months[month], state.months[month].people[0].id, [yesterday], "БР");
    let accounting = recordPaymentBcsAccounting(undefined, data, today);
    const revised = structuredClone(data);
    revised.peopleBySlot["unit-0:0"].staffSince = "2026-11-29";
    accounting = recordPaymentBcsAccounting(accounting, revised, today, data);
    expect(paymentAccountingPolicies(accounting, today)[0].windows).toEqual([{ from: "2026-11-29", through: today }]);
    state = refreshPaymentWorkspace(state, null, today, revised, accounting).state;
    expect(paymentCounts(state.months[month].people[0], month).thirty).toBe(7);
    state = refreshPaymentWorkspace(openPaymentsMonth(state, "2026-11", "", revised), null, today, revised, accounting).state;
    expect(Object.keys(state.months["2026-11"].people[0].automaticDays!)).toEqual(["2026-11-29", "2026-11-30"]);
    revised.peopleBySlot["unit-0:0"].staffSince = "2026-12-12";
    state = refreshPaymentWorkspace(openPaymentsMonth(state, month, "", revised), null, today, revised, accounting).state;
    expect(state.months[month].people[0].automaticDays).toEqual({});
    expect(effectivePaymentDay(state.months[month].people[0], yesterday).source).toBe("manual");
    expect(state.months[month].people[0].baseline30Windows).toEqual([]);
    delete revised.peopleBySlot["unit-0:0"].staffSince;
    revised.peopleBySlot["unit-0:0"].serviceHistory = [];
    accounting = recordPaymentBcsAccounting(accounting, revised, today);
    expect(accounting.people).toEqual([]);
    state = refreshPaymentWorkspace(state, null, today, revised, accounting).state;
    expect(effectivePaymentStatus(state.months[month].people[0], today)).toBeUndefined();
  });

  it("corrects and deletes past evidence without reviving stale captured locations or exposing free text", () => {
    const data = roster({ serviceHistory: [{ ...day(yesterday, "ЛІК"), territory: "Приватна адреса", note: "Приватна подія" }] });
    const captured = resolvePaymentWorkspace(createPaymentsWorkspace(month), null, today, bridge(data, yesterday), now);
    expect(JSON.stringify(captured)).not.toContain("Приватна");
    const changed = roster({ serviceHistory: [day(yesterday, "На позиції")] });
    expect(paymentBcsFingerprint(data)).not.toEqual(paymentBcsFingerprint(changed));
    const revised = resolvePaymentWorkspace(captured.state, null, today, bridge(changed), now);
    expect(effectivePaymentDay(revised.state.months[month].people[0], yesterday)).toMatchObject({ source: "bcs", status: "БР30", bcsLocation: "На позиції" });
    const removed = resolvePaymentWorkspace(revised.state, null, today, bridge(roster({})), now);
    expect(effectivePaymentStatus(removed.state.months[month].people[0], yesterday)).toBeUndefined();
    expect(refreshPaymentWorkspace(removed.state, null, today).state).toEqual(removed.state);
  });

  it("respects the existing PBD precedence, admission limit and manual day choices", () => {
    const data = roster({ staffSince: today, serviceHistory: [day(today, "ВІДП")] });
    const fullName = data.peopleBySlot["unit-0:0"].fullName;
    const crew = createPbdCrew("Підрозділ");
    crew.members = [{ id: "m", role: "task", person: { id: "unit-0:0|" + fullName, fullName, rank: "", callsign: "", position: "", unitName: "" },
      periods: [{ id: "p", startDate: yesterday, startTime: "18:01", endDate: today, endTime: "18:00" }] }];
    crew.flightState = "recorded";
    crew.flights = [{ id: "flight", date: today, time: "09:00" }];
    const pbd: PbdWorkspaceState = { version: 1, selectedDate: today, days: { [today]: {
      date: today, values: {}, events: [], shellings: [], structured: { ...emptyPbdStructured(), modes: { flight_operations: "structured" },
        strips: [{ id: "strip", name: "", armyCorps: "", positions: [], crews: [crew] }] },
    } } };
    const result = refreshPaymentWorkspace(createPaymentsWorkspace(month), pbd, today, data);
    const person = result.state.months[month].people[0];
    expect(effectivePaymentStatus(person, yesterday)).toBeUndefined();
    expect(effectivePaymentDay(person, today)).toMatchObject({ source: "pbd", status: "БР", bcsLocation: "ВІДП" });
    expect(result.warnings.join(" ")).toContain("конфлікт");
    result.state.months[month] = setPaymentDays(result.state.months[month], person.id, [today], "ПУСТО");
    const refreshed = refreshPaymentWorkspace(result.state, null, today, data).state.months[month].people[0];
    expect(effectivePaymentDay(refreshed, today)).toMatchObject({ source: "manual", status: "ПУСТО" });
    expect(refreshed.automaticDays?.[today].pbdEvidence?.status).toBe("БР");
    expect(restorePaymentsWorkspace(JSON.parse(serializePaymentsWorkspace(result.state)))).toEqual(result.state);
  });

  it("retains prior confirmed accounting and daily proofs on untouched older battalion cards without recording new dates", () => {
    const original = roster({ serviceHistory: undefined, location: "ВІДП" });
    const oldAccounting = recordPaymentBcsAccounting(undefined, original, yesterday);
    const oldState = mergePaymentBcsSnapshot(createPaymentsWorkspace(month), snapshotBcsPayments(yesterday, original, "confirmed", now));
    const oldBattalion = structuredClone(original);
    oldBattalion.blocks[0].battalionUnit = "company1";
    expect(paymentBcsFingerprint(oldBattalion)).toBe(paymentBcsFingerprint(original));
    const accounting = recordPaymentBcsAccounting(oldAccounting, oldBattalion, today, oldBattalion);
    expect(accounting).toEqual(oldAccounting);
    const { state } = resolvePaymentWorkspace(oldState, null, today, { ...bridge(oldBattalion), paymentAccounting: accounting }, now);
    expect(Object.keys(state.bcsSnapshots!)).toEqual([yesterday]);
    const person = state.months[month].people[0];
    expect(person.baseline30Windows).toEqual([{ from: yesterday, through: yesterday }]);
    expect(effectivePaymentDay(person, yesterday)).toMatchObject({ source: "bcs", bcsLocation: "ВІДП" });
    expect(effectivePaymentStatus(person, today)).toBeUndefined();
    expect(recordPaymentBcsAccounting(undefined, oldBattalion, today).people).toHaveLength(0);
    expect(snapshotBcsPayments(today, oldBattalion, "export", now).people).toHaveLength(0);
    const corrected = structuredClone(oldBattalion);
    corrected.peopleBySlot["unit-0:0"].serviceHistory = [day(yesterday, "На позиції")];
    const revisedAccounting = recordPaymentBcsAccounting(accounting, corrected, today, oldBattalion);
    expect(revisedAccounting).toEqual(oldAccounting);
    const revised = refreshPaymentWorkspace(state, null, today, corrected, revisedAccounting);
    expect(revised.warnings.join(" ")).toContain("відрізняється від попереднього БЧС");
    const updated = revised.state.months[month].people[0];
    expect(updated.baseline30Windows).toEqual(person.baseline30Windows);
    expect(effectivePaymentDay(updated, yesterday)).toMatchObject({ status: "БР30", bcsLocation: "На позиції" });
    expect(effectivePaymentStatus(updated, today)).toBeUndefined();
  });

  it("keeps a 1000-person, 31000-day month compact and validates the saved cache", () => {
    const end = "2026-12-31";
    vi.setSystemTime(new Date(end + "T11:00:00Z"));
    const block = { ...createBlock("companyManagement"), id: "all", slots: 1000 };
    const data = normalizeEditorData([block], Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [
      block.id + ":" + i, { ...emptyPerson(block.id), fullName: "ОСОБА " + i, rank: "солдат", staffSince: "2026-12-01",
        serviceHistory: [day("2026-12-01", i % 2 ? "ВІДП" : "На позиції", end)] },
    ])));
    const result = resolvePaymentWorkspace(createPaymentsWorkspace(month), null, end, bridge(data, end), new Date());
    expect(result.warnings).toEqual([]);
    expect(result.state.bcsSnapshots).toBeUndefined();
    const payload = serializePaymentsWorkspace(result.state);
    expect(new TextEncoder().encode(payload).byteLength).toBeLessThan(2 * 1024 * 1024);
    expect(validatePaymentsDraftPayload(payload)).toBe(payload);
    const restored = restorePaymentsWorkspace(JSON.parse(payload));
    expect(restored.months[month].people).toHaveLength(1000);
    const backup = createEditorResetBundle("company");
    backup.workspaces.editor = { ...backup.workspaces.editor, ...data, authorizedStrength: 1000 };
    backup.workspaces["payments-editor"] = restored;
    const transferred = serializeEditorDataBundle(backup);
    expect(new TextEncoder().encode(transferred).byteLength).toBeLessThan(3 * 1024 * 1024);
    const reopened = parseEditorDataImport(transferred).workspaces;
    expect(reopened.editor.peopleBySlot["all:0"].serviceHistory).toEqual(data.peopleBySlot["all:0"].serviceHistory);
    expect(reopened["payments-editor"]?.months[month].people.at(-1)).toEqual(restored.months[month].people.at(-1));
    const totals = restored.months[month].people.map((person) => paymentCounts(person, month).thirty);
    expect(totals.reduce((sum, value) => sum + value, 0)).toBe(15500);
    expect(restored.months[month].people[0]).toEqual(result.state.months[month].people[0]);
    expect(restored.months[month].people.at(-1)).toEqual(result.state.months[month].people.at(-1));
    const damaged = JSON.parse(payload);
    damaged.months[month].people[0].automaticDays[end] = "Поза переліком";
    expect(() => restorePaymentsWorkspace(damaged)).toThrow();
  }, 15000);
});
