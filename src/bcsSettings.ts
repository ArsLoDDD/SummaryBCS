export const DEFAULT_BATTALION_HEADING = "";
// Only recognize an old unconfigured value during migration.
export const LEGACY_BATTALION_HEADING = "2 Батальйон Безпілотних Авіаційних Комплексів";

export function validBattalionHeading(value: unknown): value is string {
  return typeof value === "string" && value.length <= 500 && !Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });
}

export interface SummaryBcsSettings {
  version: 1;
  battalionName: string;
  regimentName?: string;
  battalionHeading: string;
  /** Omitted when the total should follow the currently imported files. */
  authorizedStrength?: number;
}

// Excel preserves up to 15 significant decimal digits for numeric cells.
export function validSummaryStrength(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value < 1e15;
}

export function parseSummaryStrength(text: string): number | undefined {
  const value = Number(text);
  return /^\d+$/u.test(text.trim()) && validSummaryStrength(value) ? value : undefined;
}

export function emptySummaryBcsSettings(): SummaryBcsSettings { return { version: 1, battalionName: "", battalionHeading: "" }; }
export function restoreSummaryBcsSettings(payload: string | null): SummaryBcsSettings {
  if (payload === null) return emptySummaryBcsSettings();
  const value: unknown = JSON.parse(payload);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Параметри зведеного БЧС пошкоджено.");
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1 || !validBattalionHeading(raw.battalionName) || raw.battalionName.length > 250 || !validBattalionHeading(raw.battalionHeading)) throw new Error("Параметри зведеного БЧС пошкоджено.");
  const { authorizedStrength, regimentName } = raw;
  if (regimentName !== undefined && (!validBattalionHeading(regimentName) || regimentName.length > 250)) {
    throw new Error("Перевірте коротку назву полку в параметрах БЧС.");
  }
  if (authorizedStrength !== undefined && !validSummaryStrength(authorizedStrength)) throw new Error("Збережена штатна чисельність БЧС некоректна.");
  return { version: 1, battalionName: raw.battalionName, battalionHeading: raw.battalionHeading,
    ...(regimentName !== undefined ? { regimentName } : {}),
    ...(authorizedStrength !== undefined ? { authorizedStrength } : {}) };
}
