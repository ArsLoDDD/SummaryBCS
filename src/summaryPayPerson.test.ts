import { describe, expect, it } from "vitest";
import { reportPersonForMonth, validateReportPerson } from "./summaryPayPerson";

const month = "2026-12";
const sanction = { order: "Догана № 003 від 05.12.2026", unit: "Група А" };
const detail = { taxId: "0000043210", sanctions: { [month]: sanction } };

describe("Summary report person", () => {
  it("uses text IDs and removes empty optional fields", () => {
    expect(validateReportPerson({ taxId: " 0000043210 ", sanctions: {} })).toEqual({ taxId: "0000043210" });
    expect(reportPersonForMonth(undefined, month, "  ")).toEqual({});
    expect(reportPersonForMonth(undefined, month, "0000043210", sanction)).toEqual(detail);
    expect(validateReportPerson(detail)).toEqual(detail);
  });

  it("updates only the selected month, including removal, without modifying the previous version", () => {
    const next = { order: "Догана № 001 від 01.01.2027", unit: "Група Б" };
    const combined = reportPersonForMonth(detail, "2027-01", "00123", next);
    expect(combined).toEqual({ taxId: "00123", sanctions: { [month]: sanction, "2027-01": next } });
    expect(reportPersonForMonth(combined, month, "")).toEqual({ sanctions: { "2027-01": next } });
    expect(reportPersonForMonth(detail, month, detail.taxId)).toEqual({ taxId: detail.taxId });
    expect(detail.sanctions).toEqual({ [month]: sanction });
    expect(combined.sanctions?.[month]).toEqual(sanction);
  });

  it("supports closed or one-sided intervals and rejects impossible days, wrong months and reversed dates", () => {
    const validate = (from?: string, through?: string, key = "2028-02") =>
      validateReportPerson({ sanctions: { [key]: { ...sanction, from, through } } });
    expect(validate("2028-02-29", "2028-02-29").sanctions?.["2028-02"]?.through).toBe("2028-02-29");
    expect(validate(undefined, "2028-02-01").sanctions?.["2028-02"]?.from).toBeUndefined();
    expect(validate("2028-02-16").sanctions?.["2028-02"]?.through).toBeUndefined();
    expect(() => validate("2026-02-29", undefined, "2026-02")).toThrow();
    expect(() => validate("2026-09-01", "2026-09-31", "2026-09")).toThrow();
    expect(() => validate("2028-02-13", "2028-02-12")).toThrow();
    expect(() => validate("2028-01-31", "2028-02-01")).toThrow();
    expect(() => validate("2028-02-29", "2028-03-01")).toThrow();
    expect(() => validate("2028-02-2")).toThrow();
    expect(() => validate("")).toThrow();
  });

  it("keeps monthly attachment independent from other months and sanctions", () => {
    const marked = reportPersonForMonth(detail, month, detail.taxId, sanction, true);
    expect(marked).toEqual({ ...detail, attachedMonths: [month] });
    const next = reportPersonForMonth(marked, "2027-01", detail.taxId, undefined, true);
    expect(next.attachedMonths).toEqual([month, "2027-01"]);
    expect(reportPersonForMonth(next, month, detail.taxId, undefined, false))
      .toEqual({ taxId: detail.taxId, attachedMonths: ["2027-01"] });
    expect(reportPersonForMonth(marked, month, detail.taxId, sanction)).toEqual(marked);
    expect(reportPersonForMonth(marked, month, detail.taxId, sanction, false)).toEqual(detail);
    expect(validateReportPerson({ attachedMonths: [] })).toEqual({});
    for (const attachedMonths of [false, "2026-12", ["2026-13"], ["2026-00"], [month, month], [12]]) {
      expect(() => validateReportPerson({ attachedMonths })).toThrow();
    }
  });

  it("rejects unexpected fields, malformed months, empty decisions and non-printable or excessive contents", () => {
    const badCell = "x".repeat(32768);
    for (const raw of [null, [], "1", { ...detail, days: {} }, { taxId: 123 }, { taxId: "abc\t" },
      { taxId: badCell }, { sanctions: [] }, { sanctions: null }, { sanctions: { "2026-00": sanction } },
      ...[undefined, [], {}, { order: "", unit: "a" }, { ...sanction, order: "a\n" }, { ...sanction, unit: "  " },
        { ...sanction, order: badCell }, { ...sanction, unit: badCell }, { ...sanction, unit: "\uFFFE" },
        { ...sanction, order: "a\u202eb" }, { ...sanction, other: 1 }].map((value) => ({ sanctions: { [month]: value } }))]) {
      expect(() => validateReportPerson(raw)).toThrow();
    }
    expect(() => reportPersonForMonth(detail, "2027-13", "")).toThrow();
    expect(validateReportPerson({ taxId: badCell.slice(1) }).taxId).toHaveLength(32767);
  });
});
