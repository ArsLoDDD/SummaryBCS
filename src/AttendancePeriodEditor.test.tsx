import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AttendancePeriodEditor } from "./AttendancePeriodEditor";

describe("shared explicit attendance period editor", () => {
  it("shows custom status/training selectors and unambiguous inclusive dates", () => {
    const markup = renderToStaticMarkup(createElement(AttendancePeriodEditor, { value: [{ id: "test", location: "НАВЧ", startDate: "2026-12-01", endDate: "2026-12-08", trainingLocation: "external" }], onChange: () => undefined, defaultDate: "2026-12-09", current: { location: "НАВЧ" }, legacy: true }));
    for (const label of ["Стан періоду 1", "З дати, період 1", "До дати включно, період 1", "Місце навчання, період 1"]) expect(markup).toContain(`aria-label="${label}"`);
    expect(markup).toContain("Початок давніх станів не вгадується"); expect(markup).toContain("Майбутні дні не нараховуються");
    expect(markup).not.toContain("<select"); expect(markup).toContain('value="2026-12-08"');
  });
  it("shows a conflict instead of accepting two simultaneous statuses", () => {
    const markup = renderToStaticMarkup(createElement(AttendancePeriodEditor, { value: [{ id: "a", location: "ВІДП", startDate: "2026-12-01", endDate: "2026-12-09" }, { id: "b", location: "ЛІК", startDate: "2026-12-09" }], onChange: () => undefined, defaultDate: "2026-12-09", current: { location: "ЛІК" } }));
    expect(markup).toContain("дати перетинаються"); expect(markup).toContain('role="status"');
  });
});
