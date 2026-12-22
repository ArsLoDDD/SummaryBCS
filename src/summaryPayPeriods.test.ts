import { describe, expect, it } from "vitest";
import { type PaymentDayChoice } from "./paymentsModel";
import { buildPayPeriods, payInService, payUnitOnDate, validatePayProfile } from "./summaryPayPeriods";
import type { PayProfile } from "./summaryPayTypes";

const day = (number: number) => "2026-12-" + String(number).padStart(2, "0");
const fact = (date: string, unit = "А", choice: PaymentDayChoice = "30") => ({ date, unit, choice });

describe("Summary staffing and reporting responsibility", () => {
  it("applies the editable start only when personal periods are absent", () => {
    for (const profile of [undefined, {}, { periods: [] }, { units: [{ unit: "А", from: day(1) }] }]) {
      expect(payInService(profile, "", day(1))).toBe(true);
      expect(payInService(profile, day(5), day(4))).toBe(false);
      expect(payInService(profile, day(5), day(5))).toBe(true);
      expect(payInService(profile, day(5), day(6))).toBe(true);
    }
    expect(payInService(undefined, "2026-02-29", day(1))).toBe(false);
    expect(payInService(undefined, "", "2026-02-29")).toBe(false);
  });

  it("keeps an admission, exclusion, re-entry and transfers separate with inclusive end dates", () => {
    const raw = {
      periods: [{ from: day(20), through: "" }, { from: day(4), through: day(8) }],
      units: [{ from: day(7), through: day(8), unit: "Рота   Б " }, { from: day(4), through: day(6), unit: " Рота А" }],
    };
    const saved = structuredClone(raw);
    const profile = validatePayProfile(raw);
    expect(raw).toEqual(saved);
    expect(profile).toEqual({
      periods: [{ from: day(4), through: day(8) }, { from: day(20) }],
      units: [{ from: day(4), through: day(6), unit: "Рота А" }, { from: day(7), through: day(8), unit: "Рота Б" }],
    });
    for (let d = 1; d <= 31; d++) {
      expect(payInService(profile, day(12), day(d))).toBe((d >= 4 && d <= 8) || d >= 20);
      expect(payUnitOnDate(profile, day(d))).toBe(d >= 4 && d <= 6 ? "Рота А" : d >= 7 && d <= 8 ? "Рота Б" : undefined);
    }
    expect(payUnitOnDate(undefined, day(20))).toBeUndefined();
    expect(payUnitOnDate(profile, "2026-12-04T03:00")).toBeUndefined();
    expect(validatePayProfile(profile)).toEqual(profile);
  });

  it("accepts a single day, open-ended assignment and the calendar boundaries", () => {
    const profile = validatePayProfile({
      periods: [{ from: "2000-02-29", through: "2000-02-29" }, { from: "2200-12-31" }],
      units: [{ from: "2000-01-01", unit: "А" }],
    });
    expect(payInService(profile, "", "2000-02-29")).toBe(true);
    expect(payInService(profile, "", "2000-03-01")).toBe(false);
    expect(payInService(profile, "", "2200-12-31")).toBe(true);
    expect(payUnitOnDate(profile, "2200-12-31")).toBe("А");
  });

  it("rejects overlaps even at a shared endpoint, and prevents an open period obscuring a later one", () => {
    for (const periods of [
      [{ from: day(10), through: day(12) }, { from: day(4), through: day(10) }],
      [{ from: day(1) }, { from: day(10) }],
      [{ from: day(4), through: day(25) }, { from: day(5), through: day(6) }],
    ]) {
      expect(() => validatePayProfile({ periods })).toThrow(/перетинаються/);
      expect(() => validatePayProfile({ units: periods.map((value, i) => ({ ...value, unit: String(i) })) })).toThrow(/перетинаються/);
    }
  });

  it("rejects corrupt profiles instead of silently treating them as unrestricted", () => {
    const invalid = [
      null, false, [], { period: [] }, { periods: "text" }, { units: false }, { periods: [null] },
      { periods: [{ from: day(7), through: day(6) }] }, { periods: [{ from: day(2), until: day(3) }] },
      { periods: [{ from: day(1), through: null }] }, { periods: [{ from: day(1), through: "2027-02-29" }] },
      ...["1999-12-31", "2100-02-29", "2201-01-01", "2026-1-01", "2026-11-31", "", 10].map((from) => ({ periods: [{ from }] })),
      ...[" ", "А\nБ", "\u0000", 10, undefined].map((unit) => ({ units: [{ from: day(1), unit }] })),
    ];
    for (const profile of invalid) expect(() => validatePayProfile(profile as PayProfile)).toThrow(/[а-яіїєґ]/iu);
  });
});

describe("RaportGen-style calendar periods for resolved Summary days", () => {
  it("sorts and deduplicates dates without filling gaps or merging a unit switch or a changed marker", () => {
    const days = [fact(day(10)), fact(day(7), "Б"), fact(day(7), "Б"), fact(day(8), "Б", "БР"),
      fact(day(6)), fact(day(4), "А", "ВІДП"), fact(day(5)), fact(day(9), "Б", "БР"), fact(day(12), "")];
    const before = structuredClone(days);
    expect(buildPayPeriods(days)).toEqual([
      { unit: "А", from: day(4), through: day(4), choice: "ВІДП" },
      { unit: "А", from: day(5), through: day(6), choice: "30" },
      { unit: "Б", from: day(7), through: day(7), choice: "30" },
      { unit: "Б", from: day(8), through: day(9), choice: "БР" },
      { unit: "А", from: day(10), through: day(10), choice: "30" },
      { unit: "", from: day(12), through: day(12), choice: "30" },
    ]);
    expect(days).toEqual(before);
    expect(buildPayPeriods([])).toEqual([]);
  });

  it("works across leap days, year boundaries and daylight saving changes", () => {
    for (const dates of [
      ["2024-02-28", "2024-02-29", "2024-03-01"],
      ["2025-12-31", "2026-01-01"],
      ["2026-03-28", "2026-03-29", "2026-03-30"],
      ["2026-10-24", "2026-10-25", "2026-10-26"],
    ]) {
      expect(buildPayPeriods(dates.map((date) => fact(date)))).toEqual([
        { from: dates[0], through: dates.at(-1), unit: "А", choice: "30" },
      ]);
    }
  });

  it("cannot count one person twice or accept an unknown category", () => {
    expect(() => buildPayPeriods([fact(day(1)), fact(day(1), "Б")])).toThrow(/01.12.2026/);
    expect(() => buildPayPeriods([fact(day(1)), fact(day(1), "А", "БР")])).toThrow(/01.12.2026/);
    expect(() => buildPayPeriods([fact("2026-02-29")])).toThrow(/дата/);
    expect(() => buildPayPeriods([fact(day(1), "А", "?" as PaymentDayChoice)])).toThrow(/позначка/);
  });
});
