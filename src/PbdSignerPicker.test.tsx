import { Children, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import PbdSignerPicker, { pbdSignerProfiles, previewPbdSigner, PbdSignerPreview } from "./PbdSignerPicker";
import { createPbdWorkspace, openPbdDate, restorePbdWorkspace, updatePbdDay } from "./pbdModel";

const main = { signerPosition: "Керівник\nвідділу", signerRank: "капітан", signerFullName: "Ганна ПРИКЛАД" };
const other = { id: "default", fullName: "ТЕСТ Дмитро", position: "Заступник", rank: "майор" };
const settings = { ...main, acknowledgementSigners: [other] };
const date = "01.02.2026";
function findAction(tree: ReactNode, label: string) {
  type Control = { children?: ReactNode; disabled?: boolean; onClick?: () => void };
  let action: Control | undefined;
  const visit = (node: ReactNode) => Children.forEach(node, (element) => {
    if (!isValidElement<Control>(element)) return;
    if (element.type === "button" && renderToStaticMarkup(element).includes(label)) action = element.props;
    else visit(element.props.children);
  });
  visit(tree);
  if (!action) throw new Error("Missing " + label);
  return action;
}

describe("PBD signer snapshots", () => {
  it("offers both profiles and omits duplicates and unnamed entries", () => {
    const source = { ...settings, acknowledgementSigners: [other, { ...other, id: "b", fullName: " тест   Дмитро " }, { ...other, id: "c", fullName: " " }] };
    const before = structuredClone(source);
    const profiles = pbdSignerProfiles(source);
    expect(profiles.map((profile) => profile.id)).toEqual(["default", "saved:default"]);
    expect(profiles[0].position).toBe(main.signerPosition);
    expect(profiles[1]).not.toBe(other);
    expect(source).toEqual(before);
  });
  it("suggests both name orders and keeps all parts available for correction", () => {
    expect(previewPbdSigner(pbdSignerProfiles(settings)[0])).toEqual({
      signer_position: main.signerPosition, signer_rank: main.signerRank, signer_given_name: "Ганна", signer_surname: "ПРИКЛАД",
    });
    expect(previewPbdSigner(other)).toMatchObject({ signer_given_name: "Дмитро", signer_surname: "ТЕСТ" });
    expect(previewPbdSigner({ ...other, fullName: "ТЕСТ   Дмитро    Іванович" })).toMatchObject({ signer_given_name: "Дмитро Іванович", signer_surname: "ТЕСТ" });
    expect(previewPbdSigner({ ...other, fullName: "Один" })).toMatchObject({ signer_given_name: "Один", signer_surname: "" });
  });
  it("never applies anything at render and leaves the manual form accessible even without settings", () => {
    const onApply = vi.fn();
    for (const source of [settings, undefined]) {
      const html = renderToStaticMarkup(<PbdSignerPicker settings={source} date={date} disabled={false} onApply={onApply}>
        <span>Введені раніше дані</span>
      </PbdSignerPicker>);
      expect(html).toContain("Введені раніше дані");
      expect(html.includes("Обрати підписанта ПБД")).toBe(Boolean(source));
      expect(html).not.toContain("Застосувати");
    }
    expect(onApply).not.toHaveBeenCalled();
  });
  it("keeps swapped values local and applies only the four reviewed fields to one day", () => {
    const original = createPbdWorkspace("2026-01-31");
    original.days[original.selectedDate].values = { signer_surname: "ІСТОРІЯ", report_number: "01" };
    const state = openPbdDate(original, "2026-02-01", "");
    state.days[state.selectedDate].values.report_number = "02";
    const before = structuredClone(state);
    const value = previewPbdSigner(other);
    const onApply = vi.fn();
    const onEdit = vi.fn();
    const preview = PbdSignerPreview({ date, value, disabled: false, onEdit, onCancel: vi.fn(), onApply });
    findAction(preview, "Поміняти").onClick?.();
    expect(onEdit).toHaveBeenCalledExactlyOnceWith({ ...value, signer_given_name: "ТЕСТ", signer_surname: "Дмитро" });
    expect(onApply).not.toHaveBeenCalled();
    findAction(preview, "Застосувати").onClick?.();
    expect(onApply).toHaveBeenCalledExactlyOnceWith(value);
    const updated = updatePbdDay(state, (day) => ({ ...day, values: { ...day.values, ...onApply.mock.calls[0][0] } }));
    expect(restorePbdWorkspace(updated).days[updated.selectedDate].values).toEqual({ ...before.days[state.selectedDate].values, ...value });
    expect(updated.days["2026-01-31"]).toEqual(before.days["2026-01-31"]);
    expect(state).toEqual(before);
  });
  it("does not allow incomplete or disabled profiles to replace an existing signature", () => {
    const onApply = vi.fn();
    const value = previewPbdSigner(other);
    for (const props of [{ disabled: true, value }, { disabled: false, value: { ...value, signer_rank: " " } }]) {
      const tree = PbdSignerPreview({ ...props, onApply, date, onEdit: vi.fn(), onCancel: vi.fn() });
      const apply = findAction(tree, "Застосувати");
      expect(apply.disabled).toBe(true);
      apply.onClick?.();
    }
    expect(onApply).not.toHaveBeenCalled();
  });
});
