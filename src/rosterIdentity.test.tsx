import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import BlockRoster, { assignmentChoices } from "./BlockRoster";
import { assignEditorPerson, clearEditorSlot, editorPersonnelRows, moveEditorPerson, normalizeEditorData, updateEditorBlock, updateEditorPerson } from "./bcsEditorData";
import { rosterConflict, rosterIndex, rosterNameKey } from "./rosterIdentity";
import { createBlock, createDefaultCompanyBlocks, emptyPerson, personHasAnyData } from "./structure";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { DEFAULT_BATTALION_HEADING } from "./bcsSettings";

function fixture() {
  const groups = [
    { ...createBlock("companyManagement"), id: "m" },
    { ...createBlock("crew"), name: "А", id: "a", slots: 2 },
    { ...createBlock("crew"), name: "Б", id: "a:b" },
  ];
  const card = { ...emptyPerson("a"), rank: "солдат", location: "ПУ", fullName: "ДЕМ’ЯНЕНКО Анна-Марія",
    callsign: "Картка", phone: "123", note: "Примітка", attachedFrom: "Відділ",
    attendancePeriods: [{ id: "one", location: "ПУ", startDate: "2026-12-01" }] };
  return normalizeEditorData(groups, {
    "a:0": card,
    "a:1": { ...emptyPerson("a"), fullName: "ІНШИЙ Іван" },
    "a:b:0": { ...emptyPerson("a:b"), fullName: "ТРЕТЯ Ірина" },
  });
}

