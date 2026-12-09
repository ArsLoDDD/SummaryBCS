import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BcsPositionFields } from "./BcsDataPanel";
import type { BcsPosition } from "./bcsEditorData";

function render(value: BcsPosition) {
  return renderToStaticMarkup(createElement(BcsPositionFields, { value, onChange: () => undefined }));
}

describe("canonical position card", () => {
  it("shows separate BRO context fields only for positions in BRO using the shared selector", () => {
    const value: BcsPosition = { id: "position", name: "СОКІЛ", bro: "БРО", workSector: "Сектор", inBro: true, broScope: "broStrip", broUnit: "3б 777 обр ТрО", responsibilityUnit: "770 Обр ТрО", interactionUnit: "770 обр ТрО" };
    const markup = render(value);
    for (const label of ["Формулювання меж БРО", "Підрозділ БРО позиції", "Підрозділ смуги відповідальності", "Підрозділ оперативної взаємодії"]) expect(markup).toContain(`aria-label="${label}"`);
    for (const field of [value.broUnit, value.responsibilityUnit, value.interactionUnit]) expect(markup).toContain(`value="${field}"`);
    expect(markup).not.toContain("<select");
    expect(render({ ...value, inBro: false })).not.toContain('aria-label="Підрозділ БРО позиції"');
  });
  it("provides MGRS, locality, type and BRO fields instead of report-owned free text", () => {
    const value = { id: "position", name: "Умовна позиція", bro: "БРО 1", workSector: "Сектор 1", mgrs: "36U TEST", locality: "Умовний район" };
    const markup = render(value);
    for (const label of ["Тип позиції", "Назва позиції", "БРО позиції", "Сектор роботи позиції", "Координати позиції MGRS", "Населений пункт або район позиції", "Розташування або околиці позиції", "Позиція в БРО"]) expect(markup).toContain(`aria-label="${label}"`);
    expect(markup).toContain('value="36U TEST"');
    expect(markup).toContain('value="Умовний район"');
    expect(markup).not.toContain("<select");
    expect(markup).not.toContain('checked=""');
  });

  it("shows KSP in BRO by default but preserves an explicitly unchecked KSP", () => {
    const value = { id: "ksp", name: "КСП «Умовний»", bro: "", workSector: "" };
    expect(render(value)).toContain('checked=""');
    expect(render(value)).toContain("КСП за замовчуванням входить у БРО");
    expect(render({ ...value, inBro: false })).not.toContain('checked=""');
    expect(render({ ...value, isKsp: false })).not.toContain('checked=""');
  });
});
