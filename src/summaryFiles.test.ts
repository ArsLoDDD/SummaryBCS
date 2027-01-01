import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { describe, expect, it, vi } from "vitest";
import type { ImportPreview } from "./model";
import {
  appendComparisonFileBatch,
  comparisonDropSide,
  importSummaryFileBatch,
  mergeSummaryFilePaths,
  nativeFileDropAction,
  reorderSummaryUnit,
  resetSummaryOrder,
  summarySelection,
  summaryStrengthState,
} from "./summaryFiles";

function preview(paths: string[]): ImportPreview {
  return {
    date: "08.10.2026", totalRows: paths.length * 5, totalPersonnel: paths.length * 4,
    units: paths.map((path) => ({
      path, id: path, fileName: path, unitName: path, date: "08.10.2026",
      rowCount: 5, personnelCount: 4, authorizedStrength: 6,
    })),
  };
}

function battalionPreview(ids: string[]): ImportPreview {
  const source = preview(ids);
  source.units = source.units.map((unit, index) => {
    const split = !unit.id.startsWith("company");
    const fileName = split ? "battalion.xlsx" : unit.id + ".xlsx";
    return { ...unit, fileName, path: "C:/Reports/" + fileName, authorizedStrength: index + 1,
      ...(split ? { battalionUnit: unit.id } : {}) };
  });
  return source;
}

describe("staffing for an import batch", () => {
  it("uses the authoritative total through appends, manual order and reset without summing companies", async () => {
    const first = { ...battalionPreview(["management", "staff"]), battalionStrength: 101 };
    const mixed = { ...battalionPreview(["management", "staff", "company1", "company2"]), battalionStrength: 108 };
    const reordered = reorderSummaryUnit(first, 0, 1);
    const loaded = await importSummaryFileBatch(reordered, mixed.units.slice(2).map((item) => item.path), async () => mixed);
    expect(summaryStrengthState(first, undefined, null).authorizedStrength).toBe(101);
    for (const batch of [loaded, resetSummaryOrder(loaded!)]) {
      expect(summaryStrengthState(batch, 299, "bad input")).toEqual({
        value: "108", locked: true, authorizedStrength: 108, invalid: false,
        hint: "З батальйонного БЧС · штат окремих рот не додається",
      });
    }
  });

  it("distinguishes explicit totals from missing totals and keeps prior manual settings available", () => {
    const ordinary = preview(["one", "two"]);
    const legacy = battalionPreview(["management", "staff", "company1"]);
    expect(summaryStrengthState({ ...legacy, battalionStrength: 0 }, 21, null))
      .toMatchObject({ value: "0", authorizedStrength: 0, locked: true });
    expect(summaryStrengthState(ordinary, 21, null)).toMatchObject({ value: "21", locked: false, authorizedStrength: 21 });
    expect(summaryStrengthState(ordinary, undefined, null)).toMatchObject({ value: "12", authorizedStrength: undefined });
    expect(summaryStrengthState(legacy, undefined, null)).toMatchObject({ value: "6", locked: false, authorizedStrength: undefined });
    expect(summaryStrengthState(ordinary, 21, "invalid").invalid).toBe(true);
    expect(summaryStrengthState(null, 21, null)).toMatchObject({ value: "21", authorizedStrength: 21, locked: false });
  });
});