describe("exclusive personnel assignments", () => {
  it("starts without any example people, crews or prefilled unit heading", () => {
    const empty = normalizeEditorData(createDefaultCompanyBlocks(), {});
    expect(empty.blocks.map(({ kind }) => kind)).toEqual(["companyManagement"]);
    expect(empty.peopleBySlot).toEqual({});
    expect(empty.positions).toEqual([]);
    expect(DEFAULT_BATTALION_HEADING).toBe("");
    expect(assignmentChoices(empty.blocks).map(({ label }) => label)).toEqual(["Управління роти"]);
  });

  it("moves a single complete card to management, another full group and back, even with nested block IDs", () => {
    const original = fixture();
    const card = original.peopleBySlot["a:0"];
    let data = original;
    for (const [source, index, target, targetIndex] of [["a", 0, "m", 0], ["m", 0, "a:b", 1], ["a:b", 1, "a", 1]] as const) {
      data = assignEditorPerson(data, { blockId: source, index }, target, data.peopleBySlot[`${source}:${index}`]);
      expect(data.peopleBySlot[`${target}:${targetIndex}`]).toEqual({ ...card, blockId: target });
      expect(data.peopleBySlot["a:b:0"]).toEqual(original.peopleBySlot["a:b:0"]);
      expect(data.peopleBySlot["a:0"].fullName).toBe("ІНШИЙ Іван");
      expect(Object.values(data.peopleBySlot).filter(personHasAnyData)).toHaveLength(3);
      expect(rosterConflict(data)).toBe("");
      expect(data.blocks).toHaveLength(3);
    }
    expect(original.peopleBySlot["a:0"]).toEqual(card);
    const restored = restoreWorkspaceDraft({ ...data, version: 1, unitName: "", reportDate: "2026-12-13", authorizedStrength: 3, structureType: "company" });
    expect(restored?.data.peopleBySlot).toEqual(data.peopleBySlot);
  });

  it("excludes only the named person, preserves the vacant slot and reuses it", () => {
    const data = fixture();
    const next = clearEditorSlot(data, "a", 0);
    expect(next.blocks).toEqual(data.blocks);
    expect(next.peopleBySlot["a:0"]).toBeUndefined();
    expect(next.peopleBySlot["a:1"]).toEqual(data.peopleBySlot["a:1"]);
    expect(next.peopleBySlot["a:b:0"]).toEqual(data.peopleBySlot["a:b:0"]);
    expect(assignEditorPerson(next, null, "a", data.peopleBySlot["a:0"])).toEqual(data);
    expect(() => assignEditorPerson(data, { blockId: "a", index: 0 }, "", data.peopleBySlot["a:0"])).toThrow();
  });

  it("rejects equivalent full names in the same and other units and preserves old conflicts for correction", () => {
    const data = fixture();
    const name = " демʼяненко\u00a0 АННА‑МАРІЯ ";
    expect(rosterNameKey(name)).toEqual(rosterNameKey(data.peopleBySlot["a:0"].fullName));
    expect(() => updateEditorPerson(data, "a", 1, { fullName: name })).toThrow(/уже є/u);
    expect(() => assignEditorPerson(data, null, "m", { ...emptyPerson("m"), fullName: name })).toThrow(/уже є/u);
    expect(() => updateEditorPerson(data, "m", 0, { fullName: "Дем’яненко Інна" })).not.toThrow();
    const old = normalizeEditorData(data.blocks, { ...data.peopleBySlot, "m:0": { ...emptyPerson("m"), fullName: name } });
    expect(rosterIndex(old).duplicates).toEqual(new Set(["a:0", "m:0"]));
    expect(rosterConflict(old)).toMatch(/А.*Управління роти/u);
    expect(rosterConflict(clearEditorSlot(old, "m", 0))).toBe("");
    expect(rosterConflict(updateEditorPerson(old, "m", 0, { fullName: "Інша Олена" }))).toBe("");
  });

  it("protects metadata-only rows and never drops nested IDs on shrink", () => {
    const data = fixture();
    const partial = updateEditorPerson(data, "m", 0, { attendanceHistoryFrom: "2026-12-01" });
    const moved = moveEditorPerson(partial, "a", 0, "m");
    expect(moved.peopleBySlot["m:0"].attendanceHistoryFrom).toBe("2026-12-01");
    expect(moved.peopleBySlot["m:1"].fullName).toBe(data.peopleBySlot["a:0"].fullName);
    const reduced = updateEditorBlock(clearEditorSlot(data, "a", 1), "a", { slots: 1 });
    expect(reduced.peopleBySlot["a:b:0"]).toEqual(data.peopleBySlot["a:b:0"]);
  });

  it("allows only transfers out of legacy recovery groups until the old record is resolved", () => {
    const data = fixture();
    const legacy = normalizeEditorData(data.blocks, { ...data.peopleBySlot, "missing:0": { ...emptyPerson("missing"), fullName: "ЧЕТВЕРТА Анна" } });
    const recovered = legacy.blocks.find((block) => block.kind === "unassigned")!;
    expect(assignmentChoices(legacy.blocks).map(({ value }) => value)).not.toContain(recovered.id);
    expect(() => moveEditorPerson(legacy, "a", 0, recovered.id)).toThrow();
    expect(() => assignEditorPerson(legacy, null, recovered.id, data.peopleBySlot["a:0"])).toThrow();
    expect(() => updateEditorBlock(data, "a", { kind: "unassigned" })).toThrow();
    expect(rosterConflict(legacy)).toContain("без чинного підрозділу");
    expect(rosterConflict(moveEditorPerson(legacy, recovered.id, 0, "m"))).toBe("");
  });

  it("shows members in the unit card with explicit transfer and exclusion actions", () => {
    const data = fixture();
    const block = data.blocks.find((item) => item.id === "a")!;
    const markup = renderToStaticMarkup(<BlockRoster block={block} blocks={data.blocks} rows={editorPersonnelRows(data)}
      onEdit={() => undefined} onMove={() => undefined} onTransfer={() => undefined} onExclude={() => undefined} />);
    expect(markup).toContain("Додати зі списку");
    expect(markup).toContain("Перемістити ІНШИЙ Іван");
    expect(markup).toContain("Виключити ІНШИЙ Іван");
    expect(markup).not.toContain("ТРЕТЯ Ірина");
    expect(markup).not.toContain("Не розподілені");
  });
});
