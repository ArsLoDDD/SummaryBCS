import { describe, expect, it } from "vitest";
import { newCountExclusions, planWorkbookImport, readWorkbook, suggestParent, summaryGroups, type WorkbookPreview } from "./bcsWorkbookImport";
import { restoreWorkspaceDraft, type RestoredWorkspace } from "./bcsWorkspaceDraft";
import { paymentBcsFingerprint } from "./paymentBcsLive";
import { snapshotBcsPayments } from "./paymentSources";
import { rosterIndex, rosterNameKey } from "./rosterIdentity";
import { serviceDayStatus } from "./serviceHistory";
import { createBlock, emptyPerson, personKey, type PersonInput } from "./structure";

const prior = "2026-12-13";
const day = "2026-12-14";
const next = "2026-12-15";
const parents = ["company1", "company2"];
const company = { parents: [], target: "company1" };
const names = ["ПРИКЛАД Іван", "ТЕСТ-Б Мар’яна", "ТЕСТ-В Олег", "ТЕСТ-Г Анна"];

// Same shape as the native reader. Row-based IDs can change between layouts.
function group(id: string, rows: [string, string][]) {
  const block = { ...createBlock("companyManagement"), id, slots: rows.length || 1 };
  const people: Record<string, PersonInput> = {};
  rows.forEach(([fullName, location], i) => {
    people[personKey(id, i)] = { ...emptyPerson(id), fullName, location, rank: "солдат" };
  });
  return { block, people };
}

function summary(left = "row-7", right = "row-11") {
  const a = group(left, [[names[0], "ПУ"], [names[1], "ШТАБ"], [names[2], "ВІДП"]]);
  const b = group(right, [[names[3], "ЗАБ"]]);
  return {
    version: 1, unitName: "Батальйон", reportDate: day, structureType: "battalion",
    authorizedStrength: 81, battalionTotal: true, warnings: ["Перевірте назву."],
    summaryUnits: [
      { name: "1 рота", blockIds: [left], battalionUnit: "company1" },
      { name: "Група Б", blockIds: [right] },
    ],
    blocks: [{ ...a.block, battalionUnit: "company1", battalionStrength: 10 }, { ...b.block, battalionStrength: 11 }],
    peopleBySlot: { ...a.people, ...b.people },
  };
}

function flat(date: string, ...rows: [string, string][]) {
  const { block, people } = group("row-7", rows);
  return readWorkbook({
    version: 1, unitName: "Підрозділ", reportDate: date, structureType: "company", authorizedStrength: 10,
    blocks: [block], peopleBySlot: people,
  });
}

function reopen(preview: WorkbookPreview) {
  const restored = restoreWorkspaceDraft(JSON.parse(JSON.stringify(preview.restored.draft)));
  expect(restored).not.toBeNull();
  expect(restored!.draft.paymentDataFingerprint).toBe(paymentBcsFingerprint(restored!.data));
  return restored!;
}

const initial = () => reopen(planWorkbookImport(flat(day), readWorkbook(summary(), parents), { parents }));
const payroll = (workspace: RestoredWorkspace, date: string) => snapshotBcsPayments(
  date, workspace.data, "confirmed", new Date("2026-12-19T12:00:00Z"),
).people.map((p) => [p.fullName, p.location]);

