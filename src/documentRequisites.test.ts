import { describe, expect, it } from "vitest";
import { LEGACY_BATTALION_HEADING } from "./bcsSettings";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { createBlock } from "./structure";
import { DOCUMENT_REQUISITE_FIELDS, isConfiguredBattalionHeading, restoreDocumentRequisites, validDocumentRequisites, type DocumentRequisites } from "./documentRequisites";

const originalDraft = () => ({ version: 1, unitName: "УМОВНА РОТА", reportDate: "2026-12-11", authorizedStrength: 1, structureType: "company", blocks: [{ ...createBlock("companyManagement"), id: "m", slots: 1 }], peopleBySlot: {} });
const requisites = (): DocumentRequisites => ({
  unitFullName: "  Умовна навчальна рота  ", unitFullNameGenitive: "умовної навчальної роти", militaryUnit: "А0000",
  seniorUnitShortName: "УМОВНИЙ БАТАЛЬЙОН", signerPosition: "Командир підрозділу\nвійськової частини", signerRank: "капітан", signerFullName: "УМОВНИЙ Іван Тестович",
  brIssuer: "командира умовної навчальної роти", brKspName: "УМОВНИЙ КСП", brKspLocality: "Умовний населений пункт",
});

describe("shared administrative document requisites", () => {
  it("defaults missing optional settings to empty without invented unit names", () => {
    expect(restoreDocumentRequisites(undefined)).toEqual({});
    expect(restoreWorkspaceDraft(originalDraft())?.draft.documentRequisites).toEqual({});
    expect(DOCUMENT_REQUISITE_FIELDS.map(({ key }) => key)).toEqual(["unitFullName", "unitFullNameGenitive", "militaryUnit", "seniorUnitShortName", "battalionShortName", "regimentShortName", "brIssuer", "brKspName", "brKspLocality", "signerPosition", "signerRank", "signerFullName"]);
  });

  it("preserves explicit blank values, whitespace and signer lines, cloning the defaults", () => {
    const input = { ...requisites(), seniorUnitShortName: "" };
    const output = restoreDocumentRequisites(input);
    expect(output).toEqual(input);
    expect(output).not.toBe(input);
    output.signerFullName = "ІНШИЙ Тест";
    expect(input.signerFullName).toBe("УМОВНИЙ Іван Тестович");
  });

  it("rejects malformed, unknown, overlong or hidden-control values rather than silently discarding data", () => {
    for (const value of [null, [], "text", { signerRank: 1 }, { unknownSetting: "data" }, { militaryUnit: "x".repeat(101) }, { signerFullName: "ТЕСТ\u0000" }, { unitFullName: "ТЕСТ\nІнший" }]) {
      expect(validDocumentRequisites(value)).toBe(false);
      expect(() => restoreDocumentRequisites(value)).toThrow("Початкові дані не змінено");
      expect(restoreWorkspaceDraft({ ...originalDraft(), documentRequisites: value })).toBeNull();
    }
  });

  it("retains requisites and source names through version-1 draft save and reopen", () => {
    const original = { ...originalDraft(), battalionHeading: "УМОВНОГО БАТАЛЬЙОНУ", documentRequisites: requisites() };
    const restored = restoreWorkspaceDraft(original)!;
    expect(restored.draft.unitName).toBe(original.unitName);
    expect(restored.draft.battalionHeading).toBe(original.battalionHeading);
    expect(restored.draft.battalionHeadingConfigured).toBe(true);
    expect(restored.draft.documentRequisites).toEqual(original.documentRequisites);
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))).toEqual(restored);
    expect(original.documentRequisites).toEqual(requisites());
  });

  it("round-trips independent settings signers and rejects malformed lists", () => {
    const signer = { id: "saved", position: "Керівник відділу", rank: "капітан", fullName: "Іван ПРИКЛАД" };
    const input = { ...requisites(), acknowledgementSigners: [signer] };
    const restored = restoreWorkspaceDraft({ ...originalDraft(), documentRequisites: input })!;
    expect(restored.draft.documentRequisites).toEqual(input);
    expect(restored.draft.documentRequisites?.acknowledgementSigners?.[0]).not.toBe(signer);
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))).toEqual(restored);
    for (const acknowledgementSigners of [null, [signer, signer], [{ ...signer, fullName: "а\u0000б" }], [{ id: "bad" }]]) {
      expect(validDocumentRequisites({ acknowledgementSigners })).toBe(false);
    }
  });

  it("keeps new static BR headers optional and independent of canonical unit names", () => {
    const legacy = { unitFullName: "Історична повна назва", signerFullName: "УМОВНИЙ Тест" };
    const restored = restoreWorkspaceDraft({ ...originalDraft(), battalionHeading: "УМОВНИЙ СТАРШИЙ ПІДРОЗДІЛ", documentRequisites: legacy })!;
    expect(restored.draft.unitName).toBe("УМОВНА РОТА");
    expect(restored.draft.documentRequisites).toEqual(legacy);
    for (const key of ["brIssuer", "brKspName", "brKspLocality"] as const) {
      expect(restored.draft.documentRequisites).not.toHaveProperty(key);
      const explicitBlank = { ...legacy, [key]: "" };
      expect(restoreDocumentRequisites(explicitBlank)).toEqual(explicitBlank);
    }
  });

  it("bounds manually entered BR header text without changing its spelling", () => {
    for (const field of DOCUMENT_REQUISITE_FIELDS.filter(({ key }) => ["brIssuer", "brKspName", "brKspLocality"].includes(key))) {
      const valid = { [field.key]: "а".repeat(field.maxLength) };
      expect(restoreDocumentRequisites(valid)).toEqual(valid);
      for (const invalid of ["а".repeat(field.maxLength + 1), "ТЕСТ\nІнший", null, 1]) {
        expect(validDocumentRequisites({ [field.key]: invalid })).toBe(false);
        expect(restoreWorkspaceDraft({ ...originalDraft(), documentRequisites: { [field.key]: invalid } })).toBeNull();
      }
    }
  });

  it("rejects XML-invalid imported text without rejecting valid Unicode pairs", () => {
    for (const { key } of DOCUMENT_REQUISITE_FIELDS) {
      for (const invalid of ["\ud800", "\udfff", "\ud800text", "\ufffe", "\uffff"]) {
        const input = { [key]: `УМОВНИЙ ${invalid}` };
        expect(validDocumentRequisites(input), `${key}: ${JSON.stringify(invalid)}`).toBe(false);
        expect(() => restoreDocumentRequisites(input)).toThrow("Початкові дані не змінено");
        expect(restoreWorkspaceDraft({ ...originalDraft(), documentRequisites: input })).toBeNull();
      }
    }
    const valid = { unitFullName: "УМОВНИЙ 🚀 підрозділ", signerFullName: "ТЕСТОВИЙ Іван" };
    expect(validDocumentRequisites(valid)).toBe(true);
    expect(restoreDocumentRequisites(valid)).toEqual(valid);
  });

  it("does not use the old sample heading as a configured real unit without explicit confirmation", () => {
    expect(isConfiguredBattalionHeading(undefined)).toBe(false);
    expect(isConfiguredBattalionHeading(undefined, true)).toBe(false);
    expect(isConfiguredBattalionHeading("", true)).toBe(false);
    expect(isConfiguredBattalionHeading(LEGACY_BATTALION_HEADING)).toBe(false);
    expect(isConfiguredBattalionHeading(` ${LEGACY_BATTALION_HEADING} `)).toBe(false);
    expect(isConfiguredBattalionHeading("УМОВНОГО БАТАЛЬЙОНУ")).toBe(true);
    expect(isConfiguredBattalionHeading("УМОВНОГО БАТАЛЬЙОНУ", false)).toBe(false);
    expect(isConfiguredBattalionHeading(LEGACY_BATTALION_HEADING, true)).toBe(true);
    const legacy = restoreWorkspaceDraft(originalDraft())!;
    expect(legacy.draft.battalionHeading).toBe("");
    expect(legacy.draft.battalionHeadingConfigured).toBe(false);
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(legacy.draft)))).toEqual(legacy);
    expect(restoreWorkspaceDraft({ ...originalDraft(), battalionHeadingConfigured: true })?.draft.battalionHeadingConfigured).toBe(false);
  });

  it("retains the explicit heading flag and rejects damaged flag data", () => {
    const configured = restoreWorkspaceDraft({ ...originalDraft(), battalionHeading: LEGACY_BATTALION_HEADING, battalionHeadingConfigured: true })!;
    expect(configured.draft.battalionHeadingConfigured).toBe(true);
    for (const value of ["true", 1, null, {}]) expect(restoreWorkspaceDraft({ ...originalDraft(), battalionHeadingConfigured: value })).toBeNull();
  });
});
