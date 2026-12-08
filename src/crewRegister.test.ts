import { describe, expect, it } from "vitest";
import {
  CREW_FIELDS, CREW_FIELD_LABELS, crewExportError, crewExportName, displayCrewDate,
  restoreCrewDocument, tomorrowCrewDate, validCrewDate, type CrewDocument,
} from "./crewRegister";

const document: CrewDocument = {
  version: 1, reportDate: "2026-10-09", unitName: "Підрозділ А",
  rows: [{ id: "a", unit: "Підрозділ А", aircraft: "Засіб 1 (№ 42)", crew: "ЕКІПАЖ А",
    commander: "ТЕСТОВИЙ Іван", members: "ТЕСТОВИЙ Іван\nПРИКЛАД Петро\n" }],
};

describe("crew register administrative schema", () => {
  it("preserves every supported cell, line break, order and identifier", () => {
    const input = { ...document, rows: [document.rows[0], { ...document.rows[0], id: "b", crew: "Другий" }] };
    const restored = restoreCrewDocument(JSON.parse(JSON.stringify(input)));
    expect(restored).toEqual(input);
    expect(restored).not.toBe(input);
    expect(restored.rows.map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("keeps exactly the five editable administrative fields plus row identifier", () => {
    const input = { ...document, unknown: "ignored", rows: [{ ...document.rows[0], unknown: "ignored" }] };
    expect(restoreCrewDocument(input)).toEqual(document);
    expect(Object.keys(restoreCrewDocument(input).rows[0])).toEqual(["id", ...CREW_FIELDS]);
    expect(Object.values(CREW_FIELD_LABELS)).toEqual([
      "Підрозділ", "Тип БпАК (№ борта)", "Назва екіпажу", "Командир екіпажу", "Склад екіпажу",
    ]);
  });

  it.each([
    null, [], {}, { ...document, version: 2 }, { ...document, reportDate: "2026-02-30" },
    { ...document, rows: [null] }, { ...document, rows: [{ ...document.rows[0], members: 42 }] },
    { ...document, rows: [document.rows[0], document.rows[0]] },
    { ...document, rows: [{ ...document.rows[0], id: "" }] },
  ])("rejects malformed data without repairing or dropping rows: %j", (input) => {
    expect(() => restoreCrewDocument(input)).toThrow();
  });

  it("allows unfinished administrative cells to survive autosave", () => {
    const input = { ...document, rows: [{ ...document.rows[0], crew: "", commander: "", members: "" }] };
    expect(restoreCrewDocument(input)).toEqual(input);
  });
});

describe("crew register dates and export", () => {
  it("uses tomorrow in local calendar across month/year boundaries", () => {
    expect(tomorrowCrewDate(new Date(2026, 11, 31, 22))).toBe("2027-01-01");
    expect(tomorrowCrewDate(new Date(2028, 1, 28, 22))).toBe("2028-02-29");
  });

  it("checks real calendar dates including leap centuries", () => {
    expect(validCrewDate("2000-02-29")).toBe(true);
    expect(validCrewDate("2100-02-29")).toBe(false);
    expect(validCrewDate("2026-04-31")).toBe(false);
    expect(validCrewDate("2026-13-01")).toBe(false);
    expect(validCrewDate("2026-1-1")).toBe(false);
    expect(validCrewDate("2201-01-01")).toBe(false);
    expect(displayCrewDate("2026-10-09")).toBe("09.10.2026");
  });

  it("exports selected date with a safe file name and rejects an empty document", () => {
    expect(crewExportName({ ...document, unitName: "Підрозділ / А:*" })).toBe("Підрозділ   А 09.10.2026.xlsx");
    expect(crewExportError(document)).toBe("");
    expect(crewExportError({ ...document, rows: [] })).toContain("Додайте");
    expect(crewExportError({ ...document, reportDate: "" })).toContain("дату");
    expect(crewExportError({ ...document, rows: [{ ...document.rows[0], unit: "" }, { ...document.rows[0], id: "b", crew: "" }] })).toContain("1, 2");
  });
});
