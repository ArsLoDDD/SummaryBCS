import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CrewComparisonResults, CrewRegisterTable } from "./CrewRegisterWorkspace";
import { CREW_FIELD_LABELS, type CrewComparison, type CrewRow } from "./crewRegister";

const row: CrewRow = { id: "one", unit: "Підрозділ А", aircraft: "Засіб № 1", crew: "ЕКІПАЖ А", commander: "ТЕСТОВИЙ Іван", members: "ПРИКЛАД Петро\nТЕСТОВИЙ Іван" };
const result: CrewComparison = { beforeDate: "2026-10-08", afterDate: "2026-10-09", added: [], removed: [], changed: [], warnings: [] };

describe("crew register tables", () => {
  it("renders the original six columns in their required order", () => {
    const markup = renderToStaticMarkup(createElement(CrewRegisterTable, { rows: [row] }));
    expect(markup.match(/scope="col"/g)).toHaveLength(6);
    let cursor = markup.indexOf("№");
    for (const label of Object.values(CREW_FIELD_LABELS)) {
      const next = markup.indexOf(label, cursor);
      expect(next).toBeGreaterThan(cursor);
      cursor = next;
    }
    expect(markup).toContain("ПРИКЛАД Петро\nТЕСТОВИЙ Іван");
    expect(markup).not.toContain("<textarea");
  });

  it("renders editable cells only when a change handler is supplied", () => {
    const markup = renderToStaticMarkup(createElement(CrewRegisterTable, { rows: [row], onChange: () => undefined }));
    expect(markup.match(/<textarea/g)).toHaveLength(5);
  });
});

describe("crew register comparison", () => {
  it("renders each changed administrative field and multiline values", () => {
    const markup = renderToStaticMarkup(createElement(CrewComparisonResults, { result: { ...result,
      changed: [{ id: "one", label: "ЕКІПАЖ А", fields: [{ field: "members", before: "Іван\nПетро", after: "Іван\nТарас" }] }],
    } }));
    expect(markup).toContain("Склад екіпажу:");
    expect(markup).toContain("Іван\nПетро");
    expect(markup).toContain("Іван\nТарас");
    expect(markup).not.toContain("Змін не виявлено");
  });

  it("shows a no-change result only when matching is unambiguous", () => {
    expect(renderToStaticMarkup(createElement(CrewComparisonResults, { result }))).toContain("Змін не виявлено");
    const markup = renderToStaticMarkup(createElement(CrewComparisonResults, { result: { ...result, warnings: ["Однакові назви потребують перевірки"] } }));
    expect(markup).toContain("Зауваження до порівняння: 1");
    expect(markup).toContain("<details");
    expect(markup).not.toContain("Змін не виявлено");
  });

  it("renders added and removed crews with the same six-column layout", () => {
    const markup = renderToStaticMarkup(createElement(CrewComparisonResults, { result: { ...result, added: [row], removed: [{ ...row, id: "two" }] } }));
    expect(markup.match(/scope="col"/g)).toHaveLength(12);
    expect(markup).toContain("Додано екіпажів: 1");
    expect(markup).toContain("Вилучено екіпажів: 1");
  });
});
