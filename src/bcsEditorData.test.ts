import { describe, expect, it } from "vitest";
import {
  addEditorPerson,
  clearEditorSlot,
  createEditorPosition,
  editorPositionInBro,
  editorPersonnelRows,
  isEditorKsp,
  moveEditorPerson,
  normalizeEditorData,
  removeEditorBlock,
  removeEditorPerson,
  removeEditorPosition,
  saveEditorPosition,
  setEditorBlockPosition,
  setEditorPositionKind,
  updateEditorBlock,
  updateEditorPerson,
} from "./bcsEditorData";
import { BLOCK_TYPES, CREW_STRIP_OPTIONS, createBlock, emptyPerson, peopleForExport, personKey, type PersonInput, type StructureBlock } from "./structure";

function block(id: string, patch: Partial<StructureBlock> = {}): StructureBlock {
  return { ...createBlock("crew"), id, name: id.toUpperCase(), ...patch };
}

function person(blockId: string, fullName: string, patch: Partial<PersonInput> = {}): PersonInput {
  return { ...emptyPerson(blockId), rank: "солдат", fullName, location: "ПУ", ...patch };
}

describe("BCS editor shared data", () => {
  it("keeps the five strip choices independent of linked positions and removes the field on kind change", () => {
    const list = ["119 обр ТрО", "115 обр ТрО", "105 обр ТрО", "4 прикз", "22 ОМБр"];
    const [clear, ...strips] = CREW_STRIP_OPTIONS;
    expect(clear).toEqual({ value: "", label: "Не вказано" });
    expect(strips).toEqual(list.map((value) => ({ value, label: value })));
    const a = block("a", { positionName: "TEST", crewStrip: list[0] });
    const b = block("b", { positionName: "TEST", crewStrip: list[1] });
    const data = normalizeEditorData([a, b], {});
    expect(data.positionByBlock.a).toBe(data.positionByBlock.b);
    const changed = updateEditorBlock(data, "a", { crewStrip: list[4] });
    expect(changed.blocks.map((crew) => crew.crewStrip)).toEqual([list[4], list[1]]);
    const cleared = updateEditorBlock(changed, "a", { crewStrip: clear.value });
    expect(cleared.blocks[0]).not.toHaveProperty("crewStrip");
    expect(cleared.blocks[1].crewStrip).toBe(list[1]);
    expect(cleared.positionByBlock).toEqual(changed.positionByBlock);
    expect(setEditorBlockPosition(changed, "a", null).blocks[0].crewStrip).toBe(list[4]);
    expect(updateEditorBlock(changed, "a", { kind: "department" }).blocks.find((b) => b.id === "a")!.crewStrip).toBeUndefined();
    expect(() => updateEditorBlock(changed, "a", { crewStrip: "Стороння смуга" })).toThrow("зі списку");
    expect(data.blocks[0].crewStrip).toBe(list[0]);
  });

  it("keeps readiness per crew, independent of status and a shared position, and clears it on request", () => {
    const data = normalizeEditorData([block("a", { positionName: "ТЕСТ" }), block("b", { positionName: "ТЕСТ" })], {});
    expect(data.positionByBlock.a).toBe(data.positionByBlock.b);
    expect(data.blocks[0]).not.toHaveProperty("readiness");
    const ready = updateEditorBlock(data, "a", { readiness: "БГ" });
    const assigned = updateEditorBlock(ready, "b", { readiness: "Не БГ" });
    const saved = normalizeEditorData(JSON.parse(JSON.stringify(assigned.blocks)), {}, assigned.positions, assigned.positionByBlock);
    expect(saved.blocks.map(({ readiness }) => readiness)).toEqual(["БГ", "Не БГ"]);
    expect(saved.blocks.map(({ status }) => status)).toEqual(data.blocks.map(({ status }) => status));
    const renamed = updateEditorBlock(saved, "a", { name: "нова назва", status: "Формується" });
    expect(renamed.blocks[0].readiness).toBe("БГ");
    expect(updateEditorBlock(renamed, "a", { readiness: undefined }).blocks[0]).not.toHaveProperty("readiness");
    expect(data.blocks.every((item) => item.readiness === undefined)).toBe(true);
  });

  it("removes invalid readiness and never reuses readiness after changing a crew into another block kind", () => {
    const data = normalizeEditorData([block("a", { readiness: "БГ" })], {});
    const asDepartment = updateEditorBlock(data, "a", { kind: "department" });
    expect(asDepartment.blocks[0]).not.toHaveProperty("readiness");
    expect(updateEditorBlock(asDepartment, "a", { kind: "crew" }).blocks[0]).not.toHaveProperty("readiness");
    expect(updateEditorBlock(asDepartment, "a", { kind: "crew", readiness: "Не БГ" }).blocks[0].readiness).toBe("Не БГ");
    expect(normalizeEditorData([block("a", { kind: "department", readiness: "БГ" })], {}).blocks[0]).not.toHaveProperty("readiness");
    expect(normalizeEditorData([block("a", { readiness: "?" as "БГ" })], {}).blocks[0]).not.toHaveProperty("readiness");
  });

  it("retains and clears the recorded parent unit independently of the current block", () => {
    const data = normalizeEditorData([
      block("a", { kind: "attached", slots: 1 }),
      block("b", { kind: "department", slots: 1 }),
    ], { "a:0": person("a", "ТЕСТ Ірина") });
    const edited = updateEditorPerson(data, "a", 0, { attachedFrom: "  Відділ Б  " });
    expect(edited.peopleBySlot["a:0"].attachedFrom).toBe("Відділ Б");
    const moved = moveEditorPerson(edited, "a", 0, "b");
    expect(moved.peopleBySlot["b:0"].attachedFrom).toBe("Відділ Б");
    expect(updateEditorPerson(moved, "b", 0, { attachedFrom: "" }).peopleBySlot["b:0"]).not.toHaveProperty("attachedFrom");
    expect(() => updateEditorPerson(moved, "b", 0, { attachedFrom: "А\nБ" })).toThrow(/одним рядком/u);
    expect(updateEditorPerson(moved, "b", 0, { attachedFrom: "А".repeat(250) }).peopleBySlot["b:0"].attachedFrom).toHaveLength(250);
    expect(() => updateEditorPerson(moved, "b", 0, { attachedFrom: "А".repeat(251) })).toThrow(/Звідки прикомандировано.*251.*250/u);
    expect(data.peopleBySlot["a:0"]).not.toHaveProperty("attachedFrom");
  });

  it("enumerates the roster once regardless of block count and retains hidden rows in nested IDs", () => {
    const blocks = Array.from({ length: 200 }, (_, index) => block("old:" + index, { slots: 1 }));
    const rows = Object.fromEntries(blocks.map(({ id }) => [personKey(id, 3), person(id, "ТЕСТ " + id)]));
    let passes = 0;
    const observed = new Proxy(rows, { ownKeys(target) { passes++; return Reflect.ownKeys(target); } });
    const data = normalizeEditorData(blocks, observed);
    expect(passes).toBe(1);
    expect(data.blocks.every((item) => item.slots === 4)).toBe(true);
    expect(data.peopleBySlot["old:153:3"].blockId).toBe("old:153");
    expect(blocks[0].slots).toBe(1);
  });

  it("recovers orphaned and malformed indices in the next available rows without allocating a huge table", () => {
    const blocks = [block("a"), block("spare", { kind: "unassigned", slots: 3 })];
    const data = normalizeEditorData(blocks, {
      "a:999999999": person("a", "ПЕРШИЙ"),
      "spare:0": person("spare", "ЗАЙНЯТО"),
      "spare:2": person("spare", "ЗАЙНЯТО"),
      "removed:0": person("removed", "ДРУГИЙ"),
      "removed:1": emptyPerson("removed"),
    });
    expect(data.blocks.map((item) => item.slots)).toEqual([1, 4]);
    expect(editorPersonnelRows(data).map((row) => row.person.fullName)).toEqual(["", "ЗАЙНЯТО", "ПЕРШИЙ", "ЗАЙНЯТО", "ДРУГИЙ"]);
    expect(data.peopleBySlot["spare:1"].blockId).toBe("spare");
    expect(normalizeEditorData(data.blocks, data.peopleBySlot)).toEqual(data);
    expect(blocks[1].slots).toBe(3);
  });
  it("does not reuse a partially filled card containing only the parent unit", () => {
    const empty = normalizeEditorData([block("a", { kind: "department", slots: 1 })], {});
    const edited = updateEditorPerson(empty, "a", 0, { attachedFrom: "Відділ Б" });
    expect(addEditorPerson(edited, "a").blocks[0].slots).toBe(2);
    const cleared = updateEditorPerson(edited, "a", 0, { attachedFrom: "  " });
    expect(addEditorPerson(cleared, "a").blocks[0].slots).toBe(1);
  });

  it("keeps position report facts through legacy crew edits, linking and normalization", () => {
    const position = { id: "reference", name: "ПОЗИЦІЯ", bro: "БРО 1", workSector: "ПІВНІЧ", mgrs: "36U TEST 12345 67890", locality: "Умовний район", outskirts: "Умовні околиці", inBro: true, isKsp: false, broScope: "broStrip" as const, broUnit: "3б 777 обр ТрО", responsibilityUnit: "770 Обр ТрО", interactionUnit: "770 обр ТрО" };
    const initial = normalizeEditorData([block("alpha"), block("beta")], {}, [position], { alpha: position.id, beta: position.id });
    const before = structuredClone(initial);
    const renamed = updateEditorBlock(initial, "alpha", { positionName: "нова назва", workSector: "схід" });
    expect(renamed.positions[0]).toEqual({ ...position, name: "НОВА НАЗВА", workSector: "СХІД" });
    expect(renamed.blocks.map((item) => item.positionName)).toEqual(["НОВА НАЗВА", "НОВА НАЗВА"]);
    const updatedByOldEditor = saveEditorPosition(renamed, { id: position.id, name: "ще новіше", bro: "БРО 2", workSector: "ЗАХІД" });
    expect(updatedByOldEditor.positions[0]).toMatchObject({ mgrs: position.mgrs, locality: position.locality, outskirts: position.outskirts, inBro: true, isKsp: false, broScope: "broStrip", broUnit: position.broUnit, responsibilityUnit: position.responsibilityUnit, interactionUnit: position.interactionUnit });
    expect(normalizeEditorData(updatedByOldEditor.blocks, {}, updatedByOldEditor.positions, updatedByOldEditor.positionByBlock)).toEqual(updatedByOldEditor);
    expect(initial).toEqual(before);
  });

  it("defaults KSP to BRO without changing legacy records or overriding explicit choices", () => {
    const base = { id: "reference", name: "КСП «Умовний»", bro: "", workSector: "" };
    expect(isEditorKsp(base)).toBe(true);
    expect(editorPositionInBro(base)).toBe(true);
    expect(editorPositionInBro({ ...base, inBro: false })).toBe(false);
    expect(isEditorKsp({ ...base, isKsp: false })).toBe(false);
    expect(editorPositionInBro({ ...base, isKsp: false })).toBe(false);
    expect(isEditorKsp({ ...base, name: "КСПИЧНИЙ" })).toBe(false);
    expect(editorPositionInBro({ ...base, name: "СОКІЛ" })).toBe(false);
    const data = normalizeEditorData([block("alpha")], {}, [base], {});
    expect(data.positions[0]).toEqual({ ...base, name: "КСП «УМОВНИЙ»" });
    const created = createEditorPosition();
    expect(editorPositionInBro(created)).toBe(false);
    expect(editorPositionInBro(setEditorPositionKind(created, true))).toBe(true);
    expect(editorPositionInBro(setEditorPositionKind({ ...created, inBro: false }, true))).toBe(false);
  });

  it("migrates legacy positions by the complete position/BRO/sector tuple without losing export data", () => {
    const blocks = [
      block("alpha", { positionName: "сокіл", bro: "бро 1", workSector: "північ" }),
      block("beta", { positionName: "СОКІЛ", bro: "БРО 1", workSector: "ПІВНІЧ" }),
      block("gamma", { positionName: "сокіл", bro: "бро 2", workSector: "північ" }),
      block("management", { kind: "companyManagement", name: "УПРАВЛІННЯ РОТИ", positionName: "" }),
    ];
    const people = { "alpha:0": person("alpha", "коваль іВАН") };
    const snapshot = structuredClone({ blocks, people });
    const data = normalizeEditorData(blocks, people);

    expect(data.positions).toHaveLength(2);
    expect(data.positionByBlock.alpha).toBe(data.positionByBlock.beta);
    expect(data.positionByBlock.gamma).not.toBe(data.positionByBlock.alpha);
    expect(data.blocks[3].name).toBe("Управління роти");
    expect(data.blocks[0]).toMatchObject({ positionName: "СОКІЛ", bro: "БРО 1", workSector: "ПІВНІЧ" });
    expect(peopleForExport(data.blocks, data.peopleBySlot)[0].fullName).toBe("КОВАЛЬ Іван");
    expect(normalizeEditorData(data.blocks, data.peopleBySlot, data.positions, data.positionByBlock)).toEqual(data);
    expect({ blocks, people }).toEqual(snapshot);
  });

  it("projects saved links authoritatively and repairs missing links from legacy block fields", () => {
    const data = normalizeEditorData([
      block("alpha", { positionName: "застаріле" }),
      block("beta", { positionName: "інша", bro: "бро 2" }),
    ], {}, [{ id: "position-1", name: "нове", bro: "бро 1", workSector: "схід" }], {
      alpha: "position-1", beta: "missing", deletedBlock: "position-1",
    });
    expect(data.blocks[0]).toMatchObject({ positionName: "НОВЕ", bro: "БРО 1", workSector: "СХІД" });
    expect(data.positionByBlock.deletedBlock).toBeUndefined();
    expect(data.positionByBlock.beta).not.toBe("missing");
    expect(data.positions.find((position) => position.id === data.positionByBlock.beta)?.name).toBe("ІНША");
  });

  it("synchronizes a position edited from either table and keeps unlinked blocks independent", () => {
    const initial = normalizeEditorData([
      block("alpha", { positionName: "сокіл", bro: "бро 1" }),
      block("beta", { positionName: "сокіл", bro: "бро 1" }),
    ], {});
    const snapshot = structuredClone(initial);
    const fromTable = updateEditorBlock(initial, "alpha", { positionName: "орел", workSector: "південь" });
    expect(fromTable.blocks.map((item) => item.positionName)).toEqual(["ОРЕЛ", "ОРЕЛ"]);
    expect(fromTable.blocks.map((item) => item.workSector)).toEqual(["ПІВДЕНЬ", "ПІВДЕНЬ"]);
    const position = fromTable.positions[0];
    const fromRegistry = saveEditorPosition(fromTable, { ...position, bro: "бро 3" });
    expect(fromRegistry.blocks.map((item) => item.bro)).toEqual(["БРО 3", "БРО 3"]);
    const detached = setEditorBlockPosition(fromRegistry, "beta", null);
    expect(detached.blocks[1]).toMatchObject({ positionName: "", bro: "", workSector: "" });
    const changed = saveEditorPosition(detached, { ...position, name: "яструб", bro: "бро 4" });
    expect(changed.blocks[0].positionName).toBe("ЯСТРУБ");
    expect(changed.blocks[1].positionName).toBe("");
    expect(initial).toEqual(snapshot);
  });

  it("attaches and removes positions without deleting people or leaving stale exported copies", () => {
    let data = normalizeEditorData([block("alpha"), block("beta")], { "alpha:0": person("alpha", "КОВАЛЬ Іван") });
    const position = { ...createEditorPosition(), name: "сокіл", bro: "бро", workSector: "схід" };
    data = saveEditorPosition(data, position);
    data = setEditorBlockPosition(data, "alpha", position.id);
    data = setEditorBlockPosition(data, "beta", position.id);
    expect(data.blocks.every((item) => item.positionName === "СОКІЛ")).toBe(true);
    const removed = removeEditorPosition(data, position.id);
    expect(removed.positions).toEqual([]);
    expect(removed.positionByBlock).toEqual({});
    expect(removed.blocks.every((item) => !item.positionName && !item.bro && !item.workSector)).toBe(true);
    expect(removed.peopleBySlot).toEqual(data.peopleBySlot);
    expect(() => setEditorBlockPosition(removed, "alpha", "missing")).toThrow("Позицію не знайдено");
  });

  it("does not link unrelated blocks when identical partial position names or BRO values are typed", () => {
    for (const patch of [{ positionName: "с" }, { bro: "бро 1" }]) {
      let data = normalizeEditorData([block("alpha"), block("beta")], {});
      data = updateEditorBlock(data, "alpha", patch);
      data = updateEditorBlock(data, "beta", patch);
      expect(data.positions).toHaveLength(2);
      expect(data.positionByBlock.alpha).not.toBe(data.positionByBlock.beta);
      const alpha = structuredClone(data.blocks[0]);
      data = updateEditorBlock(data, "beta", { positionName: "сокіл", bro: "бро 2", workSector: "схід" });
      expect(data.blocks[0]).toEqual(alpha);
      expect(data.blocks[1]).toMatchObject({ positionName: "СОКІЛ", bro: "БРО 2", workSector: "СХІД" });
      expect(data.positions).toHaveLength(2);
      data = setEditorBlockPosition(data, "beta", data.positionByBlock.alpha);
      data = updateEditorBlock(data, "beta", { positionName: "спільна позиція" });
      expect(data.blocks.map((item) => item.positionName)).toEqual(["СПІЛЬНА ПОЗИЦІЯ", "СПІЛЬНА ПОЗИЦІЯ"]);
    }
  });

  it("prevents hiding any populated tail row, including a row with only a note", () => {
    const data = normalizeEditorData([block("alpha", { slots: 3, crewActual: 9 })], {
      "alpha:0": person("alpha", "КОВАЛЬ Іван"),
      "alpha:2": { ...emptyPerson("alpha"), note: "Відомі лише ці дані" },
    });
    const snapshot = structuredClone(data);
    expect(() => updateEditorBlock(data, "alpha", { slots: 2 })).toThrow("Спочатку перемістіть або видаліть");
    expect(data).toEqual(snapshot);
    const cleared = updateEditorPerson(data, "alpha", 2, { note: "" });
    const smaller = updateEditorBlock(cleared, "alpha", { slots: 1 });
    expect(smaller.blocks[0]).toMatchObject({ slots: 1, crewActual: 9 });
    expect(Object.keys(smaller.peopleBySlot)).toEqual(["alpha:0"]);
  });

  it("moves people into the first truly empty target slot and compacts the source without overwriting", () => {
    const data = normalizeEditorData([block("alpha", { slots: 2 }), block("beta", { slots: 3, crewActual: 8 })], {
      "alpha:0": person("alpha", "КОВАЛЬ Іван"),
      "alpha:1": person("alpha", "ПЕТРЕНКО Петро"),
      "beta:0": { ...emptyPerson("beta"), note: "Слот зайнятий частковими даними" },
      "beta:2": person("beta", "ШЕВЧЕНКО Тарас"),
    });
    const snapshot = structuredClone(data);
    const moved = moveEditorPerson(data, "alpha", 0, "beta");
    expect(moved.blocks.map((item) => item.slots)).toEqual([1, 3]);
    expect(moved.peopleBySlot["alpha:0"].fullName).toBe("ПЕТРЕНКО Петро");
    expect(moved.peopleBySlot["alpha:1"]).toBeUndefined();
    expect(moved.peopleBySlot["beta:1"]).toMatchObject({ blockId: "beta", fullName: "КОВАЛЬ Іван" });
    expect(moved.peopleBySlot["beta:0"]).toEqual(data.peopleBySlot["beta:0"]);
    expect(moved.peopleBySlot["beta:2"]).toEqual(data.peopleBySlot["beta:2"]);
    expect(moved.blocks[1].crewActual).toBe(8);
    expect(peopleForExport(moved.blocks, moved.peopleBySlot).filter((item) => item.fullName)).toHaveLength(3);
    expect(data).toEqual(snapshot);
  });

  it("grows a full target and keeps one empty source row after moving its last person", () => {
    const initial = normalizeEditorData([block("alpha"), block("beta")], {
      "alpha:0": person("alpha", "КОВАЛЬ Іван"), "beta:0": person("beta", "ПЕТРЕНКО Петро"),
    });
    const moved = moveEditorPerson(initial, "alpha", 0, "beta");
    expect(moved.blocks.map((item) => item.slots)).toEqual([1, 2]);
    expect(moved.peopleBySlot["alpha:0"]).toBeUndefined();
    expect(moved.peopleBySlot["beta:1"].blockId).toBe("beta");
    expect(editorPersonnelRows(moved)[0].person).toEqual(emptyPerson("alpha"));
  });

  it("reuses empty slots, grows only when full, and removes people with contiguous keys", () => {
    const initial = normalizeEditorData([block("alpha", { slots: 3 })], {
      "alpha:0": person("alpha", "КОВАЛЬ Іван"), "alpha:2": person("alpha", "ПЕТРЕНКО Петро"),
    });
    expect(addEditorPerson(initial, "alpha").blocks[0].slots).toBe(3);
    const filled = updateEditorPerson(initial, "alpha", 1, { fullName: "шевченко тАРАС", blockId: "wrong" });
    expect(filled.peopleBySlot["alpha:1"]).toMatchObject({ fullName: "ШЕВЧЕНКО Тарас", blockId: "alpha" });
    expect(addEditorPerson(filled, "alpha").blocks[0].slots).toBe(4);
    const removed = removeEditorPerson(filled, "alpha", 1);
    expect(removed.blocks[0].slots).toBe(2);
    expect(removed.peopleBySlot["alpha:1"].fullName).toBe("ПЕТРЕНКО Петро");
    expect(removed.peopleBySlot["alpha:2"]).toBeUndefined();
  });

  it("recovers populated hidden rows and orphaned old-draft people into visible export slots", () => {
    const data = normalizeEditorData([block("alpha"), block("waiting", { kind: "unassigned" })], {
      "alpha:0": person("alpha", "КОВАЛЬ Іван"),
      "alpha:2": person("wrong-id", "ПЕТРЕНКО Петро"),
      "removed:with:colons:1": person("removed:with:colons", "ШЕВЧЕНКО Тарас"),
      "removed:2": emptyPerson("removed"),
    });
    expect(data.blocks.map((item) => item.slots)).toEqual([3, 1]);
    expect(data.peopleBySlot["alpha:2"].blockId).toBe("alpha");
    expect(data.peopleBySlot["waiting:0"]).toMatchObject({ blockId: "waiting", fullName: "ШЕВЧЕНКО Тарас" });
    expect(Object.keys(data.peopleBySlot)).not.toContain("removed:with:colons:1");
    expect(Object.keys(data.peopleBySlot)).not.toContain("removed:2");
    expect(peopleForExport(data.blocks, data.peopleBySlot).filter((item) => item.fullName)).toHaveLength(3);
    const noUnassigned = normalizeEditorData([block("alpha")], { "deleted:0": person("deleted", "КОВАЛЬ Іван") });
    expect(noUnassigned.blocks[1].kind).toBe("unassigned");
    expect(editorPersonnelRows(noUnassigned)[1].person.fullName).toBe("КОВАЛЬ Іван");
  });

  it("requires explicit personnel exclusion before block deletion and never resurrects excluded cards", () => {
    const initial = normalizeEditorData([block("alpha", { positionName: "сокіл" }), block("alpha-extra")], {
      "alpha:0": person("alpha", "КОВАЛЬ Іван"), "alpha-extra:0": person("alpha-extra", "ПЕТРЕНКО Петро"),
    });
    expect(() => removeEditorBlock(initial, "alpha")).toThrow(/переведіть або виключіть/u);
    const removed = removeEditorBlock(clearEditorSlot(initial, "alpha", 0), "alpha");
    expect(removed.blocks.map((item) => item.id)).toEqual(["alpha-extra"]);
    expect(removed.peopleBySlot).toEqual({ "alpha-extra:0": initial.peopleBySlot["alpha-extra:0"] });
    expect(removed.positionByBlock.alpha).toBeUndefined();
    expect(normalizeEditorData(removed.blocks, removed.peopleBySlot, removed.positions, removed.positionByBlock)).toEqual(removed);
  });

  it("restores BCS block order and places recovered orphan personnel in the final unassigned block", () => {
    const data = normalizeEditorData([
      block("temporary", { kind: "temporary" }),
      block("management", { kind: "companyManagement" }),
      block("alpha"),
    ], { "deleted:0": person("deleted", "КОВАЛЬ Іван") });
    expect(data.blocks.map((item) => item.kind)).toEqual(["crew", "companyManagement", "temporary", "unassigned"]);
    expect(editorPersonnelRows(data).at(-1)?.person.fullName).toBe("КОВАЛЬ Іван");
  });

  it.each(BLOCK_TYPES.filter(({ value }) => value !== "crew"))("prevents assigning a position to $value", ({ value }) => {
    const position = { id: "p", name: "ТЕСТ", bro: "БРО", workSector: "СЕКТОР" };
    const linked = { positionName: position.name, bro: position.bro, workSector: position.workSector };
    const empty = { positionName: "", bro: "", workSector: "" };
    const input = normalizeEditorData([block("a", { ...linked, kind: value }), block("c")], {}, [position], { a: "p", c: "p" });
    expect(input.positionByBlock).toEqual({ c: "p" });
    expect(input.blocks.find(({ id }) => id === "a")).toMatchObject(empty);
    expect(() => setEditorBlockPosition(input, "a", position.id)).toThrow("лише екіпажу");
    const edited = updateEditorBlock(input, "a", { ...linked, positionName: "ІНША" });
    expect(edited.positionByBlock).toEqual({ c: "p" });
    expect(edited.positions).toEqual([position]);
    expect(edited.blocks.find(({ id }) => id === "a")).toMatchObject(empty);
    expect(edited.blocks.find(({ id }) => id === "c")).toMatchObject(linked);
    const changed = saveEditorPosition(edited, { ...position, name: "НОВА" });
    expect(changed.blocks.find(({ id }) => id === "a")).toMatchObject(empty);
    expect(changed.blocks.find(({ id }) => id === "c")?.positionName).toBe("НОВА");
  });

  it("detaches only the converted crew from a shared position, even for a full-card update", () => {
    const data = normalizeEditorData([block("a", { positionName: "ТЕСТ" }), block("b", { positionName: "ТЕСТ" })], {});
    const next = updateEditorBlock(data, "a", { ...data.blocks[0], kind: "department", positionName: "", bro: "", workSector: "" });
    expect(next.positionByBlock).toEqual({ b: data.positionByBlock.b });
    expect(next.positions).toEqual(data.positions);
    expect(next.blocks.find(({ id }) => id === "b")?.positionName).toBe("ТЕСТ");
    expect(normalizeEditorData(next.blocks, next.peopleBySlot, next.positions, next.positionByBlock)).toEqual(next);
  });

  it("preserves people and directory records but requires a fresh assignment after switching back to crew", () => {
    const initial = normalizeEditorData([
      block("management", { kind: "companyManagement", name: "Управління роти" }),
      block("department", { kind: "department", name: "Відділення", slots: 3, positionName: "сокіл", status: "", uavType: "", crewActual: 0 }),
    ], { "department:0": person("department", "КОВАЛЬ Іван") });
    const crew = updateEditorBlock(initial, "department", { kind: "crew", name: "сокіл" });
    expect(crew.blocks[0]).toMatchObject({ id: "department", kind: "crew", name: "СОКІЛ", status: "Працюючий", uavType: "ФПВ", crewActual: 3 });
    expect(initial.positions[0].name).toBe("СОКІЛ");
    expect(crew.positionByBlock.department).toBeUndefined();
    expect(crew.blocks[0].positionName).toBe("");
    expect(crew.peopleBySlot).toEqual(initial.peopleBySlot);
    const assigned = setEditorBlockPosition(crew, "department", initial.positions[0].id);
    expect(assigned.blocks[0].positionName).toBe("СОКІЛ");
    const department = updateEditorBlock(assigned, "department", { kind: "department", name: "відділення БпАК" });
    expect(department.positionByBlock).toEqual({});
    expect(department.peopleBySlot).toEqual(initial.peopleBySlot);
    expect(department.positions).toEqual(initial.positions);
    expect(department.blocks[1]).toMatchObject({ name: "Відділення БпАК", status: "", uavType: "", uavName: "", crewActual: 0, positionName: "", bro: "", workSector: "" });
  });

  it("rejects invalid counts and prevents overflow when inserting or moving people", () => {
    const full = block("full", { slots: 2_000 });
    const people = Object.fromEntries(Array.from({ length: 2_000 }, (_, index) => [personKey(full.id, index), person(full.id, `ОСОБА ${index}`)]));
    const data = normalizeEditorData([block("alpha"), full], { ...people, "alpha:0": person("alpha", "КОВАЛЬ Іван") });
    for (const slots of [0, -1, 1.5, Number.NaN, 2_001]) {
      expect(() => updateEditorBlock(data, "alpha", { slots })).toThrow("від 1 до 2 000");
    }
    expect(() => addEditorPerson(data, "full")).toThrow("від 1 до 2 000");
    expect(() => moveEditorPerson(data, "alpha", 0, "full")).toThrow("2 000 місць");
    const atTotalLimit = normalizeEditorData(Array.from({ length: 10 }, (_, index) => block(`full-${index}`, { slots: 2_000 })), {});
    expect(() => updateEditorBlock(atTotalLimit, "full-0", { slots: 2_000 })).not.toThrow();
    const withExtra = { ...atTotalLimit, blocks: [...atTotalLimit.blocks, block("extra")] };
    expect(() => updateEditorBlock(withExtra, "extra", { slots: 2 })).toThrow("20 000");
  });
});
