import { describe, expect, it, vi } from "vitest";
import { normalizeEditorData, setEditorBlockPosition, updateEditorBlock } from "./bcsEditorData";
import { restoreWorkspaceDraft, type WorkspaceDraft } from "./bcsWorkspaceDraft";
import { crewFlightData, projectFlightPlan } from "./flightPlan";
import { fillFlightPlanTestData } from "./__fixtures__/flightPlan";
import { createBlock, type StructureBlock } from "./structure";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";

function roster() {
  const blocks = ["a", "b", "c", "d"].map((id) => ({ ...createBlock("crew"), id, name: `ТЕСТ ${id.toUpperCase()}` }));
  return normalizeEditorData(blocks, {}, [
    { id: "position-a", name: "ПОЗИЦІЯ А", bro: "БРО А", workSector: "СЕКТОР А" },
    { id: "position-b", name: "ПОЗИЦІЯ Б", bro: "БРО Б", workSector: "СЕКТОР Б" },
  ], { a: "position-a", b: "position-b", c: "position-a", d: "position-b" });
}

describe("flight-plan integration regressions", () => {
  it("moves A→B before updating the selected sector so the old position and its other crews remain intact", () => {
    const data = roster(); const before = JSON.stringify(data);
    const originalPositionA = data.positions.find((position) => position.id === "position-a");
    const positionB = data.positions.find((position) => position.id === "position-b")!;
    // Mirrors the modal: selecting B replaces draft position metadata, then the user picks a sector.
    const draft: StructureBlock = { ...data.blocks[0], positionName: positionB.name, bro: positionB.bro, workSector: "ІНШИЙ ІСНУЮЧИЙ СЕКТОР" };
    const saved = updateEditorBlock(setEditorBlockPosition(data, "a", positionB.id), "a", draft);
    expect(JSON.stringify(data)).toBe(before);
    expect(saved.positions.find((position) => position.id === "position-a")).toEqual(originalPositionA);
    expect(saved.blocks.find((block) => block.id === "c")).toEqual(data.blocks.find((block) => block.id === "c"));
    expect(saved.positionByBlock.a).toBe("position-b");
    for (const id of ["a", "b", "d"]) expect(saved.blocks.find((block) => block.id === id)).toMatchObject({ positionName: "ПОЗИЦІЯ Б", bro: "БРО Б", workSector: "ІНШИЙ ІСНУЮЧИЙ СЕКТОР" });
    expect(saved.positions).toHaveLength(2);
  });

  it("detaches a crew without mutating its former position or creating an unnamed replacement", () => {
    const data = roster();
    const draft = { ...data.blocks[0], positionName: "", bro: "", workSector: "" };
    const saved = updateEditorBlock(setEditorBlockPosition(data, "a", null), "a", draft);
    expect(saved.positionByBlock.a).toBeUndefined();
    expect(saved.positions).toEqual(data.positions);
    expect(saved.blocks[0]).toMatchObject({ positionName: "", bro: "", workSector: "" });
    expect(saved.blocks.find((block) => block.id === "c")).toEqual(data.blocks.find((block) => block.id === "c"));
  });

  it("keeps the canonical sector synchronized in BCS and the exported flight-plan projection", () => {
    const filled = fillFlightPlanTestData({ unitName: "ТЕСТОВА РОТА", reportDate: "2026-12-08", data: roster(), commanderByBlock: {} });
    const draft = { ...filled.data.blocks[0], workSector: "ОБРАНИЙ СЕКТОР" };
    const saved = updateEditorBlock(setEditorBlockPosition(filled.data, "a", "position-a"), "a", draft);
    const flights = { ...filled.flightPlanByBlock, a: { ...crewFlightData(filled.flightPlanByBlock.a), responsibility: "НЕАКТУАЛЬНЕ ОКРЕМЕ ЗНАЧЕННЯ" } };
    const result = projectFlightPlan({ ...filled, data: saved, flightPlanByBlock: flights });
    expect(result.rows.find((row) => row.crewId === "a")?.cells[4]).toBe("ОБРАНИЙ СЕКТОР");
    expect(result.rows.find((row) => row.crewId === "c")?.cells[4]).toBe("ОБРАНИЙ СЕКТОР");
    expect(result.rows.find((row) => row.crewId === "b")?.cells[4]).toBe("СЕКТОР Б");
  });

  it("round-trips the filled snapshot through the save queue and draft restore without losing selection or structured values", async () => {
    const filled = fillFlightPlanTestData({ unitName: "", reportDate: "2026-12-08", data: roster(), commanderByBlock: {} });
    filled.flightPlanByBlock.b.included = false;
    const payload: WorkspaceDraft = {
      version: 1, unitName: filled.unitName, reportDate: filled.reportDate,
      structureType: "company", authorizedStrength: 4, ...filled.data,
      commanderByBlock: filled.commanderByBlock, flightPlanByBlock: filled.flightPlanByBlock,
    };
    let stored = "";
    const queue = new WorkspaceSaveQueue(async (next) => { stored = next; });
    await queue.enqueue(JSON.stringify(payload));
    await queue.flush();
    const restored = restoreWorkspaceDraft(JSON.parse(stored))!;
    expect(restored.draft.flightPlanByBlock).toEqual(filled.flightPlanByBlock);
    expect(restored.draft.commanderByBlock).toEqual(filled.commanderByBlock);
    expect(restored.draft.flightPlanByBlock?.b.included).toBe(false);
    expect(restored.data.peopleBySlot["a:0"].callsign).toBe(filled.data.peopleBySlot["a:0"].callsign);
    expect(restored.data.blocks.find((block) => block.id === "a")?.workSector).toBe("СЕКТОР А");
  });

  it("does not replace a previously saved snapshot when the filled-draft write fails", async () => {
    const original = JSON.stringify({ unitName: "ЗБЕРЕГТИ ПОЧАТКОВЕ" });
    let stored = original;
    const save = vi.fn(async (payload: string) => {
      if (payload !== original) throw new Error("disk unavailable");
      stored = payload;
    });
    const queue = new WorkspaceSaveQueue(save);
    await queue.enqueue(original);
    await queue.flush();
    const backup = stored;
    const filled = fillFlightPlanTestData({ unitName: "", reportDate: "2026-12-08", data: roster(), commanderByBlock: {} });
    await expect(queue.enqueue(JSON.stringify(filled))).rejects.toThrow("disk unavailable");
    expect(stored).toBe(original);
    expect(backup).toBe(original);
  });
});
