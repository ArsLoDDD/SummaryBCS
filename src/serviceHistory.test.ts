import { describe, expect, it } from "vitest";
import { assignEditorPerson, normalizeEditorData } from "./bcsEditorData";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { recordServiceDay, saveServiceCard, serviceDayStatus, serviceFields, type ServiceEvent } from "./serviceHistory";
import { createBlock, emptyPerson, peopleForExport, personHasAnyData, type PersonInput } from "./structure";

const date = "2028-02-29";
const status: ServiceEvent = { id: "status", date, location: "НАВЧ", source: "manual" };
const note: ServiceEvent = { id: "note", date, time: "13:10", source: "manual", note: "Прибуття" };

function person(fields: Partial<PersonInput> = {}): PersonInput {
  return { ...emptyPerson("a"), fullName: "ТЕСТ Приклад", rank: "солдат", ...fields };
}

function blocks() {
  return ["a", "b"].map((id, i) => ({ ...createBlock("department"), id, slots: 1, battalionUnit: "company" + (i + 1) }));
}

function draft(card: PersonInput) {
  return {
    version: 1, unitName: "Приклад", structureType: "battalion", battalionTotal: true, authorizedStrength: 100,
    reportDate: date, blocks: blocks(), peopleBySlot: { "a:0": card },
  };
}

describe("person service records", () => {
  it("normalizes only service fields, keeps same-day notes and orders by ISO date then time without mutating the draft", () => {
    const history = [
      { ...note, note: "  Прибуття\nРеєстрація  ", territory: "  Місто Б  ", extra: "unknown" },
      { ...note, id: "early", time: "08:00" },
      { ...status, through: date, territory: "   " },
      { ...note, id: "previous", date: "2028-02-28", time: "23:59" },
    ];
    const fields = serviceFields({ staffSince: "2027-10-01", territory: " Місто А ", serviceHistory: history, name: "other" });
    expect(fields).toEqual({
      staffSince: "2027-10-01", territory: "Місто А",
      serviceHistory: [history[3], status, history[1], { ...note, note: "Прибуття\nРеєстрація", territory: "Місто Б" }],
    });
    expect(history[0].territory).toBe("  Місто Б  ");
    expect(serviceFields(fields)).toEqual(fields);
    expect(serviceFields({ ...person(), staffSince: "", territory: " " })).toEqual({});
    expect(serviceFields({ serviceHistory: [] })).toEqual({ serviceHistory: [] });
  });

  it("enforces field limits, valid dates and times, unique ids, sources, nonempty contents and bounded status periods", () => {
    const exact = { territory: "А".repeat(250), serviceHistory: [{ ...note, note: "п".repeat(1000) }] };
    expect(serviceFields(exact)).toEqual(exact);
    for (const fields of [
      { staffSince: "2027-02-29" }, { territory: "А".repeat(251) }, { territory: "А\nБ" }, { serviceHistory: {} },
      { serviceHistory: [null] }, { serviceHistory: [status, { ...note, id: " status " }] },
      { serviceHistory: Array(20001).fill(note) },
    ]) expect(() => serviceFields(fields)).toThrow();
    for (const patch of [
      { id: "" }, { source: "other" }, { date: "2028-02-30" }, { time: "24:00" }, { time: "08:60" },
      { location: "unknown" }, { location: undefined, note: " " }, { note: "п".repeat(1001) }, { note: "\u0000" },
      { through: "2028-02-28" }, { through: "2028-02-30" }, { through: "2028-03-01", location: undefined, note: "Запис" },
    ]) expect(() => serviceFields({ serviceHistory: [{ ...status, ...patch }] })).toThrow();
  });

  it("rejects overlapping day statuses at inclusive boundaries even with a note between them", () => {
    const period = { ...status, date: "2028-02-27", through: date };
    const overlap = { ...status, id: "second", location: "ВІДП" };
    const between = { ...note, date: "2028-02-28" };
    expect(() => serviceFields({ serviceHistory: [overlap, between, period] })).toThrow(/29\.02\.2028/);
    const next = { ...overlap, date: "2028-03-01" };
    expect(serviceFields({ serviceHistory: [next, between, period] }).serviceHistory).toEqual([period, between, next]);
  });
});