describe("battalion workbooks and standalone units", () => {
  it("opens a battalion alone and uses just one path even after reordering its units", async () => {
    const single = battalionPreview(["management", "staff", "medical"]);
    const path = single.units[0].path;
    const load = vi.fn(async () => single);
    const first = await importSummaryFileBatch(null, [path], load);
    expect(first).toBe(single);
    const changed = reorderSummaryUnit(first!, 2, 1);
    expect(summarySelection(changed)).toEqual({ paths: [path], unitOrder: ["management", "medical", "staff"] });
    expect(summarySelection(resetSummaryOrder(changed)).unitOrder).toEqual(["management", "staff", "medical"]);
    expect(reorderSummaryUnit(changed, 1, 2).defaultUnits).toBeUndefined();
    expect(load).toHaveBeenCalledExactlyOnceWith([path]);
  });

  it("refreshes exclusions and IDs on a repeat drop while retaining manual unit order", async () => {
    const single = battalionPreview(["management", "staff", "medical"]);
    const current = reorderSummaryUnit(single, 2, 1);
    const revised = structuredClone(single);
    for (const unit of revised.units) unit.id = "v2:" + unit.id;
    revised.units[2].excludedCount = 1;
    revised.units[2].personnelCount--;
    revised.totalPersonnel--;
    const load = vi.fn(async () => revised);
    const path = single.units[0].path;
    const next = await importSummaryFileBatch(current, ["c:\\reports\\BATTALION.xlsx", path], load);
    expect(load).toHaveBeenCalledExactlyOnceWith([path]);
    expect(summarySelection(next!)).toEqual({ paths: [path], unitOrder: ["v2:management", "v2:medical", "v2:staff"] });
    expect(next?.units[1]).toMatchObject({ personnelCount: 3, excludedCount: 1 });
    expect(next?.totalPersonnel).toBe(11);
    expect(resetSummaryOrder(next!).units).toEqual(revised.units);
  });

  it("revalidates one path per file and applies backend order when appending to a split roster", async () => {
    const first = battalionPreview(["management", "staff", "medical"]);
    const mixed = battalionPreview(["management", "staff", "company1", "company2", "medical"]);
    const load = vi.fn(async () => mixed);
    const paths = ["C:/Reports/battalion.xlsx", "C:/Reports/company1.xlsx", "C:/Reports/company2.xlsx"];
    const result = await importSummaryFileBatch(first, paths.slice(1), load);
    // Before path deduplication, this was incorrectly skipped as 3 paths = 3 current units.
    expect(load).toHaveBeenCalledExactlyOnceWith(paths);
    expect(result).toBe(mixed);
    expect(summarySelection(result!)).toEqual({ paths, unitOrder: ["management", "staff", "company1", "company2", "medical"] });
    expect(result?.units.reduce((sum, unit) => sum + unit.authorizedStrength, 0)).toBe(15);
  });

  it("keeps reordered units, accepts fresh counts and gives new units their default slots", async () => {
    const current = reorderSummaryUnit(battalionPreview(["management", "staff", "medical"]), 0, 1);
    const mixed = battalionPreview(["management", "staff", "company1", "company2", "medical"]);
    mixed.units[1].personnelCount = 7;
    for (const unit of mixed.units) if (unit.battalionUnit) unit.id = "v2:" + unit.id;
    const result = await importSummaryFileBatch(current, mixed.units.slice(2, 4).map((unit) => unit.path), async () => mixed);
    expect(summarySelection(result!).unitOrder).toEqual(["v2:staff", "v2:management", "company1", "company2", "v2:medical"]);
    expect(result?.units[0].personnelCount).toBe(7);
    expect(result?.units[4].authorizedStrength).toBe(5);
    expect(resetSummaryOrder(result!).units).toEqual(mixed.units);
    expect(summarySelection(current).unitOrder).toEqual(["staff", "management", "medical"]);
  });

  it("does not bring a removed unit back after revalidation and keeps the previous selection on failure", async () => {
    const first = reorderSummaryUnit(battalionPreview(["management", "staff", "medical"]), 2, 0);
    const changedSource = battalionPreview(["management", "company1", "medical"]);
    const result = await importSummaryFileBatch(first, ["C:/Reports/company1.xlsx"], async () => changedSource);
    expect(summarySelection(result!).unitOrder).toEqual(["medical", "company1", "management"]);
    const before = structuredClone(result);
    await expect(importSummaryFileBatch(result, ["C:/Reports/company2.xlsx"], async () => {
      throw new Error("Повтор підрозділу");
    })).rejects.toThrow("Повтор підрозділу");
    expect(result).toEqual(before);
  });
});

