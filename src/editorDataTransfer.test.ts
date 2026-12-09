import { describe, expect, it } from "vitest";
import { createBlock, emptyPerson } from "./structure";
import { normalizeEditorData } from "./bcsEditorData";
import { crewFlightData } from "./flightPlan";
import { createPbdWorkspace, openPbdDate } from "./pbdModel";
import { createPaymentsWorkspace, openPaymentsMonth, setPaymentDays } from "./paymentsModel";
import { editorDataBundleSummary, parseEditorDataBundle, restoreEditorDataBundle, runEditorDataBarrier } from "./editorDataTransfer";

function fixture() {
  const management = { ...createBlock("companyManagement"), id: "management", slots: 1 };
  const crew = { ...createBlock("crew"), id: "crew", name: "УМОВНИЙ", slots: 1 };
  const data = normalizeEditorData([management, crew], {
    "management:0": { ...emptyPerson("management"), fullName: "УМОВНИЙ Керівник", rank: "капітан", location: "ПУ" },
    "crew:0": { ...emptyPerson("crew"), fullName: "УМОВНИЙ Оператор", rank: "солдат", location: "ЛІК", callsign: "ПРИКЛАД", phone: "0000000000" },
  }, [{ id: "position", name: "УМОВНА", bro: "УМОВНЕ БРО", workSector: "УМОВНИЙ СЕКТОР", inBro: true, mgrs: "TEST", locality: "Умовне" }], { crew: "position" });
  const editor = { version: 1, unitName: "УМОВНА РОТА", reportDate: "2026-12-09", structureType: "company", authorizedStrength: 2, ...data,
    commanderByBlock: { crew: "crew:0" }, flightPlanByBlock: { crew: crewFlightData({ aircraft: [{ id: "aircraft", name: "ТЕСТ БпАК", serialNumbers: ["TEST-001", "TEST-002"] }], routePoints: ["Умовний А", "Умовний Б"], areaPoints: ["Умовний В"], altitudeFrom: "100", altitudeTo: "200", vehiclePlate: "TEST" }) } };
  let pbd = createPbdWorkspace("2026-12-08", "УМОВНА РОТА");
  pbd.days["2026-12-08"].values.report_number = "8";
  pbd = openPbdDate(pbd, "2026-12-09", "УМОВНА РОТА");
  pbd.days["2026-12-09"].values.report_number = "9";
  let payments = createPaymentsWorkspace("2026-11", "УМОВНА РОТА", data);
  const november = payments.months["2026-11"];
  payments.months["2026-11"] = setPaymentDays(november, november.people[0].id, ["2026-11-01"], "БР");
  payments = openPaymentsMonth(payments, "2026-12", "УМОВНА РОТА", data);
  const december = payments.months["2026-12"];
  december.people[0].discipline = "АЛКО"; december.people[0].includedInReport = false;
  payments.months["2026-12"] = setPaymentDays(december, december.people[1].id, ["2026-12-02"], "ПУСТО");
  return { format: "summary-bcs-editor-data", version: 1, createdAt: "2026-12-09T10:00:00.000Z", appVersion: "0.1.12", workspaces: {
    editor, "pbd-editor": pbd, "payments-editor": payments,
    "crew-register-editor": { version: 1, unitName: "УМОВНА РОТА", reportDate: "2026-12-09", rows: [{ id: "legacy-crew", unit: "УМОВНА РОТА", crew: "ПРИКЛАД", aircraft: "TEST", commander: "УМОВНИЙ", members: "УМОВНИЙ" }] },
  } };
}