describe("Зведений БЧС у редакторі", () => {
  it("preserves local housing by name on legacy company imports but accepts explicit removals", () => {
    const current = flat(day, [names[0], "ШТАБ"], [names[1], "ВІДП"]);
    current.data.housingLocations = ["Дім", "Порожня"];
    current.data.peopleBySlot["row-7:0"].housingLocation = "Дім";
    const incoming = flat(next, [names[1], "ПУ"], [names[0], "ВІДП"]);
    const legacy = readWorkbook({ ...incoming.draft }, [], current.data);
    const restored = restoreWorkspaceDraft(JSON.parse(JSON.stringify(legacy.draft)))!;
    expect(restored.data.housingLocations).toEqual(["Дім", "Порожня"]);
    expect(restored.data.peopleBySlot["row-7:1"]).toMatchObject({ housingLocation: "Дім", location: "ВІДП" });
    expect(restored.data.peopleBySlot["row-7:0"].housingLocation).toBeUndefined();
    const explicit = readWorkbook({ ...incoming.draft, housingLocations: ["Порожня"] }, [], current.data);
    expect(explicit.data.peopleBySlot["row-7:1"].housingLocation).toBeUndefined();
    expect(explicit.data.housingLocations).toEqual(["Порожня"]);
  });

  it("merges location names across units without applying history-only or legacy files as housing changes", () => {
    const first = summary();
    first.peopleBySlot["row-7:0"].housingLocation = "Група А";
    first.peopleBySlot["row-11:0"].housingLocation = "Група Б";
    const saved = reopen(planWorkbookImport(flat(day),
      readWorkbook({ ...first, housingLocations: ["Група А", "Група Б", "Порожня"] }, parents), { parents }));
    const people = flat(next, [names[0], "ПУ"], [names[1], "ШТАБ"]);
    const oldFormat = reopen(planWorkbookImport(saved, people, company));
    expect(oldFormat.data.peopleBySlot["row-7:0"].housingLocation).toBe("Група А");
    const file = readWorkbook({
      ...people.draft, housingLocations: ["група   Б", "Додаткова"],
      peopleBySlot: { ...people.data.peopleBySlot, "row-7:1": { ...people.data.peopleBySlot["row-7:1"], housingLocation: "група Б" } },
    });
    const history = reopen(planWorkbookImport(saved, file, { ...company, historyOnly: true }));
    expect(history.data.housingLocations).toEqual(saved.data.housingLocations);
    expect(history.data.peopleBySlot["row-7:0"].housingLocation).toBe("Група А");
    const later = { ...saved, draft: { ...saved.draft, reportDate: "2026-12-16" } };
    const older = reopen(planWorkbookImport(later, file, company));
    expect(older.data.housingLocations).toEqual(saved.data.housingLocations);
    expect(older.data.peopleBySlot["row-7:0"].housingLocation).toBe("Група А");
    expect(older.data.peopleBySlot["row-7:1"].housingLocation).toBeUndefined();
    const update = planWorkbookImport(saved, file, company);
    const merged = reopen(update);
    expect(merged.data.housingLocations).toEqual(["Група А", "Група Б", "Порожня", "Додаткова"]);
    expect(merged.data.peopleBySlot["row-7:0"].housingLocation).toBeUndefined();
    expect(merged.data.peopleBySlot["row-7:1"].housingLocation).toBe("Група Б");
    expect(merged.data.peopleBySlot["row-11:0"].housingLocation).toBe("Група Б");
    expect(update.rows.filter((row) => row.kind === "updated")).toHaveLength(2);
    expect(saved.data.peopleBySlot["row-7:0"].housingLocation).toBe("Група А");
    expect(reopen(planWorkbookImport(merged, file, company)).data).toEqual(merged.data);
  });

  it("brings strip and readiness into the battalion for new and matched crews without reverting it on older, blank or history-only imports", () => {
    function crewFile(reportDate: string, readiness?: "БГ" | "Не БГ", crewStrip?: string) {
      const { people } = group("crew-1", [[names[0], "ПУ"]]);
      const crew = { ...createBlock("crew"), id: "crew-1", slots: 1, name: "Макет А", readiness, crewStrip };
      return readWorkbook({ version: 1, reportDate, structureType: "company", unitName: "Макет", authorizedStrength: 10,
        blocks: [crew], peopleBySlot: people });
    }
    const ready = (value: RestoredWorkspace) => value.data.blocks.find((b) => b.kind === "crew")?.readiness;
    const strip = (value: RestoredWorkspace) => value.data.blocks.find((b) => b.kind === "crew")?.crewStrip;
    const first = reopen(planWorkbookImport(initial(), crewFile(day, "БГ", "115 обр ТрО"), company));
    expect(strip(first)).toBe("115 обр ТрО");
    expect(ready(first)).toBe("БГ");
    const update = planWorkbookImport(first, crewFile(next, "Не БГ", "22 ОМБр"), { ...company, enableUnits: true });
    expect(update.warnings.join(" ")).toContain("Зміна готовності");
    const second = reopen(update);
    expect(ready(second)).toBe("Не БГ");
    expect(strip(second)).toBe("22 ОМБр");
    expect(strip(reopen(planWorkbookImport(second, crewFile(next), company)))).toBe("22 ОМБр");
    expect(strip(reopen(planWorkbookImport(second, crewFile(day, "БГ", "4 прикз"), { ...company, historyOnly: true })))).toBe("22 ОМБр");
    expect(ready(first)).toBe("БГ");
    expect(ready(reopen(planWorkbookImport(second, crewFile(next), company)))).toBe("Не БГ");
    expect(ready(reopen(planWorkbookImport(second, crewFile(next, "БГ"), { ...company, historyOnly: true })))).toBe("Не БГ");
    expect(() => planWorkbookImport(first, crewFile(prior, "Не БГ"), company)).toThrow(/новіші статуси/);
    const later = { ...first, draft: { ...first.draft, reportDate: next } };
    expect(strip(reopen(planWorkbookImport(later, crewFile(day, "Не БГ", "4 прикз"), company)))).toBe("115 обр ТрО");
    expect(ready(reopen(planWorkbookImport(later, crewFile(day, "Не БГ"), company)))).toBe("БГ");
  });

  it("requires a valid mapping for all groups and rejects duplicates and damaged dates before import", () => {
    const file = summary();
    expect(summaryGroups(file)).toEqual(file.summaryUnits);
    expect(suggestParent(" 1  рота ")).toBe("company1");
    expect(suggestParent("2 РУБАК")).toBe("company2");
    expect(suggestParent("Група Б")).toBeUndefined();
    expect(() => readWorkbook(file, ["company1"])).toThrow(/основний підрозділ/);
    expect(() => readWorkbook({ ...file, reportDate: "2026-02-30" }, parents)).toThrow();
    const malformed = summary();
    malformed.summaryUnits[1].blockIds = ["row-7"];
    expect(() => readWorkbook(malformed, parents)).toThrow(/двом підрозділам/);
    file.peopleBySlot["row-11:0"].fullName = "ТЕСТ–Б  Мар'яна";
    expect(() => readWorkbook(file, parents)).toThrow(/Повтор ПІБ/);
    expect(() => planWorkbookImport(initial(), flat(next, ["", "ПУ"]), company)).toThrow(/ПІБ/);
    expect(() => planWorkbookImport(initial(), flat(next, [names[0], "ПУ"]), { parents: [] })).toThrow(/основний/);
  });

  it("initializes the battalion, carries local card metadata, and reopens both layouts without duplicates", () => {
    const local = flat(day, [names[0], "ПУ"]);
    const privateFields = {
      staffSince: prior, territory: "Місто А", positionIndex: "004", phone: "100", note: "Моя примітка", duties: "Облік",
    };
    Object.assign(local.data.peopleBySlot["row-7:0"], privateFields);
    const result = planWorkbookImport(local, readWorkbook(summary(), parents), { parents });
    expect(result).toMatchObject({ confirmed: 4, people: 4, updated: false, removed: 0, warnings: ["Перевірте назву."] });
    const saved = reopen(result);
    expect(saved.draft).toMatchObject({ authorizedStrength: 81, battalionTotal: true, structureType: "battalion", reportDate: day });
    expect(saved.data.peopleBySlot["row-7:0"]).toMatchObject(privateFields);
    expect(saved.data.blocks.find((b) => b.id === "row-11")).toMatchObject({ battalionUnit: "company2", battalionStrength: 11 });
    expect(payroll(saved, day)).toHaveLength(4);
    expect(payroll(saved, prior)).toEqual([]);
    for (const file of [summary(), summary("row-8", "row-13")]) {
      const repeat = planWorkbookImport(saved, readWorkbook(file, parents), { parents });
      expect(repeat.rows.map((r) => r.kind)).toEqual(Array(4).fill("unchanged"));
      expect(reopen(repeat).data).toEqual(saved.data);
    }
  });

  it("keeps separate management blocks under one parent even when the summary reverses its groups", () => {
    const mapping = ["staff", "staff"];
    const file = readWorkbook(summary(), mapping);
    const preview = planWorkbookImport(flat(day), file, { parents: mapping });
    const saved = reopen(preview);
    const children = saved.data.blocks.filter((block) => block.battalionUnit === "staff");
    expect(children.map((block) => block.kind)).toEqual(["independent", "independent"]);
    expect(children.map((block) => block.name)).toEqual(["1 рота · Управління роти", "Група Б · Управління роти"]);
    expect(children.every((block) => block.battalionStrength === 0)).toBe(true);
    expect(saved.draft.authorizedStrength).toBe(81);
    expect(rosterIndex(saved.data).byName.size).toBe(4);
    expect(planWorkbookImport(saved, file, { parents: mapping }).restored.data).toEqual(saved.data);
    const reversed = summary("row-91", "row-84");
    reversed.summaryUnits.reverse();
    reversed.blocks.reverse();
    const repeat = planWorkbookImport(saved, readWorkbook(reversed, mapping), { parents: mapping });
    expect(repeat.rows.map((r) => r.kind)).toEqual(Array(4).fill("unchanged"));
    expect(reopen(repeat).data).toEqual(saved.data);
    const oneGroup = readWorkbook({
      ...reversed, summaryUnits: reversed.summaryUnits.slice(0, 1), blocks: reversed.blocks.slice(0, 1),
      peopleBySlot: { "row-84:0": reversed.peopleBySlot["row-84:0"] },
    }, ["staff"]);
    const partial = planWorkbookImport(saved, oneGroup, { parents: ["staff"] });
    expect(partial.rows.find((r) => r.name === names[3])?.kind).toBe("unchanged");
    expect(reopen(partial).data).toEqual(saved.data);
  });

  it("updates the matching named child when a source grouped under another parent later arrives separately", () => {
    const mapping = ["staff", "staff"];
    const saved = reopen(planWorkbookImport(flat(day), readWorkbook(summary(), mapping), { parents: mapping }));
    const unit = flat(next, [names[3], "ПУ"], ["НОВИЙ Ігор", "ШТАБ"]);
    unit.draft.unitName = "Група Б";
    const options = { parents: [], target: "staff" };
    const result = planWorkbookImport(saved, unit, options);
    expect(result.rows.filter((r) => r.kind === "moved")).toEqual([]);
    expect(result.rows.find((r) => r.name === names[3])?.kind).toBe("updated");
    const updated = reopen(result);
    expect(updated.data.blocks.map((b) => b.id)).toEqual(saved.data.blocks.map((b) => b.id));
    expect(updated.data.peopleBySlot["row-7:0"]).toEqual(saved.data.peopleBySlot["row-7:0"]);
    expect(updated.data.peopleBySlot["row-11:0"]).toMatchObject({ fullName: names[3], location: "ПУ" });
    expect(updated.data.peopleBySlot["row-11:1"].fullName).toBe("НОВИЙ Ігор");
    expect(planWorkbookImport(updated, unit, options).restored.data).toEqual(updated.data);
  });

  it("records only supplied statuses on a partial day, compacts repeated days and preserves other units", () => {
    const old = initial();
    const file = flat(next, [names[0], "ПУ"], [names[1], ""], ["НОВИЙ Олексій", "ШТАБ"]);
    const result = planWorkbookImport(old, file, company);
    expect(result).toMatchObject({ confirmed: 2, skipped: [names[1]], updated: true, removed: 0 });
    expect(result.rows.filter((r) => r.kind === "missing").map((r) => r.name)).toEqual([names[2]]);
    const saved = reopen(result);
    expect(saved.draft).toMatchObject({ reportDate: next, authorizedStrength: 81 });
    expect(saved.data.peopleBySlot["row-7:0"].serviceHistory).toMatchObject([{ date: day, through: next, location: "ПУ" }]);
    expect(saved.data.peopleBySlot["row-7:1"].location).toBe("ШТАБ");
    expect(saved.data.peopleBySlot["row-11:0"]).toEqual(old.data.peopleBySlot["row-11:0"]);
    expect(payroll(saved, day)).toEqual(payroll(old, day));
    expect(payroll(saved, next)).toEqual([[names[0], "ПУ"], ["НОВИЙ Олексій", "ШТАБ"]]);
    expect(reopen(planWorkbookImport(saved, file, company)).data).toEqual(saved.data);
  });

  it("does not override manual or editor statuses and ignores unknown Excel locations as payment evidence", () => {
    const local = initial();
    const card = local.data.peopleBySlot["row-7:0"];
    card.serviceHistory!.push({ id: "manual", date: next, location: "ШТАБ", source: "manual", note: "Уточнено" });
    local.data.peopleBySlot["row-7:1"].serviceHistory!.push({ id: "edit", date: next, location: "ПУ", source: "bcs" });
    const result = planWorkbookImport(local, flat(next, [names[0], "ЗАБ"], [names[1], "ЗАБ"], [names[2], "?"]), company);
    expect(result.confirmed).toBe(0);
    expect(result.kept).toEqual(names.slice(0, 2));
    expect(result.skipped).toEqual([names[2]]);
    const saved = reopen(result);
    expect(saved.data.peopleBySlot["row-7:0"].serviceHistory).toEqual(card.serviceHistory);
    expect(saved.data.peopleBySlot["row-7:0"].location).toBe("ШТАБ");
    expect(saved.data.peopleBySlot["row-7:2"].location).toBe("ВІДП");
    expect(payroll(saved, next)).toEqual([[names[0], "ШТАБ"], [names[1], "ПУ"]]);
  });

  it("preserves a manual event during an Excel correction and excludes pre-enrolment dates from payment evidence", () => {
    const local = initial();
    const card = local.data.peopleBySlot["row-7:0"];
    const event = { id: "m", date: day, source: "manual" as const, territory: "Місто Б", note: "Прибув" };
    card.staffSince = next;
    card.serviceHistory!.push(event);
    const first = reopen(planWorkbookImport(local, flat(next, [names[0], "ПУ"]), company));
    expect(payroll(first, day).map(([name]) => name)).toEqual(names.slice(1));
    expect(payroll(first, next)).toEqual([[names[0], "ПУ"]]);
    const correction = flat(next, [names[0], "ШТАБ"]);
    const saved = reopen(planWorkbookImport(first, correction, company));
    const updated = saved.data.peopleBySlot["row-7:0"];
    expect(updated.serviceHistory).toContainEqual(event);
    expect(serviceDayStatus(updated, day)?.location).toBe("ПУ");
    expect(serviceDayStatus(updated, next)?.location).toBe("ШТАБ");
    expect(payroll(saved, next)).toEqual([[names[0], "ШТАБ"]]);
    expect(reopen(planWorkbookImport(saved, correction, company)).data).toEqual(saved.data);
  });

  it("backfills only known names without overwriting a newer card, even after a historical correction", () => {
    const local = initial();
    const file = flat(prior, [names[1], "ПУ"], ["ІНШИЙ Іван", "ЗАБ"]);
    const options = { ...company, historyOnly: true };
    expect(() => planWorkbookImport(local, file, company)).toThrow(/історі/i);
    const history = planWorkbookImport(local, file, options);
    expect(history).toMatchObject({ confirmed: 1, skipped: ["ІНШИЙ Іван"] });
    const saved = reopen(history);
    expect(saved.draft.reportDate).toBe(day);
    expect(saved.data.blocks).toEqual(local.data.blocks);
    expect(rosterIndex(saved.data).byName.size).toBe(4);
    expect(saved.data.peopleBySlot["row-7:1"].location).toBe("ШТАБ");
    expect(payroll(saved, prior)).toEqual([[names[1], "ПУ"]]);
    const corrected = reopen(planWorkbookImport(saved, flat(prior, [names[1], "ВІДП"]), options));
    expect(payroll(corrected, prior)).toEqual([[names[1], "ВІДП"]]);
    expect(payroll(corrected, day)).toEqual(payroll(local, day));
    expect(() => planWorkbookImport(local, flat(prior, ["ІНШИЙ Іван", "ПУ"]), options)).toThrow(/не знайдено/);
  });

  it("leaves untouched legacy cards intact without carrying their undated statuses into a partial import", () => {
    const legacy = readWorkbook(summary(), parents);
    const first = reopen(planWorkbookImport(legacy, flat(next, [names[0], "ШТАБ"]), company));
    expect(first.data.peopleBySlot["row-7:1"]).toEqual(legacy.data.peopleBySlot["row-7:1"]);
    expect(first.data.peopleBySlot["row-11:0"]).toEqual(legacy.data.peopleBySlot["row-11:0"]);
    expect(payroll(first, next)).toEqual([[names[0], "ШТАБ"]]);
    const older = reopen(planWorkbookImport(first, flat(prior, [names[1], "ПУ"]), { ...company, historyOnly: true }));
    expect(payroll(older, prior)).toEqual([[names[1], "ПУ"]]);
    expect(payroll(older, next)).toEqual(payroll(first, next));
    expect(older.data.peopleBySlot["row-11:0"]).toEqual(legacy.data.peopleBySlot["row-11:0"]);
  });

  it("confirms individual transfers only, carrying history and contacts once across a changed slot", () => {
    const local = initial();
    Object.assign(local.data.peopleBySlot["row-7:1"], { phone: "100", staffSince: prior, territory: "Місто А" });
    const target = { ...company, target: "company2" };
    const file = flat(next, ["ТЕСТ–Б Мар'яна", "ЗАБ"], [names[3], "ЗАБ"]);
    const preview = planWorkbookImport(local, file, target);
    const conflict = preview.rows.find((r) => r.kind === "conflict")!;
    expect(preview.confirmed).toBe(1);
    expect(payroll(preview.restored, next)).toEqual([[names[3], "ЗАБ"]]);
    const saved = reopen(planWorkbookImport(local, file, { ...target, approved: new Set([conflict.key]) }));
    const index = rosterIndex(saved.data);
    expect(index.byName.size).toBe(4);
    expect(index.duplicates.size).toBe(0);
    const card = saved.data.peopleBySlot[index.byName.get(rosterNameKey(names[1]))!];
    expect(card).toMatchObject({ blockId: "row-11", phone: "100", staffSince: prior, territory: "Місто А" });
    expect(serviceDayStatus(card, day)?.location).toBe("ШТАБ");
    expect(serviceDayStatus(card, next)?.location).toBe("ЗАБ");
    expect(saved.data.peopleBySlot["row-7:1"]).toBeUndefined();
    expect(local.data.peopleBySlot["row-7:1"].location).toBe("ШТАБ");
  });

  it("enables only requested disabled parents and preserves the editor's existing battalion headcount", () => {
    const local = initial();
    const file = flat(next, ["НОВИЙ Іван", "ПУ"]);
    const options = { parents: [], target: "guard" };
    const preview = planWorkbookImport(local, file, options);
    expect(preview.disabled).toEqual(["guard"]);
    const saved = reopen(planWorkbookImport(local, file, { ...options, enableUnits: true }));
    expect(saved.data.blocks.filter((b) => b.battalionUnit === "guard").every((b) => !b.battalionDisabled)).toBe(true);
    expect(saved.data.blocks.find((b) => b.battalionUnit === "control")?.battalionDisabled).toBe(true);
    const other = readWorkbook({ ...summary(), authorizedStrength: 84, reportDate: next }, parents);
    const result = planWorkbookImport(saved, other, { parents });
    expect(result.restored.draft.authorizedStrength).toBe(81);
    expect(result.warnings.join(" ")).toMatch(/84.+81/);
    expect(rosterIndex(result.restored.data).byName.size).toBe(5);
  });
});

