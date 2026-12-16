import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import ReportDateControl from "./ReportDateControl";
import { shiftReportDate } from "./documentDate";

describe("shared report date navigation", () => {
  it("moves across month, year and leap-day boundaries", () => {
    expect(shiftReportDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftReportDate("2026-12-01", -1)).toBe("2026-11-30");
    expect(shiftReportDate("2024-03-01", -1)).toBe("2024-02-29");
    expect(() => shiftReportDate("2000-01-01", -1)).toThrow();
    expect(() => shiftReportDate("2200-12-31", 1)).toThrow();
    expect(() => shiftReportDate("invalid", 1)).toThrow();
  });
  it("uses accessible date controls without changing the date during rendering", () => {
    const onChange = vi.fn();
    const markup = renderToStaticMarkup(createElement(ReportDateControl, { value: "2026-12-09", label: "Дата БЧС", previousLabel: "Попередня дата БЧС", nextLabel: "Наступна дата БЧС", onChange }));
    expect(markup).toContain('aria-label="Попередня дата БЧС"');
    expect(markup).toContain('aria-label="Наступна дата БЧС"');
    expect(markup).toContain('value="2026-12-09"');
    expect(onChange).not.toHaveBeenCalled();
  });
  it("blocks date stepping when the source is unavailable", () => {
    const markup = renderToStaticMarkup(createElement(ReportDateControl, { value: "2026-12-09", label: "Дата", previousLabel: "Назад", nextLabel: "Далі", disabled: true, onChange: () => undefined }));
    expect(markup.match(/disabled=""/gu)).toHaveLength(3);
  });
});
