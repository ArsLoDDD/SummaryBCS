import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import PbdSectionFactsEditor, { pbdFactFieldIsControlled } from "./PbdSectionFactsEditor";
import { createPbdWorkspace } from "./pbdModel";
import { createPbdSectionFacts } from "./pbdSectionFacts";

describe("section 2–3 factual inputs", () => {
  it("shows five percentage inputs and a canonical type selector, never a giant completeness textarea", () => {
    const day = createPbdWorkspace("2026-12-09").days["2026-12-09"];
    const markup = renderToStaticMarkup(createElement(PbdSectionFactsEditor, { section: "situation", day, uavTypes: ["Літаковий розвідувальний"], disabled: false, onChange: () => undefined }));
    for (const label of ["ОС", "АТ", "БпАК", "ЗББР", "ПММ"]) expect(markup).toContain(`aria-label="Укомплектованість ${label}"`);
    expect(markup).toContain('inputMode="decimal"');
    expect(markup).toContain("Літаковий розвідувальний");
    expect(markup).not.toContain("<textarea");
    expect(markup).not.toContain("<select");
  });
  it("provides original enemy counters and explicit yes/no events with no fabricated zeroes", () => {
    const day = createPbdWorkspace("2026-12-09").days["2026-12-09"];
    const markup = renderToStaticMarkup(createElement(PbdSectionFactsEditor, { section: "actions", day, uavTypes: [], disabled: false, onChange: () => undefined }));
    for (const label of ["Ракетні удари", "Авіаційні удари — всього", "Авіаційні удари ВА", "Авіаційні удари ША", "Авіаційні удари АА"]) expect(markup).toContain(`aria-label="${label}"`);
    expect(markup).not.toContain('value="0"');
    expect(markup).not.toContain("<textarea");
    expect(markup).toContain("повторно".replace(/^п/u, "П"));
    expect(markup).toContain("Наступальні дії противника");
    expect(markup).toContain("Штурмові дії підрозділу");
  });
  it("keeps legacy prose read-only until this specific numeric section is populated", () => {
    const day = createPbdWorkspace("2026-12-09").days["2026-12-09"];
    day.values.completeness = "Збережені дані старої чернетки";
    day.facts = createPbdSectionFacts();
    const props = { section: "situation" as const, day, uavTypes: [], disabled: false, onChange: () => undefined };
    expect(renderToStaticMarkup(createElement(PbdSectionFactsEditor, props))).toContain(day.values.completeness);
    day.facts.active.completeness = true;
    expect(renderToStaticMarkup(createElement(PbdSectionFactsEditor, props))).not.toContain(day.values.completeness);
    expect(day.values.completeness).toBe("Збережені дані старої чернетки");
    for (const key of ["completeness", "composition_changes", "enemy_actions", "assault_actions", "flight_count"]) expect(pbdFactFieldIsControlled(key)).toBe(true);
    expect(pbdFactFieldIsControlled("commissions")).toBe(false);
  });
});
