import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BcsDocumentSettings } from "./BcsDataPanel";
import { DOCUMENT_REQUISITE_FIELDS } from "./documentRequisites";

type Control = { children?: ReactNode; "aria-label"?: string; onClick?: () => void; onChange?: (event: { target: { value: string } }) => void };
function controls(tree: ReactNode): ReactElement<Control>[] {
  return Children.toArray(tree).flatMap((child) => isValidElement<Control>(child) ? [child, ...controls(child.props.children)] : []);
}

describe("shared document settings fields", () => {
  it("reuses the existing short name and heading alongside static administrative fields", () => {
    const markup = renderToStaticMarkup(createElement(BcsDocumentSettings, {
      unitName: "УМОВНА РОТА", onUnitNameChange: () => undefined,
      battalionHeading: "УМОВНОГО БАТАЛЬЙОНУ", onBattalionHeadingChange: () => undefined,
      documentRequisites: { militaryUnit: "А0000", signerFullName: "УМОВНИЙ Тест", signerPosition: "Командир\nпідрозділу", brIssuer: "Командира умовного підрозділу", brKspName: "УМОВНИЙ", brKspLocality: "Умовний населений пункт" }, onDocumentRequisitesChange: () => undefined,
    }));
    expect(markup).toContain('aria-label="Коротка назва підрозділу"');
    expect(markup).toContain('value="УМОВНА РОТА"');
    expect(markup).toContain('value="УМОВНОГО БАТАЛЬЙОНУ"');
    for (const field of DOCUMENT_REQUISITE_FIELDS) expect(markup).toContain(`aria-label="${field.label}"`);
    expect(markup).toContain('value="Командира умовного підрозділу"');
    expect(markup).toContain('value="УМОВНИЙ"');
    expect(markup).toContain('value="Умовний населений пункт"');
    expect(markup.match(/<label /gu)).toHaveLength(DOCUMENT_REQUISITE_FIELDS.length + 2);
    expect(markup.match(/<textarea /gu)).toHaveLength(1);
    expect(markup).not.toContain("disabled");
    expect(markup).not.toContain("Екіпаж");
    expect(markup).not.toContain("Завдання");
  });

  it("does not expose editable controls without a provided writer", () => {
    const markup = renderToStaticMarkup(createElement(BcsDocumentSettings));
    expect(markup.match(/disabled=""/gu)).toHaveLength(DOCUMENT_REQUISITE_FIELDS.length + 3);
  });

  it("adds, edits and removes settings signers without modifying the main signer", () => {
    const signer = { id: "s1", position: "Керівник відділу", rank: "капітан", fullName: "Іван ПРИКЛАД" };
    const documentRequisites = { signerFullName: "Олена ПРИКЛАД", acknowledgementSigners: [signer] };
    const onDocumentRequisitesChange = vi.fn();
    const form = controls(BcsDocumentSettings({ documentRequisites, onDocumentRequisitesChange }));
    form.find((element) => element.type === "button" && !element.props["aria-label"])?.props.onClick?.();
    expect(onDocumentRequisitesChange).toHaveBeenLastCalledWith({ ...documentRequisites, acknowledgementSigners: [signer, { id: expect.any(String), position: "", rank: "", fullName: "" }] });
    form.find((element) => element.props["aria-label"] === "Ім’я та прізвище підписанта для ознайомлення 1")?.props.onChange?.({ target: { value: "Ірина ПРИКЛАД" } });
    expect(onDocumentRequisitesChange).toHaveBeenLastCalledWith({ ...documentRequisites, acknowledgementSigners: [{ ...signer, fullName: "Ірина ПРИКЛАД" }] });
    form.find((element) => element.props["aria-label"] === "Видалити підписанта для ознайомлення 1")?.props.onClick?.();
    expect(onDocumentRequisitesChange).toHaveBeenLastCalledWith({ ...documentRequisites, acknowledgementSigners: [] });
  });
});
