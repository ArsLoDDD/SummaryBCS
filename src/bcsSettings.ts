export const DEFAULT_BATTALION_HEADING = "777 окремого батальйону безпілотних систем";

export function validBattalionHeading(value: unknown): value is string {
  return typeof value === "string" && value.length <= 500 && !Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });
}

export interface SummaryBcsSettings { version: 1; battalionName: string; battalionHeading: string }
export function emptySummaryBcsSettings(): SummaryBcsSettings { return { version: 1, battalionName: "", battalionHeading: "" }; }
export function restoreSummaryBcsSettings(payload: string | null): SummaryBcsSettings {
  if (payload === null) return emptySummaryBcsSettings();
  const value: unknown = JSON.parse(payload);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Параметри зведеного БЧС пошкоджено.");
  const raw = value as Record<string, unknown>;
  if (raw.version !== 1 || !validBattalionHeading(raw.battalionName) || raw.battalionName.length > 250 || !validBattalionHeading(raw.battalionHeading)) throw new Error("Параметри зведеного БЧС пошкоджено.");
  return { version: 1, battalionName: raw.battalionName, battalionHeading: raw.battalionHeading };
}
