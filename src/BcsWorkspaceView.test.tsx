import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import BcsWorkspace from "./BcsWorkspace";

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
