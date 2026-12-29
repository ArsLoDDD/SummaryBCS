// Optional private fixture lives outside the repository and is never included in a build.
// @ts-expect-error Node is available in Vitest, not the browser application.
import { readFileSync } from "node:fs";
// @ts-expect-error Node is available in Vitest, not the browser application.
import process from "node:process";
import { describe, expect, it } from "vitest";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { paymentBcsFingerprint, restoredPaymentBcsBinding, paymentBcsLiveSource } from "./paymentBcsLive";
import { buildBcsSheetSummary } from "./bcsSummary";
import { createBlock, emptyPerson, missingRequiredPersonFields, peopleForExport, totalSlots, validateWorkspace, type BlockKind } from "./structure";

const referencePath = process.env.BCSEDITOR_IMPORT_JSON_OUTPUT;

function legacyDraft() {
  const block = { ...createBlock("companyManagement"), id: "management", slots: 2 };
  return {
    version: 1, unitName: "Тестова рота", reportDate: "2026-10-08", structureType: "company",
    authorizedStrength: 10, blocks: [block], peopleBySlot: {
      "management:0": { ...emptyPerson("management"), fullName: "тестовий іван", rank: "солдат", location: "ПУ", note: "Перший рядок\nДругий рядок" },
    },
  };
}

