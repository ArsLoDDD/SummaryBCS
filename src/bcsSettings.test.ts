import { describe, expect, it } from "vitest";
import { DEFAULT_BATTALION_HEADING, emptySummaryBcsSettings, parseSummaryStrength, restoreSummaryBcsSettings, validBattalionHeading } from "./bcsSettings";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { createBlock } from "./structure";

const draft = () => ({ version: 1, unitName: "УМОВНА РОТА", reportDate: "2026-12-09", authorizedStrength: 1, structureType: "company", blocks: [{ ...createBlock("companyManagement"), id: "m", slots: 1 }], peopleBySlot: {} });
describe("configurable BCS headings", () => {
  it("leaves a missing heading blank and preserves saved headings", () => {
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
      const settings = { version: 1, battalionName: "УМОВНИЙ БАТАЛЬЙОН", regimentName: "ЗРАЗОК", battalionHeading };
      expect(restoreSummaryBcsSettings(JSON.stringify(settings))).toEqual(settings);
    }
    expect(() => restoreSummaryBcsSettings(JSON.stringify({ ...emptySummaryBcsSettings(), regimentName: "x".repeat(251) }))).toThrow();
    for (const raw of ["bad", "null", "[]", JSON.stringify({ version: 2, battalionName: "", battalionHeading: "" }), JSON.stringify({ version: 1, battalionName: 777, battalionHeading: "" })]) expect(() => restoreSummaryBcsSettings(raw)).toThrow();
  });
});

describe("Summary staffing", () => {
  it("leaves legacy settings in automatic mode and keeps the manual count across restarts", () => {
    const legacy = { version: 1, battalionName: "ТЕСТ", battalionHeading: "ЗАГОЛОВОК" };
    expect(restoreSummaryBcsSettings(JSON.stringify(legacy))).toEqual(legacy);
    const saved = { ...legacy, authorizedStrength: 41 };
    expect(restoreSummaryBcsSettings(JSON.stringify(saved))).toEqual(saved);
    expect(restoreSummaryBcsSettings(JSON.stringify({ ...saved, authorizedStrength: undefined }))).toEqual(legacy);
  });
  it("accepts only positive whole numbers representable in Excel", () => {
    expect(parseSummaryStrength(" 042 ")).toBe(42);
    expect(parseSummaryStrength("999999999999999")).toBe(999999999999999);
    for (const input of ["", "  ", "0", "4.2", "1e3", "-2", "abc", "1000000000000000"]) {
      expect(parseSummaryStrength(input)).toBeUndefined();
    }
    for (const authorizedStrength of [0, -1, 0.5, "2", null, true, 1e15]) {
      const payload = JSON.stringify({ ...emptySummaryBcsSettings(), authorizedStrength });
      expect(() => restoreSummaryBcsSettings(payload)).toThrow();
    }
  });
});
