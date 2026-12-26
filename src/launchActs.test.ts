import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { actStatus, LaunchActCard, LaunchSources } from "./LaunchActPanel";
import LaunchActsWorkspace, { filterLaunchActs } from "./LaunchActsWorkspace";
import { actFileName, addPrevious, buildActs, decodeActs, emptyActs, encodeActs, putAssets, recordExport, removeReport, retire,
  type Asset, type LaunchState } from "./launchActs";
import type { LaunchEntry, LaunchReport } from "./launchReport";

const frame = (serial: string, name = "Макет 1"): Asset => ({ serial, name, code: "001", price: "1,50" });
const cartridge = { serial: "", name: "БК-ТЕСТ-001", price: "0,15", code: "0002" };
const first = frame("SN-01"), second = frame("SN-02");
const line: LaunchEntry = { unit: "Підрозділ А", serial: first.serial, name: first.name, time: "19:45", date: "2026-12-20",
  ammunition: cartridge.name, excluded: false, line: 10 };
function report(entries: LaunchEntry[], fingerprint = "1"): LaunchReport {
  return { entries, date: "2026-12-21", number: "Т-24/ДСК", fileName: "test.docx", reviewed: false, fingerprint, warnings: [] };
}
function setup(...entries: LaunchEntry[]) {
  return { ...putAssets(emptyActs(), [first, second, cartridge]), reports: [report(entries)] };
}
const roundTrip = (state: LaunchState) => decodeActs(encodeActs(state));
describe("Launch act workspace", () => {
  it("starts empty, without invented inventory or history", () => {
    for (const active of [false, true]) {
      const html = renderToStaticMarkup(createElement(LaunchActsWorkspace, { active, currentPbd: { current: null } }));
      if (active) {
        expect(html).toContain("Вибрати документи");
        expect(html).toContain("З поточного ПБД");
        expect(html.replace(/<[^>]+>/gu, "")).toContain("Списані 0");
        expect(html).not.toContain("SN-");
      } else expect(html).toBe("");
    }
  });
  it("distinguishes pending, saved, retired and conflicting acts and keeps excluded records accessible", () => {
    const state = setup(line, { ...line, excluded: true });
    const group = buildActs(state)[0];
    const saved = recordExport(state, group, "file.docx");
    const recorded = buildActs(saved)[0];
    const spent = buildActs(retire(saved, recorded))[0];
    const conflict = buildActs({ ...state, inventory: [] })[0];
    expect([group, recorded, spent, conflict].map(actStatus)).toEqual(["ready", "saved", "spent", "issues"]);
    const noop = () => undefined;
    const card = (item: typeof group) => renderToStaticMarkup(createElement(LaunchActCard, {
      group: item, open: noop, save: noop, skip: noop, toggle: noop,
    }));
    expect(card(conflict)).toContain("Потрібна перевірка");
    expect(card(conflict)).not.toContain("Списати ·");
    expect(card(recorded)).toContain("Списати · 1");
    expect(card(spent)).toContain("Списано");
    const sources = renderToStaticMarkup(createElement(LaunchSources, {
      reports: state.reports, active: "", open: noop, select: noop, restore: noop, review: noop, settings: noop,
    }));
    expect(sources).toContain("Повернути");
    expect(sources).toContain("Пропущено · 1");
  });
  it("only saves visible acts and never broadens the selection after excluding the last record of a day", () => {
    const tomorrow = "2026-12-21";
    const state = setup(line, { ...line, date: tomorrow, serial: second.serial });
    state.reports.push(report([{ ...line, serial: "missing", unit: "Інший" }], "2"));
    const all = buildActs(state);
    expect(filterLaunchActs(all, "", "", "ready").selected).toHaveLength(2);
    expect(filterLaunchActs(all, "1", line.date, "issues").groups).toEqual([]);
    expect(filterLaunchActs(all, "1", line.date, "all").selected).toHaveLength(1);
    state.reports[0].entries[0] = { ...line, excluded: true };
    const filtered = filterLaunchActs(buildActs(state), "1", line.date, "all");
    expect(filtered.dates).toEqual([line.date, tomorrow]);
    expect(filtered.groups).toEqual([]);
    expect(filtered.selected).toEqual([]);
  });
  it("uses the actual day for each unit and preserves the report date and DSK reference", () => {
    const state = setup(line, { ...line, unit: "Підрозділ Б", serial: second.serial },
      { ...line, date: "2026-12-21", serial: "SN-03" }, { ...line, excluded: true, unit: "Інше" });
    const list = buildActs(putAssets(state, [frame("SN-03")]));
    expect(list.map((a) => [a.document.date, a.document.unit])).toEqual([
      ["2026-12-21", line.unit], ["2026-12-20", line.unit], ["2026-12-20", "Підрозділ Б"],
    ]);
    expect(list.every((g) => !g.problems.length)).toBe(true);
    expect(list[1].document).toMatchObject({ reportDate: "2026-12-21", reportNumber: "Т-24/ДСК" });
    expect(actFileName(list[1].document)).toBe("Акт пусків Підрозділ А 20.12.2026 ПБД № Т-24-ДСК.docx");
  });
  it("matches the registered serial and name, preserves leading zeros and totals BK exactly once", () => {
    const state = setup({ ...line, serial: " SN‑01 ", name: "«МАКЕТ 1»" },
      { ...line, serial: "sN-02", ammunition: cartridge.name + " — 2 шт." });
    const [group] = buildActs(roundTrip(state));
    expect(group.problems).toEqual([]);
    expect(group.document.rows).toEqual([{ ...first, quantity: 1 }, { ...second, quantity: 1 }, { ...cartridge, quantity: 3 }]);
  });
  it("protects against preexisting spent numbers, duplicate imports and collisions in the batch", () => {
    const state = addPrevious(setup({ ...line, serial: "SN-20" }), ["sn‑20"], "");
    expect(buildActs(state)[0].retired).toBe(true);
    expect(() => addPrevious(state, ["SN-01"], "")).toThrow();
    expect(() => putAssets(state, [frame("SN-20")])).toThrow(/списано/u);
    expect(() => putAssets(state, [frame("SN-03"), frame("Sn-03")])).toThrow(/Повтор/u);
    expect(() => putAssets(state, [cartridge])).toThrow(/Повтор/u);
    expect(() => putAssets(state, [{ ...first, price: "-1.2" }], 0)).toThrow();
    expect(state.inventory).toHaveLength(3);
  });
  it("blocks repeating a serial in a different report or unit, even if one act is unchecked", () => {
    const state: LaunchState = setup(line);
    const key = buildActs(state)[0].key;
    state.options[key] = { selected: false, number: "111" };
    state.reports.push(report([{ ...line, unit: "Група інша", serial: "sN-01" }], "2"));
    const groups = buildActs(roundTrip(state));
    expect(groups).toHaveLength(2);
    for (const group of groups) {
      expect(group.lines[0].conflicts.join(" ")).toMatch(/повторюється/u);
      expect(() => recordExport(state, group, "file")).toThrow();
    }
    const remaining = removeReport(state, 0);
    expect(remaining.options[key]).toBeUndefined();
    expect(buildActs(remaining)[0].problems).toEqual([]);
  });
  it.each([{ name: "Інша модель" }, { serial: "номер?" }, { serial: "" }, { unit: "" }, { date: "" },
    { ammunition: "Невідома назва" }, { ammunition: "?" }, { ammunition: cartridge.name + " — ? шт." }])("flags a conflicting entry %#", (patch) => {
    const [group] = buildActs(setup({ ...line, ...patch }));
    expect(group.problems.length).toBeGreaterThan(0);
    expect(group.path).toBeUndefined();
  });
  it("requires checking the original section 7 and does not change stock on export", () => {
    const state = setup(line);
    state.reports[0].warnings = ["Потрібна звірка."];
    expect(buildActs(state)[0].problems.length).toBeGreaterThan(0);
    state.reports[0].reviewed = true;
    const group = buildActs(state)[0];
    expect(() => retire(state, group)).toThrow();
    const exported = roundTrip(recordExport(state, group, "file.docx"));
    expect(exported.inventory).toEqual(state.inventory);
    expect(exported.spent).toEqual([]);
    const saved = buildActs(exported)[0];
    expect(saved.path).toBe("file.docx");
    const changed = { ...exported, signer: "Зміна" };
    expect(buildActs(changed)[0].path).toBeUndefined();
    expect(() => retire(changed, saved)).toThrow();
    const done = roundTrip(retire(exported, saved));
    expect(done.spent).toMatchObject([{ ...first, unit: line.unit, date: line.date, path: "file.docx" }]);
    expect(done.inventory).toEqual([second, cartridge]);
    expect(() => retire(done, saved)).toThrow();
    expect(removeReport(done, 0).spent).toEqual(done.spent);
  });
  it("rejects invalid persisted state without reinitializing history", () => {
    expect(decodeActs(null)).toEqual(emptyActs());
    for (const json of ["", "{}", "null", JSON.stringify({ ...setup(line), version: 2 }),
      JSON.stringify({ ...setup(line), inventory: [first, first] })]) expect(() => decodeActs(json)).toThrow();
  });
  it("checks a large registry without losing serials, including after restart", () => {
    const records = Array.from({ length: 4000 }, (_, i) => frame("ТЕСТ-" + i));
    const state = putAssets(emptyActs(), records.concat(cartridge));
    state.reports.push(report(records.map(({ serial }, i) => ({ ...line, serial, unit: "Група " + (i % 20) }))));
    const groups = buildActs(roundTrip(state));
    expect(groups).toHaveLength(20);
    expect(groups.every((group) => !group.problems.length && group.document.rows.at(-1)?.quantity === 200)).toBe(true);
  });
});
