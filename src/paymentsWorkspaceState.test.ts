import { describe, expect, it } from "vitest";
import { normalizeEditorData } from "./bcsEditorData";
import { snapshotBcsPayments } from "./paymentSources";
import { createPbdWorkspace } from "./pbdModel";
import { createPaymentsWorkspace, effectivePaymentStatus, restorePaymentsWorkspace, setPaymentDays } from "./paymentsModel";
import { applyPaymentPersonMetadata, mergeLivePaymentBcsSource, mergePaymentBcsSnapshot, refreshPaymentWorkspace } from "./paymentsWorkspaceState";
import { createBlock, emptyPerson, personKey } from "./structure";

const date = "2026-12-09";
function fixture() {
  const block = createBlock("companyManagement");
  const data = normalizeEditorData([block], { [personKey(block.id, 0)]: { ...emptyPerson(block.id), fullName: "ПРИКЛАД Іван", rank: "солдат", position: "Водій", location: "ЛІК" } });
  const state = createPaymentsWorkspace("2026-12", "ПРИКЛАД", data);
  const snapshot = snapshotBcsPayments(date, data, "confirmed", new Date(date + "T09:00:00Z"));
  return { state, data, snapshot, pbd: createPbdWorkspace(date, "ПРИКЛАД") };
}