describe("portable editor data bundle", () => {
  it("keeps the configured BCS heading in portable import and export", () => {
    const raw = fixture();
    for (const battalionHeading of ["555 УМОВНОГО ПОЛКУ", ""]) {
      const bundle = { ...raw, workspaces: { ...raw.workspaces, editor: { ...raw.workspaces.editor, battalionHeading } } };
      expect(parseEditorDataBundle(JSON.stringify(restoreEditorDataBundle(bundle))).workspaces.editor.battalionHeading).toBe(battalionHeading);
    }
  });
  it("roundtrips all four workspaces including IDs, flight serials, historical reports and manual payroll choices", () => {
    const raw = fixture();
    const restored = restoreEditorDataBundle(raw);
    const reopened = parseEditorDataBundle(JSON.stringify(restored));
    expect(reopened).toEqual(restored);
    expect(reopened.workspaces.editor.blocks.map((block) => block.id)).toEqual(raw.workspaces.editor.blocks.map((block) => block.id));
    expect(reopened.workspaces.editor.positionByBlock?.crew).toBe("position");
    expect(reopened.workspaces.editor.commanderByBlock?.crew).toBe("crew:0");
    expect(reopened.workspaces.editor.flightPlanByBlock?.crew.aircraft?.[0]).toEqual({ id: "aircraft", name: "ТЕСТ БпАК", serialNumbers: ["TEST-001", "TEST-002"] });
    expect(Object.keys(reopened.workspaces["pbd-editor"]!.days)).toEqual(["2026-12-08", "2026-12-09"]);
    expect(reopened.workspaces["payments-editor"]!.months["2026-11"].people[0].days["2026-11-01"]).toBe("БР");
    expect(reopened.workspaces["payments-editor"]!.months["2026-12"].people[0]).toMatchObject({ discipline: "АЛКО", includedInReport: false });
    expect(reopened.workspaces["payments-editor"]!.months["2026-12"].people[1].days["2026-12-02"]).toBe("ПУСТО");
    expect(reopened.workspaces["crew-register-editor"]!.rows[0].id).toBe("legacy-crew");
    expect(editorDataBundleSummary(reopened)).toMatchObject({ unitName: "УМОВНА РОТА", people: 2, positions: 1, pbdDays: 2, paymentMonths: 2, legacyCrews: 1 });
    expect(JSON.stringify(reopened)).not.toContain(".bcs-draft.key");
  });
  it("preserves actual missing sections and permits structurally valid incomplete work", () => {
    const raw = fixture(); raw.workspaces.editor.unitName = ""; raw.workspaces.editor.peopleBySlot["crew:0"].rank = "";
    const restored = restoreEditorDataBundle({ ...raw, workspaces: { ...raw.workspaces, "pbd-editor": null, "payments-editor": null, "crew-register-editor": null } });
    expect(restored.workspaces["pbd-editor"]).toBeNull(); expect(restored.workspaces["payments-editor"]).toBeNull(); expect(restored.workspaces["crew-register-editor"]).toBeNull();
    expect(restored.workspaces.editor.peopleBySlot["crew:0"].rank).toBe("");
    expect(editorDataBundleSummary(restored).pbdDays).toBeNull();
  });
  it("rejects a damaged or unsupported section as a whole before any transfer", () => {
    const raw = fixture();
    for (const payload of [null, {}, { ...raw, version: 2 }, { ...raw, createdAt: "invalid" }, { ...raw, workspaces: { ...raw.workspaces, editor: null } }, { ...raw, workspaces: { ...raw.workspaces, "pbd-editor": {} } }, { ...raw, workspaces: { ...raw.workspaces, "payments-editor": {} } }, { ...raw, workspaces: { ...raw.workspaces, "crew-register-editor": {} } }, { ...raw, workspaces: { editor: raw.workspaces.editor } }, { ...raw, workspaces: { ...raw.workspaces, unknown: null } }]) expect(() => restoreEditorDataBundle(payload)).toThrow("Початкові дані не змінено");
    expect(() => parseEditorDataBundle("invalid JSON")).toThrow();
  });
  it("rejects hostile object keys and excessive nesting without polluting prototypes", () => {
    const raw = fixture();
    const malicious = JSON.parse(JSON.stringify(raw).replace('"unitName":"УМОВНА РОТА"', '"__proto__":{"polluted":true},"unitName":"УМОВНА РОТА"'));
    expect(() => restoreEditorDataBundle(malicious)).toThrow("Недопустимий ключ");
    expect(Object.hasOwn({}, "polluted")).toBe(false);
    let nested: unknown = "text"; for (let index = 0; index < 70; index += 1) nested = { child: nested };
    expect(() => restoreEditorDataBundle({ ...raw, nested })).toThrow("Надто складна");
  });
});

describe("editor transfer barrier sequencing", () => {
  it("waits for all old writers to drain before import and remounts only after replacement", async () => {
    const calls: string[] = [];
    let release: (() => void) | undefined;
    const drained = new Promise<void>((resolve) => { release = resolve; });
    const pending = runEditorDataBarrier("import", async () => { calls.push("freeze"); await drained; calls.push("unmount"); }, async (_mode, changed) => { calls.push(`remount:${changed}`); }, async () => { calls.push("replace"); return "done"; });
    expect(calls).toEqual(["freeze"]); release!();
    await expect(pending).resolves.toBe("done");
    expect(calls).toEqual(["freeze", "unmount", "replace", "remount:true"]);
  });
  it("keeps the original mounted window when freezing or flushing fails", async () => {
    const calls: string[] = [];
    await expect(runEditorDataBarrier("import", async () => { throw new Error("save failed"); }, async (_mode, changed) => { calls.push(`remount:${changed}`); }, async () => { calls.push("replace"); })).rejects.toThrow("save failed");
    expect(calls).toEqual([]);
  });
  it("releases a failed native replacement for rollback recovery and never marks export as a mutation", async () => {
    const changes: boolean[] = [];
    await expect(runEditorDataBarrier("import", async () => undefined, async (_mode, changed) => { changes.push(changed); }, async () => { throw new Error("rolled back"); })).rejects.toThrow("rolled back");
    await runEditorDataBarrier("export", async () => undefined, async (_mode, changed) => { changes.push(changed); }, async () => "file");
    expect(changes).toEqual([false, false]);
  });
});
