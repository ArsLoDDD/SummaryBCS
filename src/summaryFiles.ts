import type { DragDropEvent } from "@tauri-apps/api/webviewWindow";
import { parseSummaryStrength } from "./bcsSettings";
import { moveUnit, type ExportRequest, type ImportPreview, type UnitPreview } from "./model";

export type ComparisonSide = "before" | "after";

/** Keep the backend's order only when the user has chosen a different one. */
export interface SummaryPreview extends ImportPreview {
  defaultUnits?: UnitPreview[];
}

/** A battalion total belongs to this batch only. Never save it over the
 * operator's manual total or add any of the individual companies to it. */
export function summaryStrengthState(preview: ImportPreview | null, manual: number | undefined, input: string | null) {
  const total = preview?.battalionStrength;
  if (typeof total === "number") {
    return {
      locked: true, value: String(total), authorizedStrength: total, invalid: false,
      hint: "З батальйонного БЧС · штат окремих рот не додається",
    };
  }
  const sum = preview?.units.reduce((count, unit) => count + unit.authorizedStrength, 0);
  const invalid = !!input?.trim() && parseSummaryStrength(input) === undefined;
  const hint = invalid ? "Укажіть ціле додатне число до 15 цифр або очистьте поле."
    : manual === undefined ? "Автоматично з файлів підрозділів"
      : sum === undefined ? "Вказано вручну" : `Вказано вручну · Сума з файлів — ${sum}`;
  return { locked: false, value: input ?? String(manual ?? sum ?? ""), authorizedStrength: manual, invalid, hint };
}

function pathKey(path: string): string {
  // Windows paths are case insensitive; Unix paths can be case sensitive.
  const windowsPath = /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\") || path.startsWith("//");
  return windowsPath ? path.replaceAll("\\", "/").toLocaleLowerCase("en-US") : path;
}

export function mergeSummaryFilePaths(existing: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set<string>();
  return [...existing, ...incoming].filter((path) => {
    if (!path.trim()) return false;
    const key = pathKey(path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// A physical workbook can now contribute several independently sortable units.
export function summarySelection(preview: SummaryPreview): Pick<ExportRequest, "paths" | "unitOrder"> {
  return {
    paths: mergeSummaryFilePaths([], (preview.defaultUnits ?? preview.units).map((unit) => unit.path)),
    unitOrder: preview.units.map((unit) => unit.id),
  };
}

function withSummaryOrder(preview: SummaryPreview, units: UnitPreview[]): SummaryPreview {
  const defaults = preview.defaultUnits ?? preview.units;
  const unchanged = units.every((unit, i) => unit.id === defaults[i].id);
  return { ...preview, units, defaultUnits: unchanged ? undefined : defaults };
}

export function reorderSummaryUnit(preview: SummaryPreview, from: number, to: number): SummaryPreview {
  return withSummaryOrder(preview, moveUnit(preview.units, from, to));
}

export function resetSummaryOrder(preview: SummaryPreview): SummaryPreview {
  return preview.defaultUnits ? withSummaryOrder(preview, preview.defaultUnits) : preview;
}

// Backend IDs contain the file hash, which changes when the editor saves a new revision.
function unitSourceKey(unit: UnitPreview) {
  return JSON.stringify([pathKey(unit.path), unit.battalionUnit, unit.unitName]);
}

export async function importSummaryFileBatch(
  current: SummaryPreview | null,
  incoming: readonly string[],
  load: (paths: string[]) => Promise<ImportPreview>,
): Promise<SummaryPreview | null> {
  if (!incoming.some((path) => path.trim())) return current;
  const existing = current ? summarySelection(current).paths : [];
  const paths = mergeSummaryFilePaths(existing, incoming);
  // An explicit repeat drop can be a revised workbook at the same path.
  // Read each source once and validate the entire batch together.
  const next = await load(paths);
  if (!current?.defaultUnits) return next;

  // Leave new units at their standard positions. Reapply only the relative
  // order of surviving sources and use their freshly validated IDs and counts.
  const newUnits = new Map(next.units.map((unit) => [unitSourceKey(unit), unit]));
  const ordered = current.units.flatMap((unit) => newUnits.get(unitSourceKey(unit)) ?? []);
  const retained = new Set(ordered);
  let index = 0;
  return withSummaryOrder(next, next.units.map((unit) => retained.has(unit) ? ordered[index++] : unit));
}

export function appendComparisonFileBatch(
  current: { before: string[]; after: string[] },
  side: ComparisonSide,
  incoming: readonly string[],
): { before: string[]; after: string[] } {
  return { ...current, [side]: mergeSummaryFilePaths(current[side], incoming) };
}

type Bounds = { left: number; right: number; top: number; bottom: number };

export function comparisonDropSide(
  position: { x: number; y: number },
  bounds: { before?: Bounds; after?: Bounds },
  fallback: ComparisonSide,
  scaleFactor: number,
): ComparisonSide {
  const scale = scaleFactor > 0 ? scaleFactor : 1;
  const x = position.x / scale;
  const y = position.y / scale;
  for (const side of ["before", "after"] as const) {
    const rect = bounds[side];
    if (rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return side;
  }
  return fallback;
}

export function nativeFileDropAction(
  event: DragDropEvent,
  busy: boolean,
  reordering = false,
): { dragging: boolean; paths?: string[] } {
  if (busy || reordering || event.type === "leave") return { dragging: false };
  if (event.type === "drop") return { dragging: false, paths: event.paths };
  return { dragging: true };
}
