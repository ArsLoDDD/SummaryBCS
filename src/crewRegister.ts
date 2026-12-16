export interface CrewRow {
  id: string;
  unit: string;
  aircraft: string;
  crew: string;
  commander: string;
  members: string;
}

export interface CrewDocument {
  version: 1;
  reportDate: string;
  unitName: string;
  rows: CrewRow[];
}

export interface CrewBaselineInfo { date: string; label: string }

export interface CrewComparison {
  beforeDate: string;
  afterDate: string;
  added: CrewRow[];
  removed: CrewRow[];
  changed: { id: string; label: string; fields: { field: string; before: string; after: string }[] }[];
  warnings: string[];
}

export interface CrewComparisonResponse {
  result: CrewComparison;
  baseline: CrewBaselineInfo | null;
}

export const CREW_FIELDS = ["unit", "aircraft", "crew", "commander", "members"] as const;
export type CrewField = typeof CREW_FIELDS[number];
export const CREW_FIELD_LABELS: Record<CrewField, string> = {
  unit: "Підрозділ",
  aircraft: "Тип БпАК (№ борта)",
  crew: "Назва екіпажу",
  commander: "Командир екіпажу",
  members: "Склад екіпажу",
};

export function tomorrowCrewDate(now = new Date()): string {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function validCrewDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 2000 && year <= 2200 && date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function displayCrewDate(value: string): string {
  return validCrewDate(value) ? value.split("-").reverse().join(".") : value;
}

export function emptyCrewRow(unit = ""): CrewRow {
  return { id: crypto.randomUUID(), unit, aircraft: "", crew: "", commander: "", members: "" };
}

export function emptyCrewDocument(): CrewDocument {
  return { version: 1, reportDate: tomorrowCrewDate(), unitName: "", rows: [] };
}

/** Only the administrative schema crosses the UI/draft boundary; text is preserved verbatim. */
export function restoreCrewDocument(value: unknown): CrewDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Файл обліку екіпажів має невідомий формат.");
  }
  const source = value as Record<string, unknown>;
  if (source.version !== 1 || typeof source.reportDate !== "string" || !validCrewDate(source.reportDate)
    || typeof source.unitName !== "string" || !Array.isArray(source.rows)) {
    throw new Error("Пошкоджено дату або структуру обліку екіпажів. Початкові дані збережено без змін.");
  }
  const ids = new Set<string>();
  const rows = source.rows.map((value): CrewRow => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Не вдалося прочитати рядок обліку екіпажів.");
    }
    const row = value as Record<string, unknown>;
    if (typeof row.id !== "string" || !row.id.trim() || ids.has(row.id)
      || CREW_FIELDS.some((field) => typeof row[field] !== "string")) {
      throw new Error("Рядок обліку екіпажів пошкоджено або має повторний ідентифікатор.");
    }
    ids.add(row.id);
    return { id: row.id, unit: row.unit as string, aircraft: row.aircraft as string,
      crew: row.crew as string, commander: row.commander as string, members: row.members as string };
  });
  return { version: 1, reportDate: source.reportDate, unitName: source.unitName, rows };
}

export function crewDocumentHasData(document: CrewDocument): boolean {
  return Boolean(document.unitName.trim())
    || document.rows.some((row) => CREW_FIELDS.some((field) => row[field].trim()));
}

export function crewExportError(document: CrewDocument): string {
  if (!validCrewDate(document.reportDate)) return "Вкажіть правильну дату звіту.";
  if (!document.rows.length) return "Додайте хоча б один екіпаж.";
  const incomplete = document.rows.flatMap((row, index) => !row.unit.trim() || !row.crew.trim() ? [index + 1] : []);
  if (incomplete.length) return `Заповніть підрозділ і назву екіпажу в рядках: ${incomplete.join(", ")}.`;
  return "";
}

export function crewExportName(document: Pick<CrewDocument, "unitName" | "reportDate">): string {
  const unit = [...document.unitName].map((character) => character.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(character) ? " " : character).join("").trim();
  return `${unit || "Облік екіпажів"} ${displayCrewDate(document.reportDate)}.xlsx`;
}

export function crewFieldLabel(field: string): string {
  return CREW_FIELD_LABELS[field as CrewField] ?? field;
}
