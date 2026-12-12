import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { fieldValue } from "./sampleCalendar";
import DocumentSampleDates, { changeSampleDate, defaultSampleDates, sampleDates } from "./DocumentSampleDates";

describe("dates in new spreadsheet fragments", () => {
  it("uses the current day in Kyiv even when the UTC date differs", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-11T22:15:00.000Z"));
      expect(defaultSampleDates("З 11:00 08.09.2026 року")).toBe("З 11:00 12.12.2026 року");
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps an overnight interval and never cascades a replacement into the next day", () => {
    const pattern = "Від 23:00 30.12.2026 до 01:30 31.12.2026. Запис від 30.12.2026.";
    expect(defaultSampleDates(pattern, "2026-12-31"))
      .toBe("Від 23:00 31.12.2026 до 01:30 01.01.2027. Запис від 31.12.2026.");
    expect(defaultSampleDates("01.03.2024 / 29.02.2024 / 28.02.2024", "2026-03-28"))
      .toBe("30.03.2026 / 29.03.2026 / 28.03.2026");
    expect(defaultSampleDates("01.01.2000, 10.07.2024", "2026-12-12")).toBe("12.12.2026, 12.12.2026");
  });
  it("accepts unpadded dates, shortened years and times while respecting source style", () => {
    expect(defaultSampleDates("З 9:05 8.9.2026 до 22:00 09.09.26", "2027-01-02"))
      .toBe("З 9:05 2.1.2027 до 22:00 03.01.27");
    expect(defaultSampleDates("2.1.26 / 02.01.2026", "2026-04-08")).toBe("8.4.26 / 08.04.2026");
    expect(fieldValue("3.7.26")).toBe("2026-07-03");
    expect(fieldValue("9:00")).toBe("09:00");
    expect(changeSampleDate("03.07.26", "03.07.26", "2100-01-01")).toBe("01.01.2100");
    expect(changeSampleDate("9:30", "9:30", "07:40")).toBe("7:40");
    expect(defaultSampleDates("1.2.3.04 1.2.123 12.34.5678", "2026-12-12")).toBe("1.2.3.04 1.2.123 12.34.5678");
  });
  it("protects invalid calendar dates, larger numbers, markers and out-of-range defaults", () => {
    const original = "29.02.2025 101.12.2026 {{Текст 01.01.2026 19:20}} 00:15";
    expect(defaultSampleDates(original, "2026-05-14")).toBe(original);
    expect(sampleDates(original)).toEqual([["29.02.2025", 1], ["00:15", 1]]);
    expect(defaultSampleDates("01.05.2026", "2025-02-29")).toBe("01.05.2026");
    expect(defaultSampleDates("01.05.2026 – 02.05.2026", "2200-12-31")).toBe("01.05.2026 – 02.05.2026");
    expect(changeSampleDate(original, "19:20", "11:00")).toBe(original);
  });
});

describe("date and time controls for an existing fragment", () => {
  it("edits equal times independently after a change makes them identical", () => {
    const same = changeSampleDate("09:10\r\n09:30", "09:10", "09:30", 0);
    expect(same).toBe("09:30\r\n09:30");
    expect(changeSampleDate(same, "09:30", "10:00", 7)).toBe("09:30\r\n10:00");
    expect(changeSampleDate(same, "09:30", "10:00")).toBe("10:00\r\n10:00");
    expect(changeSampleDate(same, "09:30", "24:05", 0)).toBe(same);
    expect(changeSampleDate("03.11.2026 і 03.11.2026", "03.11.2026", "2026-12-01", 0))
      .toBe("01.12.2026 і 03.11.2026");
  });
  it("shows individual controls immediately and leaves an existing date untouched on render", () => {
    const onChange = vi.fn();
    const html = renderToStaticMarkup(<DocumentSampleDates pattern="09:30 01.01.2026, 09:30" disabled={false} onChange={onChange} />);
    expect(html).not.toContain("<details");
    expect(html).toContain("Однакові разом");
    expect(html).toContain('aria-label="Дата 1 у тексті"');
    expect(html).toContain('value="2026-01-01"');
    expect(html).toContain('aria-label="Час 1 у тексті"');
    expect(html).toContain('aria-label="Час 2 у тексті"');
    expect(onChange).not.toHaveBeenCalled();
  });
  it("keeps locked fields read-only and hides the controls on plain text", () => {
    const onChange = vi.fn();
    const html = renderToStaticMarkup(<DocumentSampleDates pattern="31.02.2026 12:34" disabled onChange={onChange} />);
    expect(html.match(/disabled=""/gu)).toHaveLength(2);
    expect(html).toContain("Перевірте 31.02.2026");
    expect(renderToStaticMarkup(<DocumentSampleDates pattern="Назва" disabled onChange={onChange} />)).toBe("");
  });
});
