import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { assignEditorPerson, normalizeEditorData, type BcsEditorData } from "./bcsEditorData";
import { createBattalionChild, emptyPerson } from "./structure";
import BcsDataPanel from "./BcsDataPanel";
import { changeLocation, HousingLocationField, setHousing } from "./BcsLocationsPanel";

function fixture() {
  const groups = ["staff", "company1", "company2"].map((id) => ({
    ...createBattalionChild(id), id, battalionDisabled: id === "company2", slots: 4,
  }));
  const person = (blockId: string, fullName: string, location: string) => ({
    ...emptyPerson(blockId), fullName, location, rank: "солдат", housingLocation: "Береза",
  });
  return normalizeEditorData(groups, {
    "staff:0": person("staff", "ПЕРШИЙ", "ШТАБ"),
    "staff:1": person("staff", "ДРУГИЙ", "ВІДП"),
    "company1:0": person("company1", "ТРЕТІЙ", "ЛІК"),
    "company1:1": person("company1", "ЧЕТВЕРТИЙ", "ВІДР"),
    "company1:2": person("company1", "П’ЯТИЙ", "На позиції"),
    "company2:0": person("company2", "ВИМКНЕНИЙ", "ПУ"),
  });
}

function panel(data: BcsEditorData) {
  return renderToStaticMarkup(<BcsDataPanel data={data} activeTab="locations" structureType="battalion" battalionUnit="staff"
    commanderByBlock={{}} summary={{ main: [], functional: [], locations: [] }}
    onCommanderChange={() => undefined} onChange={() => undefined} onError={() => undefined} onAddBlock={() => undefined} />);
}

describe("Дані → Локації", () => {
  it("counts only named members from all included battalion units, independently of the current parent", () => {
    const html = panel(fixture());
    expect(html).toContain("Створити локацію");
    expect(html).toContain("Загалом <b>5</b> · На місці <b>1</b>");
    expect(html).not.toContain("ВИМКНЕНИЙ");
    for (const text of ["ПЕРШИЙ", "ТРЕТІЙ", "Відпустка", "Лікування", "Відрядження", "На позиції"]) {
      expect(html).toContain(text);
    }
  });

  it("moves, renames and clears memberships without deleting personnel or changing their day status", () => {
    const initial = fixture();
    const data = changeLocation(initial, "", "Ясен");
    const moved = setHousing(data, new Set(["staff:0", "company1:0"]), "Ясен");
    expect(panel(moved)).toContain("Загалом <b>3</b> · На місці <b>0</b>");
    const renamed = changeLocation(moved, "Береза", "Клен");
    expect(renamed.housingLocations).toEqual(["Клен", "Ясен"]);
    expect(renamed.peopleBySlot["company2:0"].housingLocation).toBe("Клен");
    const removed = setHousing(renamed, ["company1:0"]);
    expect(removed.peopleBySlot["company1:0"]).toMatchObject({ fullName: "ТРЕТІЙ", location: "ЛІК" });
    expect(removed.peopleBySlot["company1:0"].housingLocation).toBeUndefined();
    const deleted = changeLocation(removed, "Клен", "");
    expect(deleted.housingLocations).toEqual(["Ясен"]);
    expect(deleted.peopleBySlot["staff:0"].housingLocation).toBe("Ясен");
    expect(deleted.peopleBySlot["company2:0"].housingLocation).toBeUndefined();
    expect(Object.keys(deleted.peopleBySlot)).toEqual(Object.keys(initial.peopleBySlot));
    expect(initial.peopleBySlot["staff:0"].housingLocation).toBe("Береза");
  });

  it("uses the same field for clearing a location from a person's card", () => {
    const data = fixture();
    const markup = renderToStaticMarkup(<HousingLocationField value={data.peopleBySlot["staff:0"].housingLocation}
      locations={data.housingLocations} onChange={() => undefined} />);
    expect(markup).toContain('aria-label="Локація військовослужбовця"');
    expect(markup).toContain('title="Береза"');
    const cleared = assignEditorPerson(data, { blockId: "staff", index: 0 }, "staff",
      { ...data.peopleBySlot["staff:0"], housingLocation: undefined });
    expect(cleared.peopleBySlot["staff:0"].housingLocation).toBeUndefined();
    expect(panel(cleared)).toContain("Загалом <b>4</b> · На місці <b>0</b>");
  });
});

it("keeps approved display-only cards locally while leaving them out of housing and meal counts", () => {
  const data = fixture();
  data.peopleBySlot["staff:0"].excludeFromCounts = true;
  const markup = panel(data);
  expect(markup).toContain("Загалом <b>4</b> · На місці <b>0</b>");
  expect(markup).not.toContain("ПЕРШИЙ");
  expect(data.peopleBySlot["staff:0"].housingLocation).toBe("Береза");
});