describe("BCS imported and saved workspace restoration", () => {
  it("restores strips for crews only and preserves both short names without changing old drafts", () => {
    const draft = legacyDraft();
    const documentRequisites = { battalionShortName: "БАТ", regimentShortName: "ПОЛК" };
    const blocks = [{ ...draft.blocks[0], crewStrip: "22 ОМБр" }, { ...createBlock("crew"), crewStrip: "4 прикз" }];
    const restored = restoreWorkspaceDraft({ ...draft, blocks, documentRequisites })!;
    const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))!;
    expect(reopened.data.blocks.find((b) => b.kind === "crew")?.crewStrip).toBe("4 прикз");
    expect(reopened.data.blocks.find((b) => b.kind !== "crew")?.crewStrip).toBeUndefined();
    expect(reopened.draft.documentRequisites).toEqual(documentRequisites);
    expect(restoreWorkspaceDraft(draft)!.data.blocks[0].crewStrip).toBeUndefined();
    expect(restoreWorkspaceDraft({ ...draft, blocks: [...draft.blocks, { ...createBlock("crew"), crewStrip: "чужа" }] })).toBeNull();
  });

  it("preserves the independent battalion total and distinguishes legacy per-unit sums", () => {
    const base = legacyDraft();
    const block = { ...base.blocks[0], battalionUnit: "company1", battalionStrength: 3 };
    const old = { ...base, structureType: "battalion", authorizedStrength: 3, blocks: [block] };
    const legacy = restoreWorkspaceDraft(old)!.draft;
    expect(legacy.authorizedStrength).toBe(3);
    expect(legacy).not.toHaveProperty("battalionTotal");
    for (const authorizedStrength of [0, 1, 610, 20_000]) {
      const next = restoreWorkspaceDraft({ ...old, battalionTotal: true, authorizedStrength })!;
      const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify(next.draft)))!;
      expect(reopened.draft.battalionTotal).toBe(true);
      expect(reopened.draft.authorizedStrength).toBe(authorizedStrength);
      expect(reopened.data.blocks.find((b) => b.id === block.id)?.battalionStrength).toBe(3);
      const message = validateWorkspace(base.unitName, base.reportDate, "battalion", authorizedStrength, [block]);
      if (authorizedStrength === 0) expect(message).toContain("1 до 20 000");
      else expect(message).toBe("");
    }
    for (const authorizedStrength of [-1, 1.25, 20_001]) {
      expect(restoreWorkspaceDraft({ ...old, battalionTotal: true, authorizedStrength })).toBeNull();
      expect(validateWorkspace(base.unitName, base.reportDate, "battalion", authorizedStrength, [block])).toContain("1 до 20 000");
    }
    for (const battalionTotal of [null, 1, "true"]) {
      expect(restoreWorkspaceDraft({ ...old, battalionTotal })).toBeNull();
    }
    expect(restoreWorkspaceDraft({ ...base, battalionTotal: true })).toBeNull();
  });
  it("stops oversized drafts before expanding slots or allocating the worksheet", () => {
    const draft = legacyDraft();
    const blocks = (count: number, slots: number) => Array.from({ length: count }, (_, i) =>
      ({ ...createBlock("crew"), id: "team-" + i, slots }));
    for (const list of [blocks(2001, 1), blocks(11, 2000)]) {
      expect(restoreWorkspaceDraft({ ...draft, blocks: list, peopleBySlot: {} })).toBeNull();
    }
    expect(restoreWorkspaceDraft({ ...draft, blocks: [draft.blocks[0], ...blocks(10, 1999)],
      peopleBySlot: { "management:1999": { ...emptyPerson("management"), fullName: "Тест" } } })).toBeNull();
  });
  it("preserves an optional parent unit across saves without changing legacy personnel", () => {
    const draft = legacyDraft();
    const person = draft.peopleBySlot["management:0"];
    const restore = (attachedFrom: unknown) => restoreWorkspaceDraft({
      ...draft, peopleBySlot: { "management:0": { ...person, attachedFrom } },
    });
    expect(restoreWorkspaceDraft(draft)?.data.peopleBySlot["management:0"]).not.toHaveProperty("attachedFrom");
    expect(restore("   ")?.data.peopleBySlot["management:0"]).not.toHaveProperty("attachedFrom");
    const loaded = restore("  Відділ А  ")!;
    expect(loaded.data.peopleBySlot["management:0"].attachedFrom).toBe("Відділ А");
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(loaded.draft)))).toEqual(loaded);
    expect(restore("А".repeat(250))?.data.peopleBySlot["management:0"].attachedFrom).toHaveLength(250);
    for (const bad of ["А".repeat(251), 4, null, [], {}, "А\nБ", "\u0000", "\ud800", "А\u2028Б"]) {
      expect(restore(bad)).toBeNull();
    }
  });

  it("repairs a legacy saved BCS binding once and preserves it after date-only navigation and reopen", () => {
    const restored = restoreWorkspaceDraft(legacyDraft())!;
    expect(restored.draft.paymentDataDate).toBe("2026-10-08");
    const navigated = restoreWorkspaceDraft({ ...restored.draft, reportDate: "2026-10-07" })!;
    expect(navigated.draft.reportDate).toBe("2026-10-07");
    expect(navigated.draft.paymentDataDate).toBe("2026-10-08");
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(navigated.draft)))).toEqual(navigated);
  });

  it("preserves an explicit unbound draft and validates independently dated payroll bindings", () => {
    const unbound = restoreWorkspaceDraft({ ...legacyDraft(), paymentDataDate: null })!;
    expect(unbound.draft.paymentDataDate).toBeNull();
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(unbound.draft)))?.draft.paymentDataDate).toBeNull();
    expect(restoreWorkspaceDraft({ ...legacyDraft(), paymentDataDate: "2026-10-09" })?.draft.paymentDataDate).toBe("2026-10-09");
    for (const paymentDataDate of [false, 1, "", "08.10.2026", "2026-02-30", {}, []]) {
      expect(restoreWorkspaceDraft({ ...legacyDraft(), paymentDataDate })).toBeNull();
    }
  });

  it("preserves the committed checksum across reopen without publishing a partially typed name", () => {
    const committed = restoreWorkspaceDraft(legacyDraft())!;
    const fingerprint = paymentBcsFingerprint(committed.data);
    const partial = { ...committed.draft, peopleBySlot: { ...committed.draft.peopleBySlot, "management:0": { ...committed.draft.peopleBySlot["management:0"], fullName: "НОВ" } } };
    const restored = restoreWorkspaceDraft(partial)!;
    expect(restored.draft.paymentDataFingerprint).toBe(fingerprint);
    expect(restored.draft.paymentDataFingerprint).not.toBe(paymentBcsFingerprint(restored.data));
    const binding = restoredPaymentBcsBinding(restored.data, restored.draft.paymentDataDate, restored.draft.reportDate, restored.draft.paymentDataFingerprint);
    expect(binding.paymentMetadataPending).toBe(true);
    expect(paymentBcsLiveSource(binding, true, false)).toBeUndefined();
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))).toEqual(restored);
    for (const paymentDataFingerprint of [false, 1, "", "bad", "bcs1:00:0123456789abcdef", "bcs1:0:wrong", null, {}]) {
      expect(restoreWorkspaceDraft({ ...legacyDraft(), paymentDataFingerprint })).toBeNull();
    }
  });

  it("retains position coordinates, locality, KSP type and explicit BRO checkbox across save/reopen", () => {
    const position = { id: "ksp", name: "КСП «УМОВНИЙ»", bro: "БРО", workSector: "СЕКТОР", mgrs: "36U TEST 12345 67890", locality: "Умовний район", outskirts: "Умовні околиці", isKsp: true, inBro: false, broScope: "broStrip", broUnit: "3б 777 обр ТрО", responsibilityUnit: "770 Обр ТрО", interactionUnit: "770 обр ТрО" };
    const raw = { ...legacyDraft(), positions: [position], positionByBlock: { management: position.id } };
    const restored = restoreWorkspaceDraft(raw)!;
    expect(restored.data.positions).toEqual([position]);
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))).toEqual(restored);
    for (const [field, invalid] of [["mgrs", 12], ["locality", false], ["outskirts", true], ["inBro", "false"], ["isKsp", null], ["broScope", "unknown"], ["broUnit", 10], ["responsibilityUnit", false], ["interactionUnit", []]] as const) {
      expect(restoreWorkspaceDraft({ ...raw, positions: [{ ...position, [field]: invalid }] })).toBeNull();
    }
  });

  it("reopens legacy non-crew positions in the directory without reassigning them", () => {
    const raw = legacyDraft();
    const restored = restoreWorkspaceDraft({
      ...raw,
      positions: [
        { id: "used", name: "ПОЗИЦІЯ", bro: "БРО", workSector: "СЕКТОР" },
        { id: "reserve", name: "РЕЗЕРВНА", bro: "", workSector: "" },
      ],
      positionByBlock: { management: "used" }, importWarnings: ["Зауваження до джерела"],
    });
    expect(restored).not.toBeNull();
    const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored!.draft)));
    expect(reopened).toEqual(restored);
    expect(reopened!.data.positions).toHaveLength(2);
    expect(reopened!.data.positionByBlock).toEqual({});
    expect(reopened!.data.positions[0]).toMatchObject({ name: "ПОЗИЦІЯ", bro: "БРО", workSector: "СЕКТОР" });
    expect(reopened!.data.blocks[0]).toMatchObject({ positionName: "", bro: "", workSector: "" });
    expect(reopened!.data.peopleBySlot["management:0"].note).toBe("Перший рядок\nДругий рядок");
  });

  it("rejects damaged or unsupported data rather than replacing it with defaults", () => {
    for (const raw of [null, {}, { ...legacyDraft(), version: 99 }, { ...legacyDraft(), peopleBySlot: { broken: null } }, { ...legacyDraft(), positions: [{}] }]) {
      expect(restoreWorkspaceDraft(raw)).toBeNull();
    }
  });

  it("preserves obsolete location values and keeps export blocked until they are corrected", () => {
    const raw = legacyDraft();
    raw.peopleBySlot["management:0"].location = "Реко та облаштування";
    const restored = restoreWorkspaceDraft(raw)!;
    expect(restored.data.peopleBySlot["management:0"].location).toBe("Реко та облаштування");
    expect(missingRequiredPersonFields(restored.data.peopleBySlot["management:0"]))
      .toEqual(["Де знаходиться (оберіть зі списку)"]);
  });

  it.each<BlockKind>(["custom", "companyManagement", "platoonManagement"])("preserves every legacy duplicate %s block instead of discarding its metadata", (kind) => {
    const first = { ...createBlock(kind), id: "first", name: "Перший блок", positionName: "ПОЗИЦІЯ А" };
    const duplicate = {
      ...createBlock(kind), id: "duplicate", name: "Другий блок", slots: 3,
      positionName: "ПОЗИЦІЯ Б", bro: "БРО Б", workSector: "СЕКТОР Б", uavName: "Старі дані БпАК",
    };
    const person = { ...emptyPerson(duplicate.id), fullName: "ТЕСТОВИЙ Іван", rank: "солдат", location: "ПУ", note: "Не втратити" };
    const raw = legacyDraft();
    const restored = restoreWorkspaceDraft({
      ...raw,
      blocks: kind === "companyManagement" ? [first, duplicate] : [...raw.blocks, first, duplicate],
      peopleBySlot: { "duplicate:2": person }, importWarnings: ["Попереднє зауваження"],
    })!;
    expect(restored.data.blocks.filter((block) => block.kind === kind)).toHaveLength(1);
    expect(restored.data.blocks.find((block) => block.id === first.id)?.kind).toBe(kind);
    expect(restored.data.blocks.find((block) => block.id === duplicate.id)).toEqual({ ...duplicate, kind: "unassigned", positionName: "", bro: "", workSector: "" });
    expect(restored.data.peopleBySlot["duplicate:2"]).toEqual(person);
    expect(restored.data.positions.map((position) => position.name)).toContain("ПОЗИЦІЯ Б");
    expect(restored.data.positionByBlock.duplicate).toBeUndefined();
    expect(restored.draft.importWarnings).toHaveLength(2);
    expect(restored.draft.importWarnings?.[1]).toContain("Другий блок");
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))).toEqual(restored);
  });

  it("retains the directory but unlinks positions while migrating a duplicate singleton", () => {
    const raw = legacyDraft();
    const first = { ...createBlock("custom"), id: "first-other", name: "Інші" };
    const duplicate = { ...createBlock("custom"), id: "second-other", name: "Інші резервні" };
    const positions = [
      { id: "linked", name: "ПОВ’ЯЗАНА ПОЗИЦІЯ", bro: "БРО", workSector: "СЕКТОР" },
      { id: "unused", name: "РЕЗЕРВ", bro: "", workSector: "" },
    ];
    const restored = restoreWorkspaceDraft({
      ...raw, blocks: [...raw.blocks, first, duplicate], positions,
      positionByBlock: { "second-other": "linked" },
    })!;
    expect(restored.data.positions).toEqual(positions);
    expect(restored.data.positionByBlock["second-other"]).toBeUndefined();
    expect(restored.data.blocks.find((block) => block.id === "second-other")).toMatchObject({
      kind: "unassigned", name: "Інші резервні", positionName: "", bro: "", workSector: "",
    });
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))).toEqual(restored);
  });

  it("retains incompatible company management in a platoon alongside existing unassigned blocks", () => {
    const raw = legacyDraft();
    const management = { ...raw.blocks[0], name: "Управління старої роти", positionName: "ПОЗИЦІЯ РОТИ", bro: "БРО РОТИ", workSector: "СЕКТОР РОТИ" };
    const unassigned = { ...createBlock("unassigned"), id: "unassigned-existing", name: "Резерв" };
    const restored = restoreWorkspaceDraft({ ...raw, structureType: "platoon", blocks: [management, unassigned] })!;
    expect(restored.data.blocks.filter((block) => block.kind === "companyManagement")).toHaveLength(0);
    expect(restored.data.blocks.filter((block) => block.kind === "platoonManagement")).toHaveLength(1);
    expect(restored.data.blocks.filter((block) => block.kind === "unassigned")).toHaveLength(2);
    expect(restored.data.blocks.find((block) => block.id === management.id)).toEqual({ ...management, kind: "unassigned", positionName: "", bro: "", workSector: "" });
    expect(restored.data.peopleBySlot["management:0"]).toMatchObject({ blockId: "management", fullName: "ТЕСТОВИЙ Іван", note: "Перший рядок\nДругий рядок" });
    expect(restored.data.positions.map((position) => position.name)).toContain("ПОЗИЦІЯ РОТИ");
    expect(restored.draft.importWarnings?.[0]).toContain("Управління роти у структурі взводу");
    expect(restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))).toEqual(restored);
  });

  it.skipIf(!referencePath)("reopens all fields of the actual imported reference without losing personnel, positions or notes", () => {
    const imported = JSON.parse(readFileSync(referencePath!, "utf8"));
    const restored = restoreWorkspaceDraft({ ...imported, importWarnings: imported.warnings })!;
    const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))!;
    expect(Boolean(restored && reopened)).toBe(true);
    expect(JSON.stringify(reopened) === JSON.stringify(restored)).toBe(true);
    expect(totalSlots(reopened.data.blocks)).toBe(74);
    expect(reopened.data.blocks).toHaveLength(19);
    expect(reopened.data.positions).toHaveLength(8);
    expect(Object.keys(reopened.data.positionByBlock)).toHaveLength(12);
    const people = peopleForExport(reopened.data.blocks, reopened.data.peopleBySlot);
    expect(people.filter((person) => person.fullName)).toHaveLength(74);
    expect(people.filter((person) => person.note)).toHaveLength(46);
    expect(people.filter((person) => person.duties)).toHaveLength(50);
    expect(people.filter((person) => missingRequiredPersonFields(person).length > 0)).toHaveLength(0);
    const crews = reopened.data.blocks.filter((block) => block.kind === "crew");
    expect(crews).toHaveLength(12);
    expect(crews.reduce((sum, block) => sum + block.crewActual, 0)).toBe(47);
    expect(crews.reduce((sum, block) => sum + block.slots, 0)).toBe(46);
    const summary = buildBcsSheetSummary(reopened.draft.authorizedStrength, reopened.data.blocks, reopened.data.peopleBySlot);
    expect(Object.fromEntries(summary.main)).toMatchObject({
      "По штату": 72, "По списку": 71, "В наявності": 53,
      "Прикомандировані": 2, "Тимчасово прибулі": 2, "Тимчасово прибулі з ТВО": 1,
    });
    expect(Object.fromEntries(summary.functional)).toMatchObject({
      "Екіпажів (ос-загально)": 46, "Екіпажів (загально)": 12,
      "Екіпажів — Формуються": 3, "Екіпажів — Працюючі": 7, "Екіпажів — Не активні": 2,
    });
    expect(Object.fromEntries(summary.locations).Загалом).toBe(74);
  });
});

it("restores assigned and empty locations without changing the payments source", () => {
  const raw = legacyDraft();
  const restored = restoreWorkspaceDraft({
    ...raw,
    housingLocations: ["Зала  1", "Порожня"],
    peopleBySlot: { "management:0": { ...raw.peopleBySlot["management:0"], housingLocation: " зала 1 " } },
  })!;
  const reopened = restoreWorkspaceDraft(JSON.parse(JSON.stringify(restored.draft)))!;
  expect(reopened.data.housingLocations).toEqual(["Зала 1", "Порожня"]);
  expect(peopleForExport(reopened.data.blocks, reopened.data.peopleBySlot)[0].housingLocation).toBe("Зала 1");
  expect(paymentBcsFingerprint(reopened.data)).toBe(paymentBcsFingerprint(restoreWorkspaceDraft(raw)!.data));
  expect(restoreWorkspaceDraft({ ...raw, housingLocations: [" "] })).toBeNull();
});
