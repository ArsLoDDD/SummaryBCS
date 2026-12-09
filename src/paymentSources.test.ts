import { describe, expect, it } from "vitest";
import { normalizeEditorData, updateEditorPerson } from "./bcsEditorData";
import { createBlock, emptyPerson, type BlockKind } from "./structure";
import { currentBcsPaymentDate, restoreBcsPaymentSnapshots, snapshotBcsPayments } from "./paymentSources";

const now = new Date("2026-12-09T10:00:00.000Z");
function source() {
  const crew = { ...createBlock("crew"), id: "crew", name: "УМОВНИЙ", slots: 3, crewActual: 0 };
  return normalizeEditorData([crew], {
    "crew:0": { ...emptyPerson("crew"), fullName: "УМОВНИЙ Перший", rank: "солдат", position: "Оператор", location: "НАВЧ", note: "Явна примітка", trainingLocation: "external" },
    "crew:2": { ...emptyPerson("crew"), fullName: "УМОВНИЙ Другий", rank: "солдат", location: "ВІДП" },
  });
}

describe("explicitly dated BCS payroll evidence", () => {
  it("uses the Kyiv calendar across UTC midnight and seasonal offsets", () => {
    expect(currentBcsPaymentDate(new Date("2026-12-08T22:30:00Z"))).toBe("2026-12-09");
    expect(currentBcsPaymentDate(new Date("2026-07-08T21:30:00Z"))).toBe("2026-07-09");
    expect(() => currentBcsPaymentDate(new Date("invalid"))).toThrow("дату");
  });

  it("captures named roster records rather than inventing people from a crew headcount", () => {
    const data = source();
    const before = structuredClone(data);
    const snapshot = snapshotBcsPayments("2026-12-08", data, "export", now);
    expect(snapshot).toMatchObject({ version: 1, date: "2026-12-08", capturedAt: now.toISOString(), origin: "export" });
    expect(snapshot.people).toHaveLength(2);
    expect(snapshot.people[0]).toEqual({ sourceKey: "crew:0", fullName: "УМОВНИЙ Перший", rank: "солдат", position: "Оператор", unitName: "УМОВНИЙ", category: "regular", location: "НАВЧ", note: "Явна примітка", trainingLocation: "external" });
    expect(snapshot.people[1]).not.toHaveProperty("trainingLocation");
    data.peopleBySlot["crew:0"].location = "ЛІК";
    expect(snapshot.people[0].location).toBe("НАВЧ");
    expect(before.peopleBySlot["crew:0"].location).toBe("НАВЧ");
  });

  it("keeps independent dates immutable when the currently edited BCS is changed", () => {
    const data = source();
    const first = snapshotBcsPayments("2026-12-08", data, "confirmed", now);
    const changed = updateEditorPerson(data, "crew", 0, { location: "ЛІК" });
    const second = snapshotBcsPayments("2026-12-09", changed, "confirmed", now);
    const archive = restoreBcsPaymentSnapshots({ [first.date]: first, [second.date]: second });
    expect(archive["2026-12-08"].people[0].location).toBe("НАВЧ");
    expect(archive["2026-12-09"].people[0].location).toBe("ЛІК");
    first.people[0].note = "Зміна поза архівом";
    expect(archive["2026-12-08"].people[0].note).toBe("Явна примітка");
  });

  it("retains each personnel category, including temporary and operationally attached records", () => {
    const kinds: BlockKind[] = ["companyManagement", "attached", "operationalSubordination", "temporary", "temporaryActing"];
    const blocks = kinds.map((kind, index) => ({ ...createBlock(kind), id: `block-${index}`, slots: 1 }));
    const data = normalizeEditorData(blocks, Object.fromEntries(blocks.map((block, index) => [`${block.id}:0`, { ...emptyPerson(block.id), fullName: `УМОВНИЙ ${index}`, rank: "солдат", location: "ПУ" }])));
    const snapshot = snapshotBcsPayments("2026-12-09", data, "confirmed", now);
    expect(Object.fromEntries(snapshot.people.map((person) => [person.sourceKey, person.category]))).toEqual({ "block-0:0": "regular", "block-1:0": "attached", "block-2:0": "operational", "block-3:0": "temporary", "block-4:0": "temporary" });
  });

  it("rejects future or malformed attendance captures, rather than treating a plan as a fact", () => {
    expect(() => snapshotBcsPayments("2026-12-10", source(), "confirmed", now)).toThrow("Майбутній БЧС");
    expect(() => snapshotBcsPayments("2026-12-10", source(), "export", now)).toThrow("Майбутній БЧС");
    for (const date of ["2026-02-30", "09.12.2026", "", "1999-12-09"]) expect(() => snapshotBcsPayments(date, source(), "confirmed", now)).toThrow("коректну дату");
  });

  it("accepts absent legacy archives and roundtrips explicit dated evidence", () => {
    expect(restoreBcsPaymentSnapshots(undefined)).toEqual({});
    const snapshot = snapshotBcsPayments("2026-12-09", source(), "export", now);
    expect(restoreBcsPaymentSnapshots(JSON.parse(JSON.stringify({ [snapshot.date]: snapshot })))).toEqual({ [snapshot.date]: snapshot });
  });

  it("rejects the whole archive if a date, metadata, identity or person payload is damaged", () => {
    const snapshot = snapshotBcsPayments("2026-12-09", source(), "confirmed", now);
    const damaged = [
      null, [], { "not-a-date": snapshot },
      { [snapshot.date]: { ...snapshot, version: 2 } },
      { [snapshot.date]: { ...snapshot, date: "2026-12-08" } },
      { [snapshot.date]: { ...snapshot, origin: "viewed" } },
      { [snapshot.date]: { ...snapshot, capturedAt: "2026-12-09" } },
      { [snapshot.date]: { ...snapshot, capturedAt: "2026-02-30T10:00:00.000Z" } },
      { [snapshot.date]: { ...snapshot, people: [snapshot.people[0], snapshot.people[0]] } },
      ...[{ sourceKey: "" }, { fullName: " " }, { location: false }, { note: "bad\u0000text" }, { category: "unknown" }, { trainingLocation: true }, { trainingLocation: "ТОВ" }, { trainingLocation: null }].map((patch) => ({ [snapshot.date]: { ...snapshot, people: [{ ...snapshot.people[0], ...patch }] } })),
    ];
    for (const raw of damaged) expect(() => restoreBcsPaymentSnapshots(raw)).toThrow();
    expect(() => restoreBcsPaymentSnapshots({ "2026-12-08": { ...snapshot, date: "2026-12-08" }, [snapshot.date]: { ...snapshot, people: [{}] } })).toThrow();
  });
  it("projects sorted fullperiodhistory and preserves its authoritativecoverage boundary", () => {
    const data = source();
    data.peopleBySlot["crew:0"].attendancePeriods = [{ id: "second", location: "ЛІК", startDate: "2026-12-05" }, { id: "first", location: "ВІДП", startDate: "2026-12-01", endDate: "2026-12-04" }];
    data.peopleBySlot["crew:0"].attendanceHistoryFrom = "2026-11-30";
    const snapshot = snapshotBcsPayments("2026-12-09", data, "live", now);
    expect(snapshot.people[0].attendancePeriods?.map((period) => period.id)).toEqual(["first", "second"]);
    expect(snapshot.people[0].attendanceHistoryFrom).toBe("2026-11-30");
    data.peopleBySlot["crew:0"].attendancePeriods[0].location = "ОХ";
    expect(snapshot.people[0].attendancePeriods?.[1].location).toBe("ЛІК");
    expect(restoreBcsPaymentSnapshots(JSON.parse(JSON.stringify({ [snapshot.date]: snapshot })))).toEqual({ [snapshot.date]: snapshot });
  });
  it("can read deprecated period-only archives but never creates them or future daily facts", () => {
    const data = source(); data.peopleBySlot["crew:0"].attendancePeriods = [{ id: "past", location: "ЛІК", startDate: "2026-12-05", endDate: "2026-12-08" }];
    const actual = snapshotBcsPayments("2026-12-09", data, "live", now);
    const snapshot = { ...actual, date: "2026-12-10", origin: "periods" as const, people: actual.people.filter((person) => person.attendancePeriods !== undefined) };
    expect(snapshot.origin).toBe("periods"); expect(snapshot.people).toHaveLength(1);
    expect(snapshot.people[0].attendanceHistoryFrom).toBe("2026-12-05");
    expect(restoreBcsPaymentSnapshots({ [snapshot.date]: snapshot })[snapshot.date]).toEqual(snapshot);
    const bad = structuredClone(snapshot); delete bad.people[0].attendancePeriods;
    expect(() => restoreBcsPaymentSnapshots({ [snapshot.date]: bad })).toThrow();
    expect(() => restoreBcsPaymentSnapshots({ [snapshot.date]: { ...snapshot, origin: "live" } })).toThrow();
    expect(() => snapshotBcsPayments("2026-12-10", data, "live", now)).toThrow("Майбутній БЧС");
  });
  it("keeps explicitemptyhistory distinct from missinglegacyhistory and rejects damaged/overlapping ranges", () => {
    const data = source(); data.peopleBySlot["crew:0"].attendancePeriods = []; data.peopleBySlot["crew:0"].attendanceHistoryFrom = "2026-12-02";
    const snapshot = snapshotBcsPayments("2026-12-09", data, "live", now);
    expect(snapshot.people[0]).toMatchObject({ attendancePeriods: [], attendanceHistoryFrom: "2026-12-02" });
    expect(snapshot.people[1]).not.toHaveProperty("attendancePeriods");
    for (const patch of [
      { attendanceHistoryFrom: "bad" },
      { attendancePeriods: undefined, attendanceHistoryFrom: "2026-12-01" },
      { attendanceHistoryFrom: "2026-12-05", attendancePeriods: [{ id: "first", location: "ЛІК", startDate: "2026-12-01" }] },
      { attendancePeriods: [{ id: "first", location: "ЛІК", startDate: "2026-12-01", endDate: "2026-12-05" }, { id: "second", location: "ВІДП", startDate: "2026-12-05" }] },
      { attendancePeriods: [{ id: "bad\ud800", location: "ЛІК", startDate: "2026-12-01" }] },
    ]) {
      const invalid = structuredClone(snapshot); Object.assign(invalid.people[0], patch);
      expect(() => restoreBcsPaymentSnapshots({ [snapshot.date]: invalid })).toThrow();
    }
  });
});
