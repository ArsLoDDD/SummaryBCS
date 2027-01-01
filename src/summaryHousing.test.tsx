import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ImportPreview, UnitPreview } from "./model";
import { addHousing, housingBoard, moveResident, readHousingDraft, removeEmptyHousing } from "./summaryHousing";
import SummaryHousing from "./SummaryHousingWorkspace";

const date = "01.01.2027";
function sample(): ImportPreview {
  const unit = (name: string, locations: string[], people: NonNullable<UnitPreview["housing"]>["people"]): UnitPreview =>
    ({ unitName: name, id: name + "-v1", path: name, fileName: name, date, rowCount: people.length,
      personnelCount: people.length, authorizedStrength: 8, housing: { locations, people } });
  return { date, totalRows: 4, totalPersonnel: 4, units: [
    unit("А", ["  Дім   А ", "Дім Б"], [
      { id: "p1", fullName: "ПРИКЛАД Іван", status: "ПУ", housingLocation: "" },
      { id: "p2", fullName: "ПРИКЛАД Юлія", status: "ВІДП", housingLocation: "Дім Б" },
    ]),
    unit("Б", ["дім б"], [
      { id: "p3", fullName: "МАКЕТ Олена", status: "ПУ", housingLocation: "дім б" },
      { id: "p4", fullName: "ТЕСТ Петро", status: "ЛІК", housingLocation: "" },
    ]),
  ] };
}

const draft = readHousingDraft(null);

describe("summary housing", () => {
  it("merges equivalent names, includes empty locations, and counts only assigned present members", () => {
    const board = housingBoard(sample(), draft);
    expect(board.request).toBeUndefined();
    expect(board.groups.map((g) => [g.name, g.people.length, g.present])).toEqual([
      ["", 2, 0], ["Дім А", 0, 0], ["Дім Б", 2, 1],
    ]);
    expect(board.groups[2].people.map((p) => p.away)).toEqual(["Відпустка", ""]);
    expect(board.assigned).toBe(2);
    expect(board.present).toBe(1);
  });

  it("moves people without changing source, daily status or counting them twice, and can undo a change", () => {
    const preview = sample();
    const person = housingBoard(preview, draft).unassigned.people[1];
    const saved = moveResident(draft, date, person, "Дім А");
    const first = housingBoard(preview, saved);
    expect(first.groups[1].people[0].away).toBe("Лікування");
    expect(first.present).toBe(1);
    expect(first.assigned).toBe(3);
    const moved = moveResident(saved, date, first.groups[1].people[0], "дім б");
    const second = housingBoard(preview, moved);
    expect(second.groups.map((group) => group.people.length)).toEqual([1, 0, 3]);
    expect(second.request).toEqual({ locations: [], changes: [{ unitId: "Б-v1", personId: "p4", housingLocation: "Дім Б" }] });
    const undo = moveResident(moved, date, second.groups[2].people[2], "");
    expect(undo).toEqual(draft);
    expect(preview).toEqual(sample());
  });

  it("round-trips explicit unassignment through a fresh version, updated daily status and unit order", () => {
    const preview = sample();
    const person = housingBoard(preview, draft).groups[2].people[0];
    const saved = readHousingDraft(JSON.stringify(moveResident(draft, date, person, "")));
    preview.units[0].id = "А-v2";
    preview.units[0].housing!.people[1].status = "ЛІК";
    preview.units.reverse();
    const board = housingBoard(preview, saved);
    expect(board.request?.changes).toEqual([{ unitId: "А-v2", personId: "p2", housingLocation: "" }]);
    expect(board.unassigned.people.at(-1)?.away).toBe("Лікування");
    expect(board.unassigned.people).toHaveLength(3);
  });

  it("does not leak changes to another day, unit or person, or override a revised source placement", () => {
    const preview = sample();
    const person = housingBoard(preview, draft).unassigned.people[0];
    const saved = moveResident(draft, date, person, "Дім Б");
    expect(housingBoard({ ...preview, date: "02.01.2027" }, saved).request).toBeUndefined();
    const other = sample();
    other.units[0].unitName = "В";
    expect(housingBoard(other, saved).request).toBeUndefined();
    const renamed = sample();
    renamed.units[0].housing!.people[0].id = "p5";
    expect(housingBoard(renamed, saved).request).toBeUndefined();
    preview.units[0].housing!.people[0].housingLocation = "Дім А";
    const board = housingBoard(preview, saved);
    expect(board.request).toBeUndefined();
    expect(board.superseded).toBe(1);
    expect(board.groups[1].people[0].personId).toBe("p1");
  });

  it("supports new locations, empty location removal, and preserving a destination from a removed source", () => {
    const preview = sample();
    const local = addHousing(draft, preview, "Дім  В");
    const group = housingBoard(preview, local).groups.at(-1)!;
    expect(group).toMatchObject({ name: "Дім В", local: true, people: [] });
    expect(removeEmptyHousing(local, preview, group)).toEqual(draft);
    const person = housingBoard(preview, draft).unassigned.people[0];
    const filled = moveResident(local, date, person, group.name);
    const board = housingBoard(preview, filled);
    expect(board.request?.locations).toEqual(["Дім В"]);
    expect(removeEmptyHousing(filled, preview, board.groups.at(-1)!)).toEqual(filled);
    expect(housingBoard({ ...preview, date: "02.01.2027" }, filled).request).toBeUndefined();
    const fromOther = moveResident(draft, date, person, "Дім Б");
    preview.units.pop();
    preview.units[0].housing = { locations: [], people: preview.units[0].housing!.people.slice(0, 1) };
    expect(housingBoard(preview, fromOther).request?.locations).toEqual(["Дім Б"]);
  });

  it("blocks malformed saved housing instead of replacing it with an empty draft", () => {
    expect(() => readHousingDraft("{}")).toThrow();
    expect(() => readHousingDraft(JSON.stringify({ ...draft, moves: [null] }))).toThrow();
    expect(() => readHousingDraft(JSON.stringify({ ...draft, locations: [{ date, units: ["А"], name: "" }] }))).toThrow();
  });

  it("renders a searchable scheme with one control per resident and no ranks or hidden file paths", () => {
    const preview = sample();
    const markup = renderToStaticMarkup(<SummaryHousing preview={preview} draft={draft} board={housingBoard(preview, draft)}
      onUpdate={() => {}} onAddFiles={() => {}} exportButton={null} busy={false} saving={false} saveFailed={false}
      draggingFiles={false} needsSettings={false} />);
    expect(markup).toContain("Без локації");
    expect(markup).toContain("Розподілено <b>2 з 4</b>");
    expect(markup).toContain("Відпустка");
    expect(markup).toContain("Лікування");
    expect(markup).toContain("Пошук людей і локацій");
    expect(markup.match(/Змінити локацію для/g)).toHaveLength(4);
    expect(markup).not.toContain("А-v1");
  });
});