describe("payment workspace source integration", () => {
  it("updates BCS-only payment states without an export, PBD or an extra confirmation", () => {
    const { state, data } = fixture();
    const now = new Date(date + "T09:00:00Z");
    let current = state;
    for (const [location, trainingLocation, expected] of [["ПТЗ Новостав", undefined, "ПУСТО"], ["ВІДП", undefined, "ПУСТО"], ["НАВЧ", "external", "ПУСТО"], ["НАВЧ", "unit", "ПУСТО"]] as const) {
      const next = structuredClone(data);
      const key = Object.keys(next.peopleBySlot)[0];
      next.peopleBySlot[key] = { ...next.peopleBySlot[key], location, ...(trainingLocation ? { trainingLocation } : {}) };
      current = refreshPaymentWorkspace(mergeLivePaymentBcsSource(current, { date, data: next }, now), null, date).state;
      expect(effectivePaymentStatus(current.months["2026-12"].people[0], date)).toBe(expected);
      expect(current.bcsSnapshots?.[date].origin).toBe("live");
      expect(restorePaymentsWorkspace(JSON.parse(JSON.stringify(current)))).toEqual(current);
      expect(mergeLivePaymentBcsSource(current, { date, data: next }, now)).toBe(current);
    }
    expect(state.bcsSnapshots).toBeUndefined();
  });
  it("keeps manual payment choices while automatically updating their source explanation", () => {
    const { state, data } = fixture();
    const month = state.months["2026-12"];
    month.people = setPaymentDays(month, month.people[0].id, [date], "30").people;
    const current = refreshPaymentWorkspace(mergeLivePaymentBcsSource(state, { date, data }, new Date(date + "T09:00:00Z")), null, date).state;
    expect(effectivePaymentStatus(current.months["2026-12"].people[0], date)).toBe("30");
    expect(current.months["2026-12"].people[0].automaticDays?.[date]).toMatchObject({ status: "ПУСТО", source: "bcs", bcsLocation: "ЛІК" });
  });
  it("waits for the actual date of a prepared BCS and never fills the rest of a month", () => {
    const { state, data } = fixture();
    expect(mergeLivePaymentBcsSource(state, { date: "2026-12-10", data }, new Date(date + "T09:00:00Z"))).toBe(state);
    expect(mergeLivePaymentBcsSource(state, { date: "bad", data }, new Date(date + "T09:00:00Z"))).toBe(state);
    const arrived = refreshPaymentWorkspace(mergeLivePaymentBcsSource(state, { date: "2026-12-10", data }, new Date("2026-12-10T09:00:00Z")), null, "2026-12-10").state;
    expect(Object.keys(arrived.months["2026-12"].people[0].automaticDays ?? {})).toEqual(["2026-12-10"]);
    expect(effectivePaymentStatus(arrived.months["2026-12"].people[0], date)).toBeUndefined();
  });
  it("does not raise a false conflict when a delayed export shares a live edit's clock tick", () => {
    const { state, data } = fixture(); const now = new Date(date + "T09:00:00Z");
    const archived = mergeLivePaymentBcsSource(state, { date, data }, now);
    const exported = snapshotBcsPayments(date, data, "export", now);
    expect(mergePaymentBcsSnapshot(archived, exported)).toBe(archived);
    const stale = structuredClone(exported); stale.people[0].location = "ОХ";
    expect(mergePaymentBcsSnapshot(archived, stale)).toBe(archived);
    expect(archived.bcsSnapshots?.[date].people[0].location).toBe("ЛІК");
  });
  it("never materializes old ranges from tomorrow's BCS into payroll days", () => {
    const { state, data } = fixture();
    const person = data.peopleBySlot[Object.keys(data.peopleBySlot)[0]];
    person.location = "ОХ";
    person.attendancePeriods = [{ id: "leave", location: "ВІДП", startDate: "2026-12-02", endDate: "2026-12-05" }];
    person.attendanceHistoryFrom = "2026-12-02";
    const archived = mergeLivePaymentBcsSource(state, { date: "2026-12-10", data }, new Date(date + "T09:00:00Z"));
    expect(archived).toBe(state);
    const refreshed = refreshPaymentWorkspace(archived, null, date).state;
    const paid = refreshed.months["2026-12"].people[0];
    expect(Object.keys(paid.automaticDays ?? {})).toEqual([]);
    expect(effectivePaymentStatus(paid, "2026-12-02")).toBeUndefined();
    expect(effectivePaymentStatus(paid, date)).toBeUndefined();
    expect(effectivePaymentStatus(paid, "2026-12-10")).toBeUndefined();
    expect(restorePaymentsWorkspace(JSON.parse(JSON.stringify(refreshed)))).toEqual(refreshed);
    expect(mergeLivePaymentBcsSource(refreshed, { date: "2026-12-10", data }, new Date(date + "T10:00:00Z"))).toBe(refreshed);
  });
  it("archives actual BCS evidence without changing Data or spreading it to other dates", () => {
    const { state, data, snapshot, pbd } = fixture(); const before = structuredClone({ state, data, snapshot });
    const archived = mergePaymentBcsSnapshot(state, snapshot);
    const refreshed = refreshPaymentWorkspace(archived, pbd, date).state;
    expect(effectivePaymentStatus(refreshed.months["2026-12"].people[0], date)).toBe("ПУСТО");
    expect(effectivePaymentStatus(refreshed.months["2026-12"].people[0], "2026-12-08")).toBeUndefined();
    expect({ state, data, snapshot }).toEqual(before);
    expect(restorePaymentsWorkspace(JSON.parse(JSON.stringify(refreshed)))).toEqual(refreshed);
    expect(refreshPaymentWorkspace(refreshed, pbd, date).state).toBe(refreshed);
  });
  it("retains the last authoritative result when PBD is unavailable, not an empty replacement", () => {
    const { state, snapshot, pbd } = fixture();
    const refreshed = refreshPaymentWorkspace(mergePaymentBcsSnapshot(state, snapshot), pbd, date).state;
    expect(refreshPaymentWorkspace(refreshed, null, date).state).toBe(refreshed);
    const cleared = refreshPaymentWorkspace({ ...refreshed, bcsSnapshots: {} }, pbd, date).state;
    expect(effectivePaymentStatus(cleared.months["2026-12"].people[0], date)).toBeUndefined();
  });
  it("ignores older bridge captures and rejects conflicting captures with identical time", () => {
    const { state, snapshot } = fixture();
    const archived = mergePaymentBcsSnapshot(state, snapshot);
    expect(mergePaymentBcsSnapshot(archived, structuredClone(snapshot))).toBe(archived);
    expect(mergePaymentBcsSnapshot(archived, { ...snapshot, capturedAt: date + "T08:00:00.000Z" })).toBe(archived);
    expect(() => mergePaymentBcsSnapshot(archived, { ...snapshot, people: [] })).toThrow("однаковий час");
    expect(() => mergePaymentBcsSnapshot(archived, { ...snapshot, date: "bad" })).toThrow();
  });
  it("preserves manual zeros and future choices through refreshed automatic facts", () => {
    const { state, snapshot, pbd } = fixture();
    const month = state.months["2026-12"]; const id = month.people[0].id;
    month.people = setPaymentDays(month, id, [date, "2026-12-31"], "ПУСТО").people;
    const result = refreshPaymentWorkspace(mergePaymentBcsSnapshot(state, snapshot), pbd, date).state.months["2026-12"];
    expect(result.people[0].days).toEqual({ [date]: "ПУСТО", "2026-12-31": "ПУСТО" });
    expect(result.people[0].automaticDays?.[date].status).toBe("ПУСТО");
    expect(effectivePaymentStatus(result.people[0], date)).toBe("ПУСТО");
  });
  it("saving personal metadata cannot overwrite facts changed while the modal was open", () => {
    const { state, snapshot, pbd } = fixture(); const draft = { ...state.months["2026-12"].people[0], taxId: "0123456789", includedInReport: false };
    const refreshed = refreshPaymentWorkspace(mergePaymentBcsSnapshot(state, snapshot), pbd, date).state;
    refreshed.months["2026-12"] = setPaymentDays(refreshed.months["2026-12"], draft.id, [date], "БР");
    const result = applyPaymentPersonMetadata(refreshed, draft).months["2026-12"].people[0];
    expect(result).toMatchObject({ taxId: "0123456789", includedInReport: false, days: { [date]: "БР" } });
    expect(result.automaticDays?.[date].status).toBe("ПУСТО");
  });
  it("calculates BCS immediately even when PBD never loaded and retains a cached independent PBDday", () => {
    const { state, snapshot } = fixture();
    state.months["2026-12"].people[0].automaticDays = { "2026-12-08": { status: "БР", source: "pbd", details: "Охорона майна у БРО", sourceIds: ["pbd:2026-12-08:crew:test"], pbdEvidence: { status: "БР", priority: 800, details: "Охорона майна у БРО", sourceIds: ["pbd:2026-12-08:crew:test"] } } };
    const updated = refreshPaymentWorkspace(mergePaymentBcsSnapshot(state, snapshot), null, date).state;
    expect(effectivePaymentStatus(updated.months["2026-12"].people[0], date)).toBe("ПУСТО");
    expect(effectivePaymentStatus(updated.months["2026-12"].people[0], "2026-12-08")).toBe("БР");
    expect(restorePaymentsWorkspace(JSON.parse(JSON.stringify(updated)))).toEqual(updated);
  });
});

