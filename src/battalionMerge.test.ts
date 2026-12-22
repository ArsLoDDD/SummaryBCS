import { describe, expect, it } from "vitest";
import { planBattalionMerge } from "./battalionMerge";
import type { BcsEditorData } from "./bcsEditorData";
import { rosterConflict, rosterIndex } from "./rosterIdentity";
import {
  createBlock, emptyPerson, LOCATIONS, personKey, totalSlots, validateWorkspace, type BlockKind, type StructureBlock,
} from "./structure";

function child(id: string, name: string, battalionUnit?: string, kind: BlockKind = "department"): StructureBlock {
  return { ...createBlock(kind), id, name, battalionUnit };
}

function roster(...groups: [StructureBlock, ...string[]][]): BcsEditorData {
  const data: BcsEditorData = { blocks: [], peopleBySlot: {}, positions: [], positionByBlock: {} };
  for (const [block, ...names] of groups) {
    data.blocks.push({ ...block, slots: Math.max(names.length, block.slots) });
    names.forEach((fullName, index) => {
      data.peopleBySlot[personKey(block.id, index)] = fullName
        ? { ...emptyPerson(block.id), fullName, rank: "солдат", location: LOCATIONS[0] }
        : emptyPerson(block.id);
    });
  }
  return data;
}

