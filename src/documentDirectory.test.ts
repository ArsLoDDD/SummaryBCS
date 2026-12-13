import { describe, expect, it } from "vitest";
import { createEditorPosition, type BcsEditorData } from "./bcsEditorData";
import { crewStrips, documentDirectory, groupDisplay, positionFields } from "./documentDirectory";
import { fillDocumentText, missingFields, restoreDocumentFill } from "./documentTextFields";
import { createBlock, emptyPerson, personKey } from "./structure";

function example(): BcsEditorData {
  const groups = [
    { ...createBlock("crew"), id: "a", name: "  Група\n10 ", slots: 2 },
    { ...createBlock("department"), id: "b", name: "Канцелярія" },
    { ...createBlock("crew"), id: "c", name: "Група 2" },
    { ...createBlock("crew"), id: "d", name: " \t\u0085" },
  ];
  const sample = { ...emptyPerson("a"), fullName: " ЇЖАК\r\n Олена  ", rank: "  Ранг\t1 ",
    position: "Старший\nфахівець", phone: "private", note: "private" };
  return {
    blocks: groups,
    positions: [
      { ...createEditorPosition(), id: "p1", name: "Явір" },
      { ...createEditorPosition(), id: "p2", name: " Дуб\u00a0  1 " },
      { ...createEditorPosition(), id: "p3", name: "\n" },
    ],
    positionByBlock: { a: "p1" },
    peopleBySlot: {
      [personKey("a", 0)]: sample,
      [personKey("a", 1)]: { ...sample, fullName: "   " },
      [personKey("b", 0)]: { ...emptyPerson("b"), fullName: "ІСКРА Марія" },
      [personKey("c", 0)]: { ...sample, blockId: "c" },
    },
  };
}

describe("document directory", () => {
  it("offers distinct crew strips from the linked record or crew, without collecting unrelated rows", () => {
    const data = example();
    data.positions[0].workSector = " Відділ   2 ";
    data.positions[1].workSector = "Інше";
    data.blocks[0].workSector = "Застаріла назва";
    data.blocks[1].workSector = "Служба";
    data.blocks[2].workSector = "ВІДДІЛ 2";
    data.blocks[3].workSector = "Відділ 10";
    const before = structuredClone(data);
    const { rows, byCrew } = crewStrips(data);
    expect(rows.map(({ name }) => name)).toEqual(["Відділ 2", "Відділ 10"]);
    expect(byCrew.get("a")).toBe("Відділ 2");
    expect(byCrew.get("b")).toBeUndefined();
    expect(byCrew.get("c")).toBe("ВІДДІЛ 2");
    expect(data).toEqual(before);
    expect(crewStrips().rows).toEqual([]);
  });
  it("handles unavailable or empty data", () => {
    const empty = { crews: [], positions: [], people: [] };
    expect(documentDirectory()).toEqual(empty);
    expect(documentDirectory({ blocks: [], positions: [], peopleBySlot: {}, positionByBlock: {} })).toEqual(empty);
  });
  it("projects only visible single-line fields and keeps numeric and Ukrainian alphabetic order", () => {
    const result = documentDirectory(example());
    expect(result.crews).toEqual([{ id: "c", name: "Група 2" }, { id: "a", name: "Група 10" }]);
    expect(result.positions).toEqual([{ id: "p2", name: "Дуб 1" }, { id: "p1", name: "Явір" }]);
    expect(result.people).toEqual([
      { id: personKey("b", 0), name: "ІСКРА Марія", job: "", rank: "" },
      { id: personKey("a", 0), name: "ЇЖАК Олена", rank: "Ранг 1", job: "Старший фахівець" },
      { id: personKey("c", 0), name: "ЇЖАК Олена", rank: "Ранг 1", job: "Старший фахівець" },
    ]);
  });
  it("does not reorder or mutate the source when a display entry changes", () => {
    const data = example();
    const before = structuredClone(data);
    const result = documentDirectory(data);
    result.people[0].name = "Інше ім’я";
    result.positions[0].name = "";
    result.crews[0].name = "";
    expect(data).toEqual(before);
  });
});

it("keeps only the linked display values, in directory slot order", () => {
  const data = example();
  data.positions[0].locality = "Місто";
  data.positions[0].mgrs = " ТЕСТ-01 ";
  const copy = groupDisplay(data, "a");
  expect(copy).toEqual({
    people: [{ id: personKey("a", 0), name: "ЇЖАК Олена", rank: "Ранг 1", job: "Старший фахівець" }],
    position: { id: "p1", name: "Явір" }, locality: "Місто", coordinates: "ТЕСТ-01",
  });
  data.positions[0].name = "Змінено";
  expect(copy.position?.name).toBe("Явір");
  data.positionByBlock.a = "missing";
  expect(groupDisplay(data, "a").position).toBeUndefined();
  expect(groupDisplay(data, "b").people).toEqual([]);
});

it("refreshes linked display values, keeps explicit edits local and clears stale values", () => {
  const data = example();
  Object.assign(data.positions[0], { locality: "Місто А", mgrs: "ТЕСТ-01" });
  Object.assign(data.positions[1], { locality: "Місто Б", mgrs: "ТЕСТ-02" });
  const pattern = "{{Позиція}} · {{Населений пункт}} · {{Координати}}";
  const first = fillDocumentText({ pattern, ...groupDisplay(data, "a") }, 400);
  expect(first.text).toBe("Явір · Місто А · ТЕСТ-01");
  const manual = fillDocumentText({ ...first.fill!, coordinates: "Вручну" }, 400);
  expect(restoreDocumentFill(manual.fill, manual.text, 400).coordinates).toBe("Вручну");
  expect(data.positions[0].mgrs).toBe("ТЕСТ-01");
  const replacement = fillDocumentText({
    ...manual.fill!, position: documentDirectory(data).positions[0], ...positionFields(data.positions[1]),
  }, 400);
  expect(replacement.text).toBe("Дуб 1 · Місто Б · ТЕСТ-02");
  for (const source of [groupDisplay(data, "c"), groupDisplay(data, "missing"), positionFields()]) {
    const cleared = fillDocumentText({ ...replacement.fill!, ...source }, 400);
    expect(cleared.text).not.toContain("Місто Б");
    expect(cleared.text).not.toContain("ТЕСТ-02");
    expect(missingFields(cleared.fill!)).toContain("Координати");
  }
  expect(fillDocumentText({ pattern: "{{Позиція}}", ...groupDisplay(data, "a") }, 400).fill)
    .not.toHaveProperty("coordinates");
});
