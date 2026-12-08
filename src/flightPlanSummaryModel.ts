import { validCrewDate } from "./crewRegister";
import type { FlightPlanDocument, FlightPlanRow } from "./flightPlan";
import { mergeSummaryFilePaths } from "./summaryFiles";

export type FlightPlanSummaryMode = "companies" | "battalion";
export interface FlightPlanUnit {
  id: string;
  path: string;
  fileName: string;
  unitName: string;
  rows: FlightPlanRow[];
}
export interface FlightPlanPreview {
  reportDate: string;
  units: FlightPlanUnit[];
}
export interface FlightPlanMergeRequest {
  paths: string[];
  outputPath: string;
  mode: FlightPlanSummaryMode;
  battalionName: string;
  sourceFingerprints: string[];
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Never silently turn a legacy six-column document into a full flight plan. */
export function restoreFlightPlanPreview(value: unknown): FlightPlanPreview {
  const raw = record(value);
  if (!raw || typeof raw.reportDate !== "string" || !validCrewDate(raw.reportDate) || !Array.isArray(raw.units) || !raw.units.length) {
    throw new Error("Не вдалося прочитати повний план польотів.");
  }
  const unitIds = new Set<string>();
  const units = raw.units.map((item): FlightPlanUnit => {
    const unit = record(item);
    if (!unit || !["id", "path", "fileName", "unitName"].every((key) => typeof unit[key] === "string" && (unit[key] as string).trim())
      || typeof unit.id !== "string" || unitIds.has(unit.id) || !Array.isArray(unit.rows) || !unit.rows.length) {
      throw new Error("План містить неправильний або повторний підрозділ.");
    }
    unitIds.add(unit.id);
    const rowIds = new Set<string>();
    const rows = unit.rows.map((item): FlightPlanRow => {
      const row = record(item);
      if (!row || typeof row.crewId !== "string" || !row.crewId || rowIds.has(row.crewId)
        || !Array.isArray(row.cells) || row.cells.length !== 14 || row.cells.some((cell) => typeof cell !== "string")) {
        throw new Error("Кожен рядок плану повинен містити всі 14 колонок.");
      }
      rowIds.add(row.crewId);
      return { crewId: row.crewId, cells: [...row.cells] as string[] };
    });
    return { id: unit.id, path: unit.path as string, fileName: unit.fileName as string, unitName: unit.unitName as string, rows };
  });
  return { reportDate: raw.reportDate, units };
}

/** The only transformed cells are sequential A and, in battalion mode, B. */
export function projectMergedFlightPlan(preview: FlightPlanPreview, mode: FlightPlanSummaryMode, battalionName: string): FlightPlanDocument {
  // A reimported grouped plan can contain multiple companies in one document;
  // their names remain in each row's B cell, not in its generic document title.
  const rows = preview.units.flatMap((unit) => unit.rows.map((row) => ({
    crewId: `${unit.id}:${row.crewId}`,
    cells: row.cells.map((cell, column) => column === 1 && mode === "battalion" ? `${battalionName.trim()} (${cell.trim()})` : cell),
  }))).map((row, index) => ({ ...row, cells: row.cells.map((cell, column) => column === 0 ? String(index + 1) : cell) }));
  return { reportDate: preview.reportDate, unitName: mode === "battalion" ? battalionName.trim() : preview.units.map((unit) => unit.unitName).join(", "), rows };
}

export async function importFlightPlanBatch(
  current: FlightPlanPreview | null,
  incoming: readonly string[],
  load: (paths: string[]) => Promise<unknown>,
): Promise<FlightPlanPreview | null> {
  const existing = current?.units.map((unit) => unit.path) ?? [];
  const paths = mergeSummaryFilePaths(existing, incoming);
  if (paths.length === existing.length) return current;
  return restoreFlightPlanPreview(await load(paths));
}

export function flightPlanMergeRequest(preview: FlightPlanPreview, outputPath: string, mode: FlightPlanSummaryMode, battalionName: string): FlightPlanMergeRequest {
  if (mode === "battalion" && !battalionName.trim()) throw new Error("Вкажіть коротку назву батальйону для колонки «Підрозділ».");
  return { paths: preview.units.map((unit) => unit.path), sourceFingerprints: preview.units.map((unit) => unit.id), outputPath, mode, battalionName: battalionName.trim() };
}

export function flightPlanSummaryFileName(preview: FlightPlanPreview, mode: FlightPlanSummaryMode, battalionName: string): string {
  const scope = mode === "battalion" ? battalionName.trim().replace(/[<>:"/\\|?*]|\p{Cc}/gu, "_").slice(0, 80) : "по_підрозділах";
  return `План_польотів_${scope || "батальйон"}_${preview.reportDate.split("-").reverse().join(".")}.xlsx`;
}