describe("single-day confirmations", () => {
  it("only combines consecutive import days, keeps gaps and notes, and leaves prior versions intact", () => {
    const initial = person({ serviceHistory: [note] });
    const left = recordServiceDay(initial, "2028-02-28", "НАВЧ", "import");
    const gap = recordServiceDay(left, "2028-03-01", "НАВЧ", "import");
    expect(serviceDayStatus(gap, date)).toBeUndefined();
    const full = recordServiceDay(gap, date, "НАВЧ", "import");
    expect(full.serviceHistory).toEqual([
      { id: expect.any(String), source: "import", date: "2028-02-28", through: "2028-03-01", location: "НАВЧ" },
      note,
    ]);
    expect(recordServiceDay(full, date, "НАВЧ", "import")).toEqual(full);
    const trimmed = recordServiceDay(full, date, "", "bcs");
    expect(serviceDayStatus(trimmed, date)).toBeUndefined();
    for (const day of ["2028-02-28", "2028-03-01"]) {
      const single = serviceDayStatus(trimmed, day);
      expect(single?.date).toBe(day);
      expect(single?.through).toBeUndefined();
    }
    expect(new Set(trimmed.serviceHistory?.map(({ id }) => id)).size).toBe(3);
    expect(gap.serviceHistory).toHaveLength(3);
    expect(left.serviceHistory?.[0]).not.toHaveProperty("through");
    expect(initial.serviceHistory).toEqual([note]);
  });

  it("splits a period on correction or removal, preserves both sides, and merges it again on reimport", () => {
    const original = person({ serviceHistory: [
      { ...status, source: "import", date: "2028-02-27", through: "2028-03-02" }, note,
    ] });
    const changed = recordServiceDay(original, date, "ВІДП", "bcs");
    expect(changed.serviceHistory).toHaveLength(4);
    expect(serviceDayStatus(changed, "2028-02-28")).toMatchObject({ date: "2028-02-27", through: "2028-02-28", location: "НАВЧ" });
    expect(serviceDayStatus(changed, date)).toMatchObject({ date, location: "ВІДП", source: "bcs" });
    expect(serviceDayStatus(changed, "2028-03-01")).toMatchObject({ date: "2028-03-01", through: "2028-03-02", location: "НАВЧ" });
    const cleared = recordServiceDay(changed, date, "", "bcs");
    expect(serviceDayStatus(cleared, date)).toBeUndefined();
    expect(cleared.serviceHistory).toContainEqual(note);
    expect(recordServiceDay(cleared, date, "", "bcs")).toEqual(cleared);
    const restored = recordServiceDay(cleared, date, "НАВЧ", "import");
    expect(restored.serviceHistory).toEqual(original.serviceHistory);
    expect(recordServiceDay(person({ serviceHistory: [{ ...status, source: "bcs" }] }), date, "", "bcs").serviceHistory).toEqual([]);
  });

  it("keeps manual evidence intact on imports, direct corrections and clear commands", () => {
    const manual = person({ serviceHistory: [{ ...status, date: "2028-02-26", through: "2028-03-01" }, note] });
    for (const source of ["import", "bcs"] as const) {
      expect(recordServiceDay(manual, date, "НАВЧ", source)).toEqual(manual);
      expect(() => recordServiceDay(manual, date, "ВІДП", source)).toThrow(/ручний/);
      expect(() => recordServiceDay(manual, date, "", source)).toThrow(/ручний/);
    }
    expect(() => recordServiceDay(manual, "2028-02-30", "НАВЧ", "import")).toThrow();
    expect(() => recordServiceDay(manual, date, "unknown", "import")).toThrow();
  });

  it("matches an independent calendar over two years of out-of-order confirmations, replacements, gaps and deletions", () => {
    const days = Array.from({ length: 731 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10));
    const expected = new Map<string, string>();
    let card = person();
    // A stride coprime with 731 visits every day once per pass.
    for (let i = 0; i < days.length * 3; i++) {
      const index = i * 31 % days.length;
      const day = days[index];
      const value = i < days.length ? "НАВЧ" : index % 13 === 0 ? "" : index % 4 === 0 ? "ВІДП" : "НАВЧ";
      if (value) expected.set(day, value);
      else expected.delete(day);
      card = recordServiceDay(card, day, value, "import");
    }
    expect(serviceFields(card).serviceHistory).toBeDefined();
    expect(days.map((day) => serviceDayStatus(card, day)?.location)).toEqual(days.map((day) => expected.get(day)));
    expect(serviceDayStatus(card, "2026-12-31")).toBeUndefined();
    expect(serviceDayStatus(card, "2029-01-01")).toBeUndefined();
  });
});