it("imports an approved count exclusion once and retains it on legacy updates without disturbing local housing", () => {
  const before = initial();
  const key = rosterIndex(before.data).byName.get(rosterNameKey(names[0]))!;
  before.data.housingLocations = ["Клен"];
  before.data.peopleBySlot[key].housingLocation = "Клен";
  const source = flat(day, [names[0], "ПУ"]);
  source.data.peopleBySlot["row-7:0"].excludeFromCounts = true;
  source.hasHousingSheet = true;
  const changed = planWorkbookImport(before, source, company);
  const flagged = reopen(changed);
  expect(newCountExclusions(before.data, flagged.data)).toEqual([names[0]]);
  expect(newCountExclusions(flagged.data, flagged.data)).toEqual([]);
  expect(changed.rows.find((r) => r.name === names[0])?.kind).toBe("updated");
  expect(flagged.data.peopleBySlot[key]).toMatchObject({ excludeFromCounts: true, housingLocation: "Клен" });
  const legacy = flat(next, [names[0], "ПУ"]);
  const nextDay = reopen(planWorkbookImport(flagged, legacy, company));
  expect(nextDay.data.peopleBySlot[key].excludeFromCounts).toBe(true);
  expect(before.data.peopleBySlot[key].excludeFromCounts).toBeUndefined();
  const onlyHistory = reopen(planWorkbookImport(before, source, { ...company, historyOnly: true }));
  expect(onlyHistory.data.peopleBySlot[key].excludeFromCounts).toBeUndefined();
});

it("matches local count approvals by name during replacement, keeping assigned housing off the exported count sheet", () => {
  const source = flat(day, [names[0], "ПУ"], [names[1], "ПУ"]);
  source.data.housingLocations = ["Клен"];
  Object.assign(source.data.peopleBySlot["row-7:0"], { excludeFromCounts: true, housingLocation: "Клен" });
  const incoming = flat(next, [names[1], "ПУ"], [names[0], "ПУ"]);
  const restored = readWorkbook({ ...incoming.draft, housingLocations: [] }, [], source.data);
  expect(restored.data.peopleBySlot["row-7:0"].excludeFromCounts).toBeUndefined();
  expect(restored.data.peopleBySlot["row-7:1"]).toMatchObject({ excludeFromCounts: true, housingLocation: "Клен" });
  expect(restored.draft.housingLocations).toEqual(["Клен"]);
});