describe("Оновлення батальйону без заміни карток", () => {
  it("matches the full normalized name, keeps local fields and skips absent or empty workbook values", () => {
    const local = roster(
      [child("a:1", "Група А", "staff"), "ТЕСТ Іван", "КАМ’ЯНКА-ЛІС Іван Петрович", ""],
      [child("b", "Група А", "guard"), "ТЕСТ Тарас"],
    );
    const card = local.peopleBySlot["a:1:1"];
    Object.assign(card, {
      positionIndex: "002", phone: "100", callsign: "Тест", position: "діловод", note: "місцева примітка",
      attendancePeriods: [{ id: "p", location: LOCATIONS[0], startDate: "2026-01-01" }],
      attendanceHistoryFrom: "2026-01-01", staffSince: "2025-12-31", territory: "Район А",
      serviceHistory: [{ id: "m", date: "2026-01-03", territory: "Район А", source: "manual" }],
    });
    const file = roster([child("b", "  ГРУПА   а  "), "кам'янка–ліс  іван ПЕТРОВИЧ", "ТЕСТ Олег"]);
    Object.assign(file.peopleBySlot["b:0"], {
      rank: "сержант", location: LOCATIONS[1], duties: "облік", position: "   ", note: "", attachedFrom: "Група",
      phone: "999", callsign: "Інший", positionIndex: "003", territory: "Район Б", staffSince: "2026-02-01",
      attendancePeriods: [], serviceHistory: [],
    });
    const before = structuredClone([local, file]);
    const first = planBattalionMerge(local, file, "staff");
    expect(first.rows.map((row) => row.kind)).toEqual(["updated", "added", "missing"]);
    expect(first.rows[2].name).toBe("ТЕСТ Іван");
    expect(first.touchedKeys).toEqual(["a:1:1", "a:1:2"]);
    expect(first.data.peopleBySlot["a:1:1"]).toEqual({
      ...card, rank: "сержант", location: LOCATIONS[1], duties: "облік", attachedFrom: "Група",
    });
    expect(first.data.peopleBySlot["a:1:2"].fullName).toBe("ТЕСТ Олег");
    expect(first.data.peopleBySlot["a:1:0"]).toBe(local.peopleBySlot["a:1:0"]);
    expect(first.data.peopleBySlot["b:0"]).toBe(local.peopleBySlot["b:0"]);
    expect([local, file]).toEqual(before);
    const again = planBattalionMerge(first.data, file, "staff");
    expect(again.rows.map((row) => row.kind)).toEqual(["unchanged", "unchanged", "missing"]);
    expect(again.data).toBe(first.data);
    expect(again.touchedKeys).toEqual(first.touchedKeys);
  });

  it("moves a local card and creates only the required children without importing operational position records", () => {
    const local = roster(
      [{ ...child("a", "Облік", "company1"), battalionStrength: 29, battalionDisabled: true }, "ПЕРШИЙ А", "ДРУГИЙ Б"],
    );
    local.positions.push({ id: "p", name: "Місце", bro: "", workSector: "" });
    local.positionByBlock.a = "p";
    local.peopleBySlot["a:1"].staffSince = "2025-05-03";
    const crew = { ...child("a", "ГРУПА", undefined, "crew"), positionName: "ІНШЕ", bro: "Б", workSector: "А", uavName: "В" };
    const file = roster([crew, "ДРУГИЙ Б", "ТРЕТІЙ В"], [child("empty", "Порожній"), ""]);
    file.positions.push({ id: "p", name: "ІНШЕ", bro: "Б", workSector: "А" });
    file.positionByBlock.a = "p";
    const preview = planBattalionMerge(local, file, "company1");
    expect(preview).toEqual(planBattalionMerge(local, file, "company1"));
    expect(preview.rows.map((row) => row.kind)).toEqual(["moved", "added", "missing"]);
    expect(preview.warnings).toHaveLength(1);
    const { data, touchedKeys } = preview;
    expect(data.blocks).toHaveLength(2);
    expect(data.blocks[0].slots).toBe(1);
    expect(data.blocks[1]).toMatchObject({
      kind: "crew", battalionUnit: "company1", battalionStrength: 29, battalionDisabled: true, slots: 2,
      positionName: "", bro: "", workSector: "", uavName: "",
    });
    expect(data.positions).toBe(local.positions);
    expect(data.positionByBlock).toBe(local.positionByBlock);
    expect(data.peopleBySlot["a:1"]).toBeUndefined();
    expect(data.peopleBySlot[touchedKeys[0]]).toEqual({ ...local.peopleBySlot["a:1"], blockId: data.blocks[1].id });
    expect(validateWorkspace("Тест", "2026-12-19", "battalion", 987, data.blocks)).toBe("");
    expect(planBattalionMerge(data, file, "company1").data).toBe(data);
  });

  it("keeps cross-parent records completely untouched until that exact person's transfer is confirmed", () => {
    const local = roster([child("a", "Облік", "staff"), "ПЕРШИЙ А", "ДРУГИЙ Б"]);
    const file = roster([child("a", "Облік"), "ПЕРШИЙ А", "ДРУГИЙ Б"]);
    file.peopleBySlot["a:0"].rank = "сержант";
    const blocked = planBattalionMerge(local, file, "guard");
    expect(blocked.rows.map((row) => row.kind)).toEqual(["conflict", "conflict"]);
    expect(blocked.touchedKeys).toEqual([]);
    expect(blocked.data).toBe(local);
    const approvals = new Set([blocked.rows[0].key]);
    expect(planBattalionMerge(local, file, "control", approvals).data).toBe(local);
    const result = planBattalionMerge(local, file, "guard", approvals);
    expect(result.rows.map((row) => row.kind)).toEqual(["moved", "conflict"]);
    expect(result.rows[0].key).toBe(blocked.rows[0].key);
    expect(result.touchedKeys).toHaveLength(1);
    expect(result.data.peopleBySlot[result.touchedKeys[0]].rank).toBe("сержант");
    expect(result.data.peopleBySlot["a:0"]).toBeUndefined();
    expect(result.data.peopleBySlot["a:1"]).toBe(local.peopleBySlot["a:1"]);
    expect(rosterConflict(result.data)).toBe("");
    expect(rosterIndex(result.data).byName.size).toBe(2);
  });

  it("keeps consolidated parents separate and matches singletons by type inside each parent", () => {
    const local = roster(
      [child("one", "Моя назва", "company1", "companyManagement"), "ПЕРШИЙ А"],
      [child("two", "Управління", "company2", "companyManagement"), "ДРУГИЙ Б"],
      [child("three", "Управління", "company3", "companyManagement"), "ТРЕТІЙ В"],
    );
    const file = roster(
      [child("two", "Управління", "company1", "companyManagement"), "ПЕРШИЙ А", "ЧЕТВЕРТИЙ Г"],
      [child("one", "Управління", "company2", "companyManagement"), "П'ЯТИЙ Д"],
      [child("e", "Порожній", "company3"), ""],
    );
    const preview = planBattalionMerge(local, file);
    expect(preview.rows.map((row) => row.kind)).toEqual(["unchanged", "added", "added", "missing"]);
    expect(preview.rows[3].name).toBe("ДРУГИЙ Б");
    expect(preview.rows[0].to).toContain("Моя назва");
    expect(preview.touchedKeys).toEqual(["one:0", "one:1", "two:1"]);
    expect(preview.data.blocks.map((block) => block.id)).toEqual(["one", "two", "three"]);
    expect(planBattalionMerge(preview.data, file).data).toBe(preview.data);
    expect(() => planBattalionMerge(local, file, "company1")).toThrow(/основний/);
  });

  it("distinguishes repeated captions by common names even when the next workbook reorders blocks", () => {
    const empty = roster([child("x", "Штаб", "staff", "independent")]);
    const a = child("a", "Відділення");
    const b = child("b", "Відділення");
    const first = planBattalionMerge(empty, roster([a, "ПЕРШИЙ А"], [b, "ДРУГИЙ Б"]), "staff");
    expect(first.data.blocks).toHaveLength(3);
    const next = planBattalionMerge(first.data, roster([a, "ДРУГИЙ Б"], [b, "ПЕРШИЙ А"]), "staff");
    expect(next.touchedKeys).toEqual([...first.touchedKeys].reverse());
    expect(next.data).toBe(first.data);
    expect(() => planBattalionMerge(first.data, roster([a, "ТРЕТІЙ В"]), "staff")).toThrow(/розрізнити/);
    expect(() => planBattalionMerge(first.data, roster([a, "ПЕРШИЙ А", "ДРУГИЙ Б"]), "staff")).toThrow(/Неоднозначний/);
  });

  it("fails closed on duplicate identities, unidentifiable cards, missing targets and malformed slot references", () => {
    const a = child("a", "Облік", "staff");
    const b = child("b", "Облік");
    const local = roster([a, "ТЕСТ Іван"]);
    const file = roster([b, "ТЕСТ Іван"]);
    expect(() => planBattalionMerge(local, file)).toThrow(/основний/);
    expect(() => planBattalionMerge(local, file, "other")).toThrow(/основний/);
    expect(() => planBattalionMerge(local, roster([b, ""]), "staff")).toThrow(/ПІБ/);
    expect(() => planBattalionMerge(local, roster([b, "ТЕСТ Іван", "тест  Іван"]), "staff")).toThrow(/Повтор ПІБ/);
    expect(() => planBattalionMerge(roster([a, "ТЕСТ Іван", "Тест Іван"]), file, "staff")).toThrow(/Повтор ПІБ/);
    const bad = roster([b, ""]);
    bad.peopleBySlot["b:0"].rank = "солдат";
    expect(() => planBattalionMerge(local, bad, "staff")).toThrow(/Вкажіть ПІБ/);
    bad.peopleBySlot["b:0"].blockId = "missing";
    expect(() => planBattalionMerge(local, bad, "staff")).toThrow(/місце картки/);
  });

  it("reserves partially edited local cards and rejects overflowing blocks", () => {
    const local = roster([child("a", "Облік", "staff"), "", ""]);
    local.peopleBySlot["a:0"].phone = "101";
    local.peopleBySlot["a:1"].positionIndex = "012";
    const file = roster([child("b", "Облік"), "ТЕСТ Іван"]);
    const { data, touchedKeys } = planBattalionMerge(local, file, "staff");
    expect(touchedKeys).toEqual(["a:2"]);
    expect(data.peopleBySlot["a:0"].phone).toBe("101");
    expect(data.peopleBySlot["a:1"].positionIndex).toBe("012");
    const full = roster([child("a", "Облік", "staff"), ...Array.from({ length: 2_000 }, (_, n) => "КАРТКА " + n)]);
    expect(() => planBattalionMerge(full, file, "staff")).toThrow(/2 000/);
  });

  it("exchanges people between full blocks at 20,000 slots, maintaining unique names, keys and previous local data", () => {
    const local = roster(...Array.from({ length: 10 }, (_, i): [StructureBlock, ...string[]] => [
      child("block" + i, "Облік " + i, "staff"),
      ...Array.from({ length: 2_000 }, (_, n) => "КАРТКА " + (i * 2_000 + n)),
    ]));
    local.peopleBySlot["block0:0"].territory = "Тест";
    const file = structuredClone(local);
    file.peopleBySlot["block0:0"].fullName = "КАРТКА 19999";
    file.peopleBySlot["block9:1999"].fullName = "КАРТКА 0";
    const result = planBattalionMerge(local, file);
    expect(result.rows.filter((row) => row.kind === "moved")).toHaveLength(2);
    expect(result.rows.filter((row) => row.kind === "unchanged")).toHaveLength(19_998);
    expect(new Set(result.touchedKeys).size).toBe(20_000);
    expect(totalSlots(result.data.blocks)).toBe(20_000);
    expect(result.data.peopleBySlot["block9:1999"].territory).toBe("Тест");
    expect(result.data.peopleBySlot["block0:0"].territory).toBeUndefined();
    expect(rosterIndex(result.data).byName.size).toBe(20_000);
    expect(() => planBattalionMerge(local, roster([child("x", "Інше"), "ТЕСТ Іван"]), "staff")).toThrow(/20 000/);
  }, 20_000);
});
