import { describe, expect, it } from "vitest";
import { attendancePeriodsIssues, recordAttendanceStatus, recordBcsAttendanceEdit, recordPersonAttendanceChange, restoreAttendancePeriods, seedAttendancePeriods, setPersonAttendanceAtDate, statusAtAttendanceDate, syncPersonAttendanceAtDate, withEditedAttendancePeriods, type AttendancePeriod } from "./attendancePeriods";
import { normalizeEditorData, moveEditorPerson, updateEditorPerson } from "./bcsEditorData";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { adoptRestoredBcsAttendance, paymentBcsFingerprint } from "./paymentBcsLive";
import { createBlock, emptyPerson } from "./structure";

const period = (id: string, startDate: string, location = "ВІДП", endDate?: string): AttendancePeriod => ({ id, startDate, location, ...(endDate ? { endDate } : {}) });
const person = { ...emptyPerson("crew"), fullName: "УМОВНИЙ Приклад", rank: "солдат", location: "ВІДП" };
function data() { return normalizeEditorData([{ ...createBlock("crew"), id: "crew", slots: 1 }], { "crew:0": person }); }

describe("explicit dated attendance periods", () => {
  it("keeps inclusive end dates and closes an open previous status on the day before change", () => {
    const previous = [period("leave", "2026-12-01")];
    const next = recordAttendanceStatus(previous, { location: "ЛІК" }, "2026-12-09");
    expect(next).toMatchObject([{ id: "leave", location: "ВІДП", startDate: "2026-12-01", endDate: "2026-12-08" }, { location: "ЛІК", startDate: "2026-12-09" }]);
    expect(next[1]).not.toHaveProperty("endDate");
    expect(previous[0]).not.toHaveProperty("endDate");
  });
  it("replaces a same-day correction and training subtype without accumulating history", () => {
    const first = recordAttendanceStatus([], { location: "НАВЧ", trainingLocation: "unit" }, "2026-12-09");
    const next = recordAttendanceStatus(first, { location: "НАВЧ", trainingLocation: "external" }, "2026-12-09");
    expect(next).toHaveLength(1); expect(next[0].id).toBe(first[0].id); expect(next[0].trainingLocation).toBe("external");
    const corrected = recordAttendanceStatus(next, { location: "ПТЗ Новостав" }, "2026-12-09");
    expect(corrected).toHaveLength(1); expect(corrected[0].location).toBe("ПТЗ Новостав"); expect(corrected[0]).not.toHaveProperty("trainingLocation");
    const legacyDay = seedAttendancePeriods(person, "2026-12-09");
    expect(recordAttendanceStatus(legacyDay, { location: "ЛІК" }, "2026-12-09")[0]).not.toHaveProperty("endDate");
  });
  it("inserts a backdated change without overwriting any later confirmed transition", () => {
    const old = [period("early", "2026-12-01", "ВІДП", "2026-12-08"), period("later", "2026-12-09", "ЛІК")];
    const changed = recordAttendanceStatus(old, { location: "НАВЧ", trainingLocation: "unit" }, "2026-12-05");
    expect(changed).toHaveLength(3);
    expect(changed[0]).toMatchObject({ id: "early", endDate: "2026-12-04" });
    expect(changed[1]).toMatchObject({ location: "НАВЧ", startDate: "2026-12-05", endDate: "2026-12-08" });
    expect(changed[2]).toEqual(old[1]);
    expect(recordAttendanceStatus(old, { location: "ОХ" }, "2026-11-29")[0].endDate).toBe("2026-11-30");
  });
  it("rejects overlaps, invalid dates, reversed dates and malformed history instead of guessing", () => {
    for (const raw of [null, {}, [period("same", "2026-12-01"), period("same", "2026-12-09")], [period("a", "2026-12-01", "ВІДП", "2026-12-09"), period("b", "2026-12-09")], [period("a", "2026-02-30")], [period("a", "2026-12-09", "ВІДП", "2026-12-08")], [{ ...period("a", "2026-12-09"), trainingLocation: "unknown" }], [{ ...period("a", "2026-12-09"), location: "bad\u0000" }]]) expect(() => restoreAttendancePeriods(raw)).toThrow();
    expect(attendancePeriodsIssues([period("a", "2026-12-01"), period("b", "2026-12-09")])).toEqual([]);
    expect(restoreAttendancePeriods([])).toEqual([]);
  });
  it("seeds only the already known legacy day, not the month or unknown earlier days", () => {
    expect(seedAttendancePeriods(person, "2026-12-09")).toMatchObject([{ location: "ВІДП", startDate: "2026-12-09", endDate: "2026-12-09" }]);
    expect(seedAttendancePeriods(person, undefined)).toEqual([]);
    const changed = recordPersonAttendanceChange(person, { ...person, location: "ЛІК" }, "2026-12-10", "2026-12-09");
    expect(changed.attendancePeriods).toMatchObject([{ startDate: "2026-12-09", endDate: "2026-12-09" }, { startDate: "2026-12-10", location: "ЛІК" }]);
    expect(changed.attendanceHistoryFrom).toBe("2026-12-09");
  });
  it("retains coverage when a period is shortened, moved or explicitly cleared", () => {
    const original = { ...person, attendancePeriods: [period("a", "2026-12-05", "ВІДП", "2026-12-08")], attendanceHistoryFrom: "2026-12-05" };
    expect(withEditedAttendancePeriods(original, [period("a", "2026-12-06", "ВІДП", "2026-12-07")]).attendanceHistoryFrom).toBe("2026-12-05");
    const cleared = withEditedAttendancePeriods(original, []);
    expect(cleared.attendancePeriods).toEqual([]); expect(cleared.attendanceHistoryFrom).toBe("2026-12-05");
    expect(withEditedAttendancePeriods(original, [period("a", "2026-12-01", "ВІДП", "2026-12-08")]).attendanceHistoryFrom).toBe("2026-12-01");
  });
  it("keeps history through person moves, normalization and encrypted draft roundtrips", () => {
    const initial = data(); const extra = { ...createBlock("crew"), id: "target", slots: 1 };
    const savedPerson = { ...person, attendancePeriods: [period("a", "2026-12-05", "ВІДП", "2026-12-08")], attendanceHistoryFrom: "2026-12-05" };
    const current = normalizeEditorData([...initial.blocks, extra], { "crew:0": savedPerson });
    const moved = moveEditorPerson(current, "crew", 0, "target");
    expect(moved.peopleBySlot["target:0"].attendancePeriods).toEqual(savedPerson.attendancePeriods);
    const raw = { version: 1, unitName: "УМОВНИЙ", reportDate: "2026-12-09", structureType: "company", authorizedStrength: 3, ...moved };
    const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify(raw)))!;
    expect(reopened.data.peopleBySlot["target:0"].attendanceHistoryFrom).toBe("2026-12-05");
    expect(restoreWorkspaceDraft({ ...raw, peopleBySlot: { "target:0": { ...savedPerson, attendanceHistoryFrom: "2026-12-06" } } })).toBeNull();
  });
  it("changes history only for actual status edits, not navigation or metadata", () => {
    const initial = data();
    const metadata = updateEditorPerson(initial, "crew", 0, { note: "Нова примітка" });
    expect(recordBcsAttendanceEdit(initial, metadata, "2026-12-07", "2026-12-09").peopleBySlot["crew:0"]).not.toHaveProperty("attendancePeriods");
    const changed = updateEditorPerson(initial, "crew", 0, { location: "ЛІК" });
    expect(recordBcsAttendanceEdit(initial, changed, "2026-12-10", "2026-12-09").peopleBySlot["crew:0"].attendancePeriods).toHaveLength(2);
    const explicit = { ...person, attendancePeriods: [period("manual", "2026-12-01", "ВІДП", "2026-12-08")], attendanceHistoryFrom: "2026-12-01" };
    expect(recordPersonAttendanceChange(person, explicit, "2026-12-10", "2026-12-09").attendancePeriods).toEqual(explicit.attendancePeriods);
  });
  it("does not borrow an older person's history when a legacy file contains a homonym in another slot", () => {
    const initial = normalizeEditorData([{ ...createBlock("crew"), id: "crew", slots: 2 }], { "crew:0": person });
    expect(() => updateEditorPerson(initial, "crew", 1, { ...person, location: "ЛІК" })).toThrow(/уже є/u);
    const duplicate = normalizeEditorData(initial.blocks, { ...initial.peopleBySlot, "crew:1": { ...person, location: "ЛІК" } });
    const changed = recordBcsAttendanceEdit(initial, duplicate, "2026-12-12", "2026-12-09");
    expect(changed.peopleBySlot["crew:1"].attendancePeriods).toMatchObject([{ location: "ЛІК", startDate: "2026-12-12" }]);
    expect(changed.peopleBySlot["crew:1"].attendancePeriods).toHaveLength(1);
  });
  it("keeps a 0.1.10 checksum without injecting status periods while preserving incomplete-edit protection", () => {
    const original = data(); const oldTag = paymentBcsFingerprint(original);
    const adopted = adoptRestoredBcsAttendance(original, "2026-12-09", "2026-12-07", oldTag);
    expect(adopted.binding.paymentMetadataPending).toBe(false);
    expect(adopted.binding.paymentDataDate).toBe("2026-12-07");
    expect(adopted.data).toBe(original);
    expect(adopted.data.peopleBySlot["crew:0"]).not.toHaveProperty("attendancePeriods");
    expect(adopted.binding.paymentDataFingerprint).toBe(paymentBcsFingerprint(adopted.data));
    expect(adopted.binding.paymentDataFingerprint).toBe(oldTag);
    const partial = updateEditorPerson(original, "crew", 0, { fullName: "НОВ" });
    const pending = adoptRestoredBcsAttendance(partial, "2026-12-09", "2026-12-07", oldTag);
    expect(pending.binding.paymentMetadataPending).toBe(true); expect(pending.binding.paymentLiveData).toBeUndefined();
    expect(pending.data.peopleBySlot["crew:0"]).not.toHaveProperty("attendancePeriods");
  });
  it("clears stale raw leave outside its explicit inclusive range without inventing a return status", () => {
    const edited = withEditedAttendancePeriods(person, [period("leave", "2026-12-05", "ВІДП", "2026-12-08")]);
    const current = syncPersonAttendanceAtDate(edited, "2026-12-09");
    expect(current.location).toBe(""); expect(current.trainingLocation).toBeUndefined();
    expect(statusAtAttendanceDate(current.attendancePeriods!, "2026-12-09")).toBeUndefined();
    expect(statusAtAttendanceDate(current.attendancePeriods!, "2026-12-08")).toEqual({ location: "ВІДП" });
    expect(current.attendancePeriods).toEqual(edited.attendancePeriods);
    expect(person.location).toBe("ВІДП");
  });
  it("derives the matching current state and training subtype only from the covering interval", () => {
    const history = [period("leave", "2026-12-05", "ВІДП", "2026-12-08"), { ...period("training", "2026-12-09", "НАВЧ", "2026-12-12"), trainingLocation: "unit" as const }];
    const synced = syncPersonAttendanceAtDate({ ...person, trainingLocation: "external", attendancePeriods: history }, "2026-12-09");
    expect(synced.location).toBe("НАВЧ"); expect(synced.trainingLocation).toBe("unit");
    expect(statusAtAttendanceDate([period("a", "2026-12-01"), period("b", "2026-12-09", "ЛІК")], "2026-12-09")).toEqual({ location: "ЛІК" });
    expect(statusAtAttendanceDate([period("bad", "")], "2026-12-09")).toBeUndefined();
    expect(statusAtAttendanceDate(history, "invalid")).toBeUndefined();
  });
  it("records Data current-status choices locally while preserving older periods and aligns both forms", () => {
    const previous = { ...person, attendancePeriods: [period("leave", "2026-12-05", "ВІДП", "2026-12-08")], attendanceHistoryFrom: "2026-12-05" };
    const changed = setPersonAttendanceAtDate(previous, { location: "НАВЧ", trainingLocation: "external" }, "2026-12-09", "2026-12-09");
    expect(changed.location).toBe("НАВЧ"); expect(changed.trainingLocation).toBe("external");
    expect(changed.attendancePeriods?.[0]).toEqual(previous.attendancePeriods[0]);
    expect(statusAtAttendanceDate(changed.attendancePeriods!, "2026-12-09")).toEqual({ location: "НАВЧ", trainingLocation: "external" });
    expect(syncPersonAttendanceAtDate(withEditedAttendancePeriods(changed, changed.attendancePeriods), "2026-12-09")).toEqual(changed);
  });
  it("does not expand a covering range on reaffirmation but records an explicit same-label choice in a gap", () => {
    const previous = { ...person, attendancePeriods: [period("leave", "2026-12-05", "ВІДП", "2026-12-08")], attendanceHistoryFrom: "2026-12-05" };
    expect(setPersonAttendanceAtDate(previous, { location: "ВІДП" }, "2026-12-07").attendancePeriods).toEqual(previous.attendancePeriods);
    const gap = setPersonAttendanceAtDate(previous, { location: "ВІДП" }, "2026-12-09");
    expect(gap.attendancePeriods).toHaveLength(2); expect(gap.attendancePeriods?.[1].startDate).toBe("2026-12-09");
    expect(gap.location).toBe("ВІДП");
  });
});