describe("unavailable PBD recalculation is idempotent", () => {
  it.each(["cached", "pureLegacy", "mixedLegacy"] as const)("stabilizes %s plus currentBCS after one refresh, including five consecutive renders", (kind) => {
    const { state, snapshot } = fixture(); const person = state.months["2026-12"].people[0];
    const pbdId = `pbd:${date}:crew:historical`;
    const bcsId = `bcs:${date}:${person.sourceKey}`;
    person.automaticDays = { [date]: kind === "cached"
      ? { status: "БР", source: "pbd", details: "Історичне завдання", sourceIds: [pbdId], pbdEvidence: { status: "БР", priority: 800, details: "Історичне завдання", sourceIds: [pbdId] } }
      : kind === "pureLegacy"
        ? { status: "БР", source: "pbd", details: "Старий підсумок ПБД", sourceIds: [pbdId] }
        : { status: "30Б", source: "bcs", details: "Старий змішаний результат БЧС/ПБД", sourceIds: [bcsId, pbdId] } };
    let result = refreshPaymentWorkspace(mergePaymentBcsSnapshot(state, snapshot), null, date);
    const baseline = JSON.stringify(result.state); const initialWarnings = result.warnings;
    for (let iteration = 0; iteration < 5; iteration += 1) {
      const next = refreshPaymentWorkspace(result.state, null, date);
      expect(next.state).toBe(result.state);
      expect(JSON.stringify(next.state)).toBe(baseline);
      expect(next.warnings).toEqual(initialWarnings);
      expect(restorePaymentsWorkspace(JSON.parse(JSON.stringify(next.state)))).toEqual(next.state);
      result = next;
    }
  });
  it("retains the original mixedlegacy hold underneath a new absence and clears it once authoritativePBD arrives", () => {
    const { state, snapshot, pbd } = fixture(); const person = state.months["2026-12"].people[0];
    person.automaticDays = { [date]: { status: "30Б", source: "bcs", details: "Старий змішаний результат", sourceIds: [`bcs:${date}:${person.sourceKey}`, `pbd:${date}:crew:historical`] } };
    snapshot.people[0].location = "ВІДП";
    let current = refreshPaymentWorkspace(mergePaymentBcsSnapshot(state, snapshot), null, date).state;
    expect(effectivePaymentStatus(current.months["2026-12"].people[0], date)).toBe("ПУСТО");
    expect(current.months["2026-12"].people[0].automaticDays?.[date].legacyPbdHold?.status).toBe("30Б");
    snapshot.capturedAt = date + "T10:00:00.000Z"; snapshot.people[0].location = "ОХ";
    current = refreshPaymentWorkspace(mergePaymentBcsSnapshot(current, snapshot), null, date).state;
    expect(effectivePaymentStatus(current.months["2026-12"].people[0], date)).toBe("30Б");
    const authoritative = refreshPaymentWorkspace(current, pbd, date).state;
    expect(effectivePaymentStatus(authoritative.months["2026-12"].people[0], date)).toBe("30");
    expect(authoritative.months["2026-12"].people[0].automaticDays?.[date].legacyPbdHold).toBeUndefined();
  });
});
