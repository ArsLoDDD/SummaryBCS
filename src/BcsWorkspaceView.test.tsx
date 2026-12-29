import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import BcsWorkspace from "./BcsWorkspace";
import { bcsFileName, safeFilePart } from "./bcsFileName";

describe("separate data and BCS workspaces", () => {
  it("does not show BCS parameters or its export actions in Data", () => {
    const markup = renderToStaticMarkup(createElement(BcsWorkspace, { variant: "editor", view: "data" }));
    expect(markup).toContain('data-view="data"');
    expect(markup).not.toContain('class="bcs-main-fields"');
    expect(markup).not.toContain("Дата БЧС");
    expect(markup).not.toContain("Імпортувати БЧС");
    expect(markup).not.toContain("Зберегти БЧС у XLSX");
    expect(markup).not.toContain("Експорт недоступний");
    expect(markup).toContain("Особовий склад");
    expect(markup).toContain("Додати людину");
    expect(markup).toContain("Позиції");
  });

  it("leaves the position columns empty for management in both the editor and template", () => {
    const table = renderToStaticMarkup(<BcsWorkspace variant="editor" view="bcs" />);
    expect(table).toContain("Посада по штату, рядок 1");
    expect(table).toContain("<th>Підрозділи по типу</th><th>Смуга</th><th>Назва позиції</th>");
    expect(table).not.toContain('aria-label="Смуга екіпажу');
    expect(table).not.toContain('aria-label="Назва позиції"');
    expect(table).not.toContain('aria-label="БРО"');
    expect(table).not.toContain('aria-label="Сектор роботи"');
    const template = renderToStaticMarkup(<BcsWorkspace variant="template" />);
    expect(template).toContain('aria-label="Тип блоку"');
    expect(template).not.toContain('placeholder="Введіть назву позиції"');
  });

  it("keeps the BCS sheet, date, parameters and Excel export in BCS", () => {
    const markup = renderToStaticMarkup(createElement(BcsWorkspace, { variant: "editor", view: "bcs" }));
    expect(markup).toContain('data-view="bcs"');
    expect(markup).toContain('class="bcs-main-fields"');
    expect(markup).toContain("Дата БЧС");
    expect(markup).toContain('aria-label="Попередня дата БЧС"');
    expect(markup).toContain('aria-label="Наступна дата БЧС"');
    expect(markup).toContain("Імпортувати БЧС");
    expect(markup).toContain("Зберегти БЧС у XLSX");
    expect(markup).toContain("Підсумки БЧС");
    expect(markup).not.toContain("Період місцезнаходження");
    expect(markup).not.toContain("attendance-period");
    expect(markup).not.toContain("Місце навчання");
    expect(markup).not.toContain("ТОВ — 10");
  });
});

describe("suggested Excel file name", () => {
  it("uses the short name and report date for each workbook", () => {
    expect(bcsFileName("editor", "  1   РУБАК ", "2026-12-14")).toBe("БЧС 1 РУБАК 14.12.2026.xlsx");
    expect(bcsFileName("summary", "2 ББпАК", "14.12.2026")).toBe("Зведений БЧС 2 ББпАК 14.12.2026.xlsx");
    expect(bcsFileName("summary", "   ", "14.12.2026")).toBe("Зведений БЧС 14.12.2026.xlsx");
    const long = bcsFileName("summary", "Ж".repeat(220), "14.12.2026");
    expect(new TextEncoder().encode(long).length).toBeLessThanOrEqual(255);
    expect(long).toMatch(/ 14\.12\.2026\.xlsx$/u);
  });

  it("bounds the UTF-8 size before opening the native dialog without splitting a character", () => {
    const part = safeFilePart("І".repeat(106) + "📝" + "Ш".repeat(250));
    expect(part).toBe("І".repeat(106));
    expect(new TextEncoder().encode(part + " 14.12.2026.xlsx").length).toBeLessThan(256);
  });

  it("removes path separators, control characters and trailing periods", () => {
    expect(safeFilePart("  Назва/А:*?    Б\nВ... ")).toBe("Назва-А- Б-В");
    expect(safeFilePart("... ")).toBe("Підрозділ");
  });
});
