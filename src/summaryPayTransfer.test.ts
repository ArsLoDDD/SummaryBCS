import { invoke } from "@tauri-apps/api/core";
import { describe, expect, it, vi } from "vitest";
import { paymentDays, type PaymentDayChoice } from "./paymentsModel";
import { changePayDays, indexPaySources, newSummaryPay, payMonthRows } from "./summaryPayModel";
import { payReportPreview } from "./summaryPayReport";
import { payPersonId, restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import { applyPayTable, preparePayTable } from "./summaryPayTable";
import { buildSharedTable, marksOnlyTable, parseSharedTable, sharedTableName, writeSharedTable, type SharedPayTable } from "./summaryPayTransfer";
import type { PayBcsFile, PayBcsPerson, SummaryPayState } from "./summaryPayTypes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const month = "2028-02";
const dates = paymentDays(month);
const day = (n: number) => dates[n - 1];
const now = day(29);
const first = "Група А", second = "Група Б";
const name = "МАКЕТ Мар’яна", other = "ЗРАЗОК Іван";
const id = payPersonId(name);
const person = (fullName = name, unit = first, location = "ШТАБ"): PayBcsPerson =>
  ({ fullName, unit, location, position: "Посада", rank: "Звання" });
const roster = (n: number, ...people: PayBcsPerson[]): PayBcsFile =>
  ({ kind: "bcs", fileName: "private-bcs.xlsx", date: day(n), people, warnings: [] });
const base = (...files: PayBcsFile[]): SummaryPayState => ({ ...newSummaryPay(), month, files });
const restore = (value: SummaryPayState) => restoreSummaryPay(JSON.parse(serializeSummaryPay(value)));
const sources = (s: SummaryPayState) => indexPaySources(s.files, s.month, s.editorTables?.[s.month]);
const rows = (s: SummaryPayState) => payMonthRows(s, sources(s), now);
// Keep exercising the original additive workflow with its actual v1 payload.
const share = (s: SummaryPayState) => parseSharedTable(JSON.stringify(buildSharedTable(s, rows(s), sources(s), 1)));
const full = (s: SummaryPayState) => parseSharedTable(JSON.stringify(buildSharedTable(s, rows(s), sources(s))));
const merge = (s: SummaryPayState, table: SharedPayTable) => applyPayTable(preparePayTable(s, table, now), new Set());

describe("Картки виплат у JSON версії 2", () => {
  it("retains original periods, raw decisions and manual fallbacks, without leaking sources or other months", () => {
    const sender = base(roster(1, person()), roster(2, person()), roster(29, person()));
    const periods = [{ from: "2028-01-23", through: day(4) }, { from: day(28) }];
    const units = [{ unit: first, from: day(1), through: day(3) }, { unit: second, from: day(4), through: "2028-03-10" }];
    sender.profiles[id] = {
      periods: [{ from: "2026-01-01", through: "2026-12-31" }, ...periods],
      units: [...units, { from: "2028-04-01", unit: "private-unit" }],
    };
    const sanction = { order: "Наказ 1", unit: first, from: day(2), through: day(4) };
    sender.reportPeople = { [id]: { taxId: "0000000000", attachedMonths: [month],
      sanctions: { [month]: sanction, "2028-01": { order: "private-order", unit: first } } } };
    sender.edits[id] = { [day(2)]: "БР", [day(3)]: "ВІДП", [day(8)]: "БР30", "2028-04-01": "30Б" };
    const table = full(sender);
    expect(table.version).toBe(2);
    expect(table.people[0].attached).toBe(true);
    expect(table.people[0].card).toEqual({
      profile: { periods, units }, taxId: "0000000000", sanction,
      manual: { [day(2)]: "30", [day(3)]: null },
    });
    expect(table.people[0].days).toEqual({ [day(1)]: "30", [day(2)]: "БР", [day(3)]: "ВІДП", [day(29)]: "30" });
    expect(JSON.stringify(table)).not.toMatch(/2026-|2028-04|private-/u);
    const marks = marksOnlyTable(table);
    expect(marks).toEqual(share(sender));
    expect(marks.people[0].days).toMatchObject({ [day(2)]: "ПУСТО", [day(3)]: "ПУСТО", [day(4)]: "ПУСТО" });
    expect(marks.people[0]).not.toHaveProperty("card");
    expect(table).toEqual(full(sender));
  });

  it("exports a completely inactive month without fabricating a start date", () => {
    const sender = base(roster(1, person()));
    sender.profiles[id] = { periods: [{ from: "2028-03-01" }] };
    expect(full(sender).people[0]).toMatchObject({ card: { profile: { periods: [] } }, calendar: dates.map(() => null), days: {} });
  });

  it("rejects mismatched versions, dates, units, unexpected card fields and invalid manual fallbacks", () => {
    const table = full(base(roster(1, person())));
    const row = table.people[0];
    const card = row.card!;
    const bad = [
      undefined, null, { ...card, sources: [] }, { ...card, taxId: 123 }, { ...card, profile: {} },
      { profile: { periods: [] } }, { profile: { periods: [{ from: day(2) }] } },
      { profile: { ...card.profile, units: [{ unit: second, from: day(1) }] } },
      { profile: { ...card.profile, units: [{ unit: first, from: "2028-03-01" }] } },
      { ...card, manual: { [day(1)]: "invalid" } }, { ...card, manual: { [day(2)]: null } },
      { ...card, sanction: { unit: first, order: "Наказ", through: "2028-03-01" } },
    ];
    for (const value of bad) expect(() =>
      parseSharedTable(JSON.stringify({ ...table, people: [{ ...row, card: value }] }))).toThrow();
    for (const version of [1, 3]) expect(() => parseSharedTable(JSON.stringify({ ...table, version }))).toThrow();
  });
});

describe("Обмін зведеною таблицею виплат за місяць", () => {
  it("round-trips daily units, staffing gaps, leap day, attachment and no-pay days without sending private records", () => {
    const sender = base(roster(1, person(), person(other)), roster(29, person(name, second, "ЛІК")));
    sender.files.push({ kind: "pbd", fileName: "private-pbd.docx", date: day(2), warnings: [],
      facts: [{ fullName: name, date: day(2), status: "БР", reason: "private-reason" }] });
    sender.profiles[id] = {
      periods: [{ from: day(2), through: day(6) }, { from: day(29) }],
      units: [{ from: day(1), through: day(3), unit: first }, { from: day(4), unit: second }],
    };
    sender.reportPeople = { [id]: { taxId: "private-tax", attachedMonths: [month],
      sanctions: { [month]: { order: "private-order", unit: second, from: day(5), through: day(6) } } } };
    sender.edits[id] = { [day(1)]: "30", [day(4)]: "30Б", [day(5)]: "БР", [day(7)]: "БР30", "2028-03-01": "ВІДП" };
    const before = structuredClone(sender);
    const table = share(sender);
    expect(table.people).toHaveLength(2);
    expect(JSON.stringify(table)).not.toMatch(/private-|2028-03|taxId|sanctions|sourceKey/u);
    const shared = table.people.find((p) => p.fullName === name)!;
    expect(shared.calendar.slice(0, 7)).toEqual([null, first, first, second, second, second, null]);
    expect(shared.days).toEqual({ [day(2)]: "БР", [day(4)]: "30Б", [day(5)]: "ПУСТО", [day(6)]: "ПУСТО", [day(29)]: "ЛІК" });
    const receiver = { ...base(), month: "2028-03" };
    const loaded = restore(merge(receiver, table));
    expect(sender).toEqual(before);
    expect(receiver).toEqual({ ...base(), month: "2028-03" });
    expect(loaded.month).toBe(month);
    expect(loaded.files).toEqual([]);
    expect(loaded.reportPeople?.[id]?.attachedMonths).toContain(month);
    const history = rows(loaded).find((row) => row.id === id)!;
    expect(history.cells.filter((cell) => cell.active).map((cell) => cell.date)).toEqual([2, 3, 4, 5, 6, 29].map(day));
    expect(history.cells[2]).toMatchObject({ active: true, unit: first, choice: undefined });
    expect(history.cells[3]).toMatchObject({ active: true, unit: second, choice: "30Б" });
    expect(history.cells[28].choice).toBe("ЛІК");
    const index = sources(loaded);
    const preview = payReportPreview(loaded, rows(loaded), index, index.units, [], "", ["100", "30", "10"]);
    expect(preview.people.find((p) => p.id === id)).toMatchObject({
      category: "attached", position: "Посада", days: { [day(2)]: "БР", [day(4)]: "30Б" },
    });
    expect(share(loaded).people).toEqual(expect.arrayContaining(table.people));
    expect(merge(loaded, table)).toBe(loaded);
  });

  it("combines sheets from several users by full name, retaining earlier dates and other months", () => {
    const a = share(base(roster(1, person())));
    const b = share(base(roster(9, person("макет  Мар'яна", first, "ВІДП"), person(other, second))));
    const receiver = base();
    receiver.edits[id] = { "2028-01-31": "БР30" };
    const merged = restore(merge(merge(receiver, a), b));
    expect(rows(merged)).toHaveLength(2);
    const current = rows(merged).find((row) => row.id === id)!;
    expect(current.cells.filter((c) => c.choice).map((c) => c.choice)).toEqual(["30", "ВІДП"]);
    expect(rows(merged).find((r) => r.fullName === other)?.unit).toBe(second);
    expect(merged.edits).toEqual(receiver.edits);
    expect(rows(restore(merge(base(), share(merged))))).toHaveLength(2);
  });

  it("merges a split month and lets the recipient resolve an overlapping day even at the same rate", () => {
    const a = base(roster(1, person()), roster(2, person()));
    a.profiles[id] = { periods: [{ from: day(1), through: day(2) }] };
    const b = base(roster(2, person(name, second)), roster(3, person(name, second)));
    b.profiles[id] = { periods: [{ from: day(2), through: day(3) }] };
    const received = merge(base(), share(a));
    const plan = preparePayTable(received, share(b), now);
    expect(plan.conflicts).toMatchObject([{ date: day(2), currentUnit: first, incomingUnit: second, current: "30", incoming: "30" }]);
    const accepted = restore(applyPayTable(plan, new Set([0])));
    const kept = restore(applyPayTable(plan, new Set()));
    const covered = (state: SummaryPayState) => rows(state)[0].cells.filter((cell) => cell.active).map((cell) => cell.unit);
    expect(covered(received)).toEqual([first, first]);
    expect(covered(kept)).toEqual([first, first, second]);
    expect(covered(accepted)).toEqual([first, second, second]);
    expect(share(accepted).people[0].calendar.slice(0, 4)).toEqual([first, second, second, null]);
  });

  it("keeps the unit of a manual decision in a previously blank imported cell", () => {
    const received = merge(base(), share(base(roster(1, person()))));
    const local = changePayDays(received, id, day(2), day(2), "БР");
    const plan = preparePayTable(local, share(base(roster(2, person(name, second)), roster(3, person(name, second)))), now);
    expect(plan.protectedDays).toBe(1);
    const updated = restore(applyPayTable(plan, new Set()));
    expect(rows(updated)[0].cells[1]).toMatchObject({ manual: "БР", choice: "БР", unit: first });
    expect(rows(updated)[0].cells[2]).toMatchObject({ choice: "30", unit: second });
  });

  it("keeps the original Editor identifier across two handoffs and a name correction", () => {
    const firstUser = base();
    firstUser.editorTables = { [month]: [{ id, editorId: "test-editor-1", fullName: name, position: "Посада",
      rank: "Звання", unit: first, days: { [day(2)]: "БР" } }] };
    const secondUser = restore(merge(base(), share(firstUser)));
    const receiver = changePayDays(restore(merge(base(), share(secondUser))), id, day(4), day(4), "ЛІК");
    const corrected = "МАКЕТ Марія";
    const table = share(secondUser);
    table.people[0].fullName = corrected;
    table.people[0].days[day(5)] = "30Б";
    const updated = restore(merge(receiver, table));
    expect(rows(updated).map((p) => p.fullName)).toEqual([corrected]);
    expect(share(updated).people[0]).toMatchObject({ fullName: corrected, editorId: "test-editor-1",
      days: { [day(2)]: "БР", [day(4)]: "ЛІК", [day(5)]: "30Б" } });
    expect(JSON.stringify(share(updated))).not.toContain(name);
  });

  it("honors local manual overrides and eligibility even when the recipient accepts all eligible replacements", () => {
    const incoming = base(roster(1, person()));
    incoming.edits[id] = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [day(n), "БР" as const]));
    const receiver = changePayDays(base(roster(3, person())), id, day(2), day(2), "ПУСТО");
    receiver.profiles[id] = { periods: [{ from: day(2) }] };
    receiver.reportPeople = { [id]: { taxId: "local-only", sanctions: {
      [month]: { unit: first, order: "local-order", from: day(4), through: day(4) },
    } } };
    const before = structuredClone(receiver);
    const plan = preparePayTable(receiver, share(incoming), now);
    expect(plan.protectedDays).toBe(3);
    expect(plan.conflicts.map((c) => c.date)).toEqual([day(3)]);
    const keep = applyPayTable(plan, new Set());
    expect(rows(keep)[0].cells.slice(0, 5).map((c) => c.choice)).toEqual([undefined, "ПУСТО", "30", undefined, "БР"]);
    const replace = restore(applyPayTable(plan, new Set(plan.conflicts.keys())));
    expect(rows(replace)[0].cells.slice(0, 5).map((c) => c.choice)).toEqual([undefined, "ПУСТО", "БР", undefined, "БР"]);
    expect(replace.reportPeople).toEqual(before.reportPeople);
    expect(replace.edits).toEqual(before.edits);
    expect(receiver).toEqual(before);
  });

  it("includes every page, rejects partial grids and preserves all payment codes", () => {
    const people = Array.from({ length: 167 }, (_, n) => person("МАКЕТ Особа " + n, n % 2 ? first : second));
    const state = base(roster(1, ...people));
    const choices: PaymentDayChoice[] = ["БР", "БР30", "30", "30Б", "ПУСТО", "ВІДП", "ВІДР", "ЛІК", "НАВЧ", "ПТЗ"];
    state.edits[payPersonId(people[166].fullName)] = Object.fromEntries(choices.map((value, i) => [day(i + 1), value]));
    expect(() => buildSharedTable(state, rows(state).slice(0, 160), sources(state))).toThrow();
    const loaded = rows(restore(merge(base(), share(state))));
    expect(loaded).toHaveLength(people.length);
    expect(loaded.find((p) => p.fullName === people[166].fullName)?.cells.slice(0, 10).map((c) => c.choice)).toEqual(choices);
  });

  it("rejects unexpected data, impossible dates, invalid values and duplicate identifiers", () => {
    const table = share(base(roster(1, person())));
    const item = table.people[0];
    const badRows = [
      { days: { "2028-03-01": "30" } }, { days: { [day(3)]: "invalid" } },
      { calendar: item.calendar.slice(1) }, { calendar: [null, ...item.calendar.slice(1)] },
      { calendar: [true, ...item.calendar.slice(1)] }, { fullName: " " }, { taxId: "unwanted" },
    ];
    const badFiles = [
      { ...table, version: 2 }, { ...table, format: "another-format" }, { ...table, people: [] },
      { ...table, people: [{ ...item, editorId: "same" }, { ...item, editorId: "same", fullName: other }] },
      ...badRows.map((patch) => ({ ...table, people: [{ ...item, ...patch }] })),
    ];
    for (const bad of badFiles) expect(() => parseSharedTable(JSON.stringify(bad))).toThrow();
    expect(() => parseSharedTable("{")).toThrow();
  });

  it("writes a reusable monthly JSON file with exactly one extension", async () => {
    const table = share(base(roster(1, person())));
    const payload = JSON.stringify(table);
    const path = sharedTableName(month);
    expect(path).toMatch(/лютий 2028\.json$/u);
    const native = vi.mocked(invoke);
    native.mockResolvedValue(path);
    for (const destination of [path, path.slice(0, -5)]) {
      await expect(writeSharedTable(table, destination)).resolves.toBe(path);
      expect(native).toHaveBeenLastCalledWith("payments_write_summary", { path, payload });
    }
  });
});
