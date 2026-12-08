import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SharedFlightPlanTable } from "./SharedFlightPlanTable";
import FlightPlanSummary from "./FlightPlanSummary";
import SummaryApp from "./SummaryApp";
import { flightPlanMergeRequest, flightPlanSummaryFileName, importFlightPlanBatch, projectMergedFlightPlan, restoreFlightPlanPreview, type FlightPlanPreview } from "./flightPlanSummaryModel";

function preview(paths = ["/1.xlsx", "/2.xlsx"]): FlightPlanPreview {
  return {
    reportDate: "2026-12-08",
    units: paths.map((path, index) => ({
      id: `fingerprint-${path}`, path, fileName: path.slice(1), unitName: `${index + 1} ТЕСТОВА РОТА`,
      rows: [{ crewId: "same-local-row", cells: Array.from({ length: 14 }, (_, column) => column === 1 ? `${index + 1} ТЕСТОВА РОТА` : `КОЛОНКА ${column + 1}\nФАЙЛ ${path}`) }],
    })),
  };
}

describe("full fourteen-column flight plan summary", () => {
  it("keeps every source value in companies mode except continuous numbering", () => {
    const source = preview();
    const before = structuredClone(source);
    const result = projectMergedFlightPlan(source, "companies", "ТЕСТОВИЙ БАТАЛЬЙОН");
    expect(result.rows.map((row) => row.cells[0])).toEqual(["1", "2"]);
    expect(result.rows[0].cells.slice(1)).toEqual(source.units[0].rows[0].cells.slice(1));
    expect(result.rows[1].cells.slice(1)).toEqual(source.units[1].rows[0].cells.slice(1));
    expect(result.rows[0].crewId).not.toBe(result.rows[1].crewId);
    expect(source).toEqual(before);
  });
  it("changes only A and B for a continuous battalion plan", () => {
    const source = preview();
    const result = projectMergedFlightPlan(source, "battalion", "  ТЕСТОВИЙ БАТАЛЬЙОН  ");
    expect(result.rows.map((row) => row.cells[1])).toEqual(["ТЕСТОВИЙ БАТАЛЬЙОН", "ТЕСТОВИЙ БАТАЛЬЙОН"]);
    expect(result.rows.map((row) => row.cells.slice(2))).toEqual(source.units.map((unit) => unit.rows[0].cells.slice(2)));
    expect(result.reportDate).toBe(source.reportDate);
  });
  it("keeps user-selected company order and couples source fingerprints to export paths", () => {
    const source = preview();
    source.units.reverse();
    const projected = projectMergedFlightPlan(source, "companies", "");
    expect(projected.rows[0].cells[1]).toBe("2 ТЕСТОВА РОТА");
    const request = flightPlanMergeRequest(source, "/out.xlsx", "companies", "");
    expect(request.paths).toEqual(["/2.xlsx", "/1.xlsx"]);
    expect(request.sourceFingerprints).toEqual(source.units.map((unit) => unit.id));
    expect(request.outputPath).toBe("/out.xlsx");
    expect(() => flightPlanMergeRequest(source, "/out.xlsx", "battalion", " ")).toThrow("назву батальйону");
  });
  it("restores all fourteen columns without trimming body text or line breaks", () => {
    const source = preview();
    source.units[0].rows[0].cells[7] = "  Згідно прогнозу\n  UAV Forecast  ";
    const restored = restoreFlightPlanPreview(JSON.parse(JSON.stringify(source)));
    expect(restored).toEqual(source);
    expect(restored).not.toBe(source);
    expect(restored.units[0].rows[0].cells).not.toBe(source.units[0].rows[0].cells);
  });
  it.each([6, 13, 15])("rejects a %i-column document rather than displaying a lossy table", (columns) => {
    const source = preview();
    source.units[0].rows[0].cells = source.units[0].rows[0].cells.slice(0, columns);
    if (columns > 14) source.units[0].rows[0].cells.push("extra");
    expect(() => restoreFlightPlanPreview(source)).toThrow("14 колонок");
  });
  it("rejects malformed dates, duplicate files and malformed body values", () => {
    expect(() => restoreFlightPlanPreview({ ...preview(), reportDate: "2026-02-30" })).toThrow();
    const duplicate = preview();
    duplicate.units[1].id = duplicate.units[0].id;
    expect(() => restoreFlightPlanPreview(duplicate)).toThrow("повторний підрозділ");
    const wrong = preview() as unknown as { units: { rows: { cells: unknown[] }[] }[] };
    wrong.units[0].rows[0].cells[7] = 8;
    expect(() => restoreFlightPlanPreview(wrong)).toThrow("14 колонок");
  });
  it("adds a batch to reordered sources, revalidating the full set in one call", async () => {
    const current = preview(["/2.xlsx", "/1.xlsx"]);
    const load = vi.fn(async (paths: string[]) => preview(paths));
    const result = await importFlightPlanBatch(current, ["/3.xlsx", "/1.xlsx", "/4.xlsx"], load);
    expect(load).toHaveBeenCalledExactlyOnceWith(["/2.xlsx", "/1.xlsx", "/3.xlsx", "/4.xlsx"]);
    expect(result?.units.map((unit) => unit.path)).toEqual(["/2.xlsx", "/1.xlsx", "/3.xlsx", "/4.xlsx"]);
  });
  it("does not read duplicate-only batches or mutate the current preview on import failure", async () => {
    const current = preview();
    const before = structuredClone(current);
    const load = vi.fn(async () => { throw new Error("Плани за різні дати"); });
    expect(await importFlightPlanBatch(current, ["/1.xlsx"], load)).toBe(current);
    expect(load).not.toHaveBeenCalled();
    await expect(importFlightPlanBatch(current, ["/3.xlsx"], load)).rejects.toThrow("різні дати");
    expect(current).toEqual(before);
  });
  it("puts selected mode, unit and source date into a safe default filename", () => {
    expect(flightPlanSummaryFileName(preview(), "companies", "")).toContain("по_підрозділах_08.12.2026");
    const name = flightPlanSummaryFileName(preview(), "battalion", "БАТАЛЬЙОН / ТЕСТ");
    expect(name).toContain("БАТАЛЬЙОН _ ТЕСТ");
    expect(name).toContain("08.12.2026.xlsx");
  });
  it("renders all fourteen columns in the shared preview without an inline weather editor", () => {
    const document = projectMergedFlightPlan(preview(), "companies", "");
    const markup = renderToStaticMarkup(createElement(SharedFlightPlanTable, { document, zoom: 50 }));
    expect(markup.match(/scope="col"/gu)).toHaveLength(14);
    expect(markup).toContain("КОЛОНКА 8");
    expect(markup).toContain("КОЛОНКА 9");
    expect(markup).toContain("КОЛОНКА 14");
    expect(markup).not.toContain("Змінити погоду");
  });
  it("offers a full-plan workflow and keeps legacy comparison behind a separate tab", () => {
    const markup = renderToStaticMarkup(createElement(SummaryApp));
    expect(markup).toContain(">План польотів</button>");
    expect(markup).toContain(">Зведення планів</button>");
    expect(markup).toContain(">Попередній облік</button>");
    expect(markup).toContain("Порівняння");
    const workflow = renderToStaticMarkup(createElement(FlightPlanSummary));
    expect(workflow).toContain("По підрозділах");
    expect(workflow).toContain('type="checkbox"');
    expect(workflow.match(/<input[^>]*type="checkbox"[^>]*>/u)?.[0]).not.toContain("checked");
    expect(workflow).toContain("Коротка назва батальйону");
    expect(workflow).not.toContain("<textarea");
  });
});