describe("card, saved workspace and export", () => {
  it("records a new location and territory on the report day only, without duplicating them on unrelated edits", () => {
    const card = saveServiceCard(undefined, person({ location: "НАВЧ", territory: "  Місто А  ", staffSince: "2028-01-01" }), date);
    expect(serviceDayStatus(card, date)).toMatchObject({ source: "bcs", location: "НАВЧ" });
    expect(serviceDayStatus(card, "2028-01-01")).toBeUndefined();
    expect(card.serviceHistory?.filter((e) => e.territory === "Місто А")).toHaveLength(1);
    const later = saveServiceCard(card, { ...card, position: "Посада" }, "2028-03-01");
    expect(later.serviceHistory).toEqual(card.serviceHistory);
    const changed = saveServiceCard(later, { ...later, territory: "Місто Б" }, "2028-03-01");
    expect(changed.serviceHistory?.filter((e) => e.territory).map((e) => [e.date, e.territory]))
      .toEqual([[date, "Місто А"], ["2028-03-01", "Місто Б"]]);
    expect(serviceDayStatus(changed, "2028-03-01")).toBeUndefined();
    const explicit = saveServiceCard(later, { ...later, territory: "Місто Б",
      serviceHistory: [...later.serviceHistory!, { ...note, date: "2028-03-01", territory: "Місто Б" }] }, "2028-03-01");
    expect(explicit.serviceHistory?.filter((e) => e.territory === "Місто Б")).toHaveLength(1);
  });

  it("only updates the current card status for a record that covers the report date", () => {
    const before = person({ location: "ВІДП", territory: "Місто А" });
    const past = saveServiceCard(before, { ...before, serviceHistory: [
      { ...status, date: "2028-02-27", territory: "Місто Б" }, note,
    ] }, date);
    expect(past.location).toBe("ВІДП");
    expect(past.territory).toBe("Місто А");
    const edited = saveServiceCard(past, { ...past, serviceHistory: [
      { ...status, date: "2028-02-27", through: date, territory: "Місто Б" }, note,
    ] }, date);
    expect(edited.location).toBe("НАВЧ");
    expect(edited.territory).toBe("Місто А");
    expect(() => saveServiceCard(edited, { ...edited, location: "ВІДП" }, date)).toThrow(/ручний/);
  });

  it("distinguishes an explicitly cleared admission date from a legacy card", () => {
    const before = person({ staffSince: "2027-11-01" });
    const changed = saveServiceCard(before, { ...before, staffSince: undefined }, date);
    expect(changed.staffSince).toBeUndefined();
    expect(changed.serviceHistory).toEqual([]);
    expect(saveServiceCard(person(), person(), date).serviceHistory).toBeUndefined();
  });

  it("clears optional card fields through the real editor without erasing dated evidence", () => {
    const card = person({ staffSince: "2027-11-01", territory: "Місто А", serviceHistory: [note] });
    const data = normalizeEditorData(blocks(), { "a:0": card });
    const saved = saveServiceCard(card, { ...card, staffSince: undefined, territory: undefined }, date);
    const after = assignEditorPerson(data, { blockId: "a", index: 0 }, "a", saved).peopleBySlot["a:0"];
    expect(after.staffSince).toBeUndefined();
    expect(after.territory).toBeUndefined();
    expect(after.serviceHistory).toEqual([note]);
  });

  it("restores local fields across a transfer and a saved JSON round trip, but excludes them from BCS export", () => {
    const card = person({ location: "НАВЧ", positionIndex: "002", staffSince: "2028-01-02", territory: " Місто А ",
      serviceHistory: [note, status], note: "У БЧС" });
    const workspace = restoreWorkspaceDraft(draft(card))!;
    const current = workspace.data.peopleBySlot["a:0"];
    expect(current).toMatchObject({ territory: "Місто А", staffSince: card.staffSince, serviceHistory: [status, note] });
    const transferred = assignEditorPerson(workspace.data, { blockId: "a", index: 0 }, "b", current);
    const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify({ ...workspace.draft, ...transferred })))!;
    const moved = reopened.data.peopleBySlot["b:0"];
    expect(moved).toEqual({ ...current, blockId: "b" });
    expect(Object.values(reopened.data.peopleBySlot).filter((p) => p.fullName === current.fullName)).toHaveLength(1);
    const exported = peopleForExport(reopened.data.blocks, reopened.data.peopleBySlot).find((p) => p.fullName === current.fullName)!;
    expect(exported).toMatchObject({ fullName: current.fullName, location: "НАВЧ", note: "У БЧС" });
    for (const field of ["serviceHistory", "staffSince", "territory", "positionIndex"]) expect(exported).not.toHaveProperty(field);
    expect(moved.serviceHistory).toEqual([status, note]);
  });

  it("retains the distinction between absent and cleared history and rejects a malformed draft", () => {
    expect(restoreWorkspaceDraft(draft(person()))!.data.peopleBySlot["a:0"]).not.toHaveProperty("serviceHistory");
    expect(restoreWorkspaceDraft(draft(person({ serviceHistory: [] })))!.data.peopleBySlot["a:0"].serviceHistory).toEqual([]);
    expect(restoreWorkspaceDraft(draft(person({ serviceHistory: [status, status] })))).toBeNull();
    expect(restoreWorkspaceDraft(draft(person({ staffSince: "2027-02-29" })))).toBeNull();
    expect(personHasAnyData({ ...emptyPerson("a"), serviceHistory: [note] })).toBe(true);
  });
});
