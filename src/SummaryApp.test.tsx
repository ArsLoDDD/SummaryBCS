import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SummaryApp, { ComparisonResults, SummaryUnitInfo } from "./SummaryApp";
import PbdSummary from "./PbdSummary";
import type { ComparisonResult } from "./model";

function result(patch: Partial<ComparisonResult> = {}): ComparisonResult {
  return {
    scope: "general", title: "Порівняння БЧС", beforeDate: "08.10.2026", afterDate: "09.10.2026",
    beforeUnitCount: 2, afterUnitCount: 2, highlights: [], headline: [], sections: [],
    unitChanges: [], personnelChanges: [], structureChanges: [], warnings: [], hasChanges: false,
    ...patch,
  };
}

describe("comparison result completeness", () => {
  it("shows crew and position changes even if all aggregate counts are unchanged", () => {
    const markup = renderToStaticMarkup(createElement(ComparisonResults, { result: result({
      hasChanges: true, structureChanges: ["Екіпаж АЛЬФА: фактично 1 → 3"],
    }) }));
    expect(markup).toContain("Зміни екіпажів і позицій");
    expect(markup).toContain("Екіпаж АЛЬФА: фактично 1 → 3");
    expect(markup).not.toContain("Змін не виявлено");
  });

  it("does not claim no changes when duplicate names prevent reliable matching", () => {
    const markup = renderToStaticMarkup(createElement(ComparisonResults, { result: result({
      warnings: ["Однакові ПІБ потребують перевірки"],
    }) }));
    expect(markup).toContain("Зауваження до порівняння: 1");
    expect(markup).toContain("<details");
    expect(markup).toContain("Однакові ПІБ потребують перевірки");
    expect(markup).not.toContain("Змін не виявлено");
  });

  it("keeps the clear no-change confirmation for an unambiguous unchanged comparison", () => {
    const markup = renderToStaticMarkup(createElement(ComparisonResults, { result: result() }));
    expect(markup).toContain("Змін не виявлено");
    expect(markup).not.toContain('role="alert"');
  });
});

it("opens a separate empty report workspace with an import action and disabled export", () => {
  expect(renderToStaticMarkup(<SummaryApp/>)).toContain('role="tab" aria-selected="false">ПБД</button>');
  expect(renderToStaticMarkup(<PbdSummary active={false}/>)).toBe("");
  const page = renderToStaticMarkup(<PbdSummary active/>);
  expect(page).toContain("Додайте донесення підрозділів за одну дату");
  expect(page).toContain("Додати ПБД");
  expect(page).toMatch(/<button class="crew-button primary" disabled=""[^>]*>.*?Експорт DOCX/u);
  expect(page).not.toContain("ДЕМО");
});

it("offers the staffing total and grouped layout before adding BCS files", () => {
  const markup = renderToStaticMarkup(createElement(SummaryApp));
  expect(markup).toContain("Додайте БЧС батальйону або щонайменше два окремі БЧС");
  const controls = markup.split('class="summary-bcs-options"')[1].split("</div>")[0];
  expect(controls).toContain('aria-label="За штатом"');
  expect(controls).toContain('placeholder="Авто"');
  expect(controls).toMatch(/<input[^>]*type="checkbox"[^>]*checked[^>]*>По підрозділах/u);
});

it("identifies the parent workbook and displays each split unit's counts independently", () => {
  const unit = { id: "file-staff", path: "/test/bcs.xlsx", fileName: "bcs.xlsx", date: "14.12.2026",
    unitName: "Штаб", personnelCount: 2, rowCount: 4, authorizedStrength: 7 };
  const split = renderToStaticMarkup(<SummaryUnitInfo unit={{ ...unit, battalionUnit: "staff" }} />);
  expect(split).toContain("<strong>Штаб</strong>");
  expect(split).toContain('title="/test/bcs.xlsx"');
  expect(split).toContain("БЧС батальйону · За списком 2 · За штатом 7 · bcs.xlsx");
  const unspecified = renderToStaticMarkup(<SummaryUnitInfo unit={{ ...unit, battalionUnit: "staff", authorizedStrength: 0 }} />);
  expect(unspecified).toContain("БЧС батальйону · За списком 2 · bcs.xlsx");
  expect(unspecified).not.toContain("За штатом 0");
  const ordinary = renderToStaticMarkup(<SummaryUnitInfo unit={{ ...unit, unitName: "1 рота", fileName: "one.xlsx" }} />);
  expect(ordinary).toContain("Окремий БЧС · За списком 2 · За штатом 7 · one.xlsx");
});

it("explains editor exclusions alongside the unit without subtracting them again", () => {
  const unit = { id: "1", path: "/1.xlsx", fileName: "1.xlsx", date: "01.01.2027",
    unitName: "1 рота", personnelCount: 2, rowCount: 8, authorizedStrength: 7 };
  const label = "Не враховано в чисельності за позначкою Редактора";
  for (const excludedCount of [undefined, 0]) {
    expect(renderToStaticMarkup(<SummaryUnitInfo unit={{ ...unit, excludedCount }} />)).not.toContain(label);
  }
  const markup = renderToStaticMarkup(<SummaryUnitInfo unit={{ ...unit, excludedCount: 1 }} />);
  expect(markup).toContain("За списком 2 · За штатом 7");
  expect(markup).toContain(label + " — 1");
});