describe("summary file batches", () => {
  it("imports the entire first selection with one backend request", async () => {
    const paths = ["/1 РУБАК.xlsx", "/2 РУБАК.xlsx", "/3 РУБАК.xlsx"];
    const load = vi.fn(async (batch: string[]) => preview(batch));
    const result = await importSummaryFileBatch(null, paths, load);
    expect(load).toHaveBeenCalledExactlyOnceWith(paths);
    expect(result?.units.map((unit) => unit.path)).toEqual(paths);
    expect(result?.totalPersonnel).toBe(12);
  });

  it("appends a whole batch without losing the user's reordered existing units", async () => {
    const current = preview(["/2.xlsx", "/1.xlsx"]);
    const load = vi.fn(async (batch: string[]) => preview(batch));
    const result = await importSummaryFileBatch(current, ["/3.xlsx", "/4.xlsx", "/3.xlsx", "/1.xlsx"], load);
    expect(load).toHaveBeenCalledExactlyOnceWith(["/2.xlsx", "/1.xlsx", "/3.xlsx", "/4.xlsx"]);
    expect(result?.totalPersonnel).toBe(16);
    expect(current.units.map((unit) => unit.path)).toEqual(["/2.xlsx", "/1.xlsx"]);
  });

  it("allows adding one file to an existing group rather than validating the new batch in isolation", async () => {
    const load = vi.fn(async (batch: string[]) => {
      if (batch.length < 2) throw new Error("At least two files required");
      return preview(batch);
    });
    const result = await importSummaryFileBatch(preview(["/1.xlsx", "/2.xlsx"]), ["/3.xlsx"], load);
    expect(result?.units).toHaveLength(3);
    expect(load).toHaveBeenCalledExactlyOnceWith(["/1.xlsx", "/2.xlsx", "/3.xlsx"]);
  });

  it("deduplicates Windows drive and network paths while retaining their first spelling and order", () => {
    expect(mergeSummaryFilePaths(
      ["C:\\Reports\\1.xlsx", "\\\\Server\\Share\\2.xlsx"],
      ["c:/reports/1.XLSX", "//server/share/2.xlsx", "C:\\Reports\\3.xlsx", "", "  "],
    )).toEqual(["C:\\Reports\\1.xlsx", "\\\\Server\\Share\\2.xlsx", "C:\\Reports\\3.xlsx"]);
  });

  it("does not collapse distinct case-sensitive Unix files", () => {
    expect(mergeSummaryFilePaths(["/Reports/A.xlsx"], ["/Reports/a.xlsx", "/Reports/A.xlsx"]))
      .toEqual(["/Reports/A.xlsx", "/Reports/a.xlsx"]);
  });

  it("refreshes the entire batch once for an existing path and ignores empty drops", async () => {
    const current = preview(["C:\\1.xlsx", "C:\\2.xlsx"]);
    const load = vi.fn(async (paths: string[]) => preview(paths));
    await importSummaryFileBatch(current, ["c:/1.xlsx"], load);
    expect(load).toHaveBeenCalledExactlyOnceWith(["C:\\1.xlsx", "C:\\2.xlsx"]);
    load.mockClear();
    expect(await importSummaryFileBatch(current, [], load)).toBe(current);
    expect(await importSummaryFileBatch(null, ["", " "], load)).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it("validates old and new files together and leaves the previous selection intact on failure", async () => {
    const current = preview(["/1.xlsx", "/2.xlsx"]);
    const snapshot = structuredClone(current);
    const load = vi.fn(async (): Promise<ImportPreview> => {
      throw new Error("Не можна об’єднати БЧС за різні дати");
    });
    await expect(importSummaryFileBatch(current, ["/wrong-date.xlsx"], load)).rejects.toThrow("різні дати");
    expect(load).toHaveBeenCalledExactlyOnceWith(["/1.xlsx", "/2.xlsx", "/wrong-date.xlsx"]);
    expect(current).toEqual(snapshot);
  });
});

describe("native file drops", () => {
  const position = new PhysicalPosition(100, 100);

  it("handles native enter, hover and cancellation without importing early", () => {
    expect(nativeFileDropAction({ type: "enter", paths: ["/1.xlsx", "/2.xlsx"], position }, false))
      .toEqual({ dragging: true });
    expect(nativeFileDropAction({ type: "over", position }, false)).toEqual({ dragging: true });
    expect(nativeFileDropAction({ type: "leave" }, false)).toEqual({ dragging: false });
  });

  it("forwards every native dropped path as one batch", () => {
    const paths = ["/1.xlsx", "/2.xlsx", "/3.xlsx"];
    expect(nativeFileDropAction({ type: "drop", paths, position }, false))
      .toEqual({ dragging: false, paths });
  });

  it("ignores native file events while importing or internally reordering rows", () => {
    const event = { type: "drop" as const, paths: ["/1.xlsx", "/2.xlsx"], position };
    expect(nativeFileDropAction(event, true)).toEqual({ dragging: false });
    expect(nativeFileDropAction(event, false, true)).toEqual({ dragging: false });
  });
});

describe("comparison batch routing", () => {
  it.each(["before", "after"] as const)("appends and deduplicates only the selected %s date", (side) => {
    const initial = { before: ["/before-1.xlsx"], after: ["/after-1.xlsx"] };
    const next = appendComparisonFileBatch(initial, side, ["/2.xlsx", "/3.xlsx", "/2.xlsx"]);
    expect(next[side]).toEqual([...initial[side], "/2.xlsx", "/3.xlsx"]);
    const other = side === "before" ? "after" : "before";
    expect(next[other]).toBe(initial[other]);
    expect(initial[side]).toHaveLength(1);
  });

  it("keeps deduplication independent between the two date groups", () => {
    const files = appendComparisonFileBatch({ before: ["/same.xlsx"], after: [] }, "after", ["/same.xlsx"]);
    expect(files).toEqual({ before: ["/same.xlsx"], after: ["/same.xlsx"] });
  });

  it("routes a drop into the card under the native pointer, including Windows display scaling", () => {
    const bounds = {
      before: { left: 10, right: 210, top: 30, bottom: 330 },
      after: { left: 230, right: 430, top: 30, bottom: 330 },
    };
    expect(comparisonDropSide({ x: 200, y: 200 }, bounds, "after", 2)).toBe("before");
    expect(comparisonDropSide({ x: 600, y: 200 }, bounds, "before", 2)).toBe("after");
    expect(comparisonDropSide({ x: 1000, y: 1000 }, bounds, "before", 2)).toBe("before");
    expect(comparisonDropSide({ x: 1000, y: 1000 }, bounds, "after", 2)).toBe("after");
  });
});
