import { describe, expect, it } from "vitest";
import { DEFAULT_BATTALION_HEADING, emptySummaryBcsSettings, restoreSummaryBcsSettings, validBattalionHeading } from "./bcsSettings";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { createBlock } from "./structure";

const draft = () => ({ version: 1, unitName: "УМОВНА РОТА", reportDate: "2026-12-09", authorizedStrength: 1, structureType: "company", blocks: [{ ...createBlock("companyManagement"), id: "m", slots: 1 }], peopleBySlot: {} });
describe("configurable BCS headings", () => {
  it("keeps the legacy heading only when the new setting is missing", () => {
    expect(restoreWorkspaceDraft(draft())?.draft.battalionHeading).toBe(DEFAULT_BATTALION_HEADING);
    for (const battalionHeading of ["555 окремого полку безпілотних систем", ""]) {
      const restored = restoreWorkspaceDraft({ ...draft(), battalionHeading })!;
      expect(restored.draft.battalionHeading).toBe(battalionHeading);
      expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))?.draft.battalionHeading).toBe(battalionHeading);
    }
  });
  it("rejects damaged heading fields instead of silently using another unit", () => {
    for (const battalionHeading of [null, 777, {}, "x".repeat(501), "Умовний\nпідрозділ", "Умовний\u0000підрозділ"]) {
      expect(validBattalionHeading(battalionHeading)).toBe(false);
      expect(restoreWorkspaceDraft({ ...draft(), battalionHeading })).toBeNull();
    }
  });
  it("stores independent summary names, allows explicit empty heading and validates before restoration", () => {
    expect(restoreSummaryBcsSettings(null)).toEqual(emptySummaryBcsSettings());
    for (const battalionHeading of ["УМОВНОГО ПОЛКУ", ""]) {
      const settings = { version: 1, battalionName: "УМОВНИЙ БАТАЛЬЙОН", battalionHeading };
      expect(restoreSummaryBcsSettings(JSON.stringify(settings))).toEqual(settings);
    }
    for (const raw of ["bad", "null", "[]", JSON.stringify({ version: 2, battalionName: "", battalionHeading: "" }), JSON.stringify({ version: 1, battalionName: 777, battalionHeading: "" })]) expect(() => restoreSummaryBcsSettings(raw)).toThrow();
  });
});
