import type { RankBreakdown } from "./bcsRanks";

export interface HousingMember {
  id: string;
  fullName: string;
  /** Daily code from БЧС, independent of the housing assignment. */
  status: string;
  housingLocation: string;
}

export interface HousingExport {
  locations: string[];
  changes: { unitId: string; personId: string; housingLocation: string }[];
}

export interface UnitPreview {
  housing?: { locations: string[]; people: HousingMember[] };
  ranks?: RankBreakdown;
  id: string;
  /** Present only when a single battalion file supplied this row. */
  battalionUnit?: string;
  path: string;
  fileName: string;
  unitName: string;
  date: string;
  rowCount: number;
  personnelCount: number;
  /** People shown in the roster but excluded from headcounts by the editor. */
  excludedCount?: number;
  authorizedStrength: number;
}

export interface ImportPreview {
  battalionName?: string;
  /** Whole battalion staffing already includes separately supplied companies. */
  battalionStrength?: number;
  date: string;
  totalRows: number;
  totalPersonnel: number;
  units: UnitPreview[];
}

export interface ExportRequest {
  housing?: HousingExport;
  paths: string[];
  unitOrder: string[];
  outputPath: string;
  continuous?: boolean;
  authorizedStrength?: number;
  battalionName?: string;
  battalionHeading?: string;
}

export interface ComparisonMetric {
  label: string;
  before: number;
  after: number;
  delta: number;
}

export interface ComparisonSection {
  title: string;
  rows: ComparisonMetric[];
}

export interface PersonnelChange {
  kind: "added" | "removed" | "changed";
  personName: string;
  details: string;
}

export interface ComparisonResult {
  scope: "unit" | "general";
  title: string;
  beforeDate: string;
  afterDate: string;
  beforeUnitCount: number;
  afterUnitCount: number;
  highlights: string[];
  headline: ComparisonMetric[];
  sections: ComparisonSection[];
  unitChanges: string[];
  personnelChanges: PersonnelChange[];
  structureChanges: string[];
  warnings: string[];
  hasChanges: boolean;
}

export function moveUnit<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) {
    return items;
  }
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
