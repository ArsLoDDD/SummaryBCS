import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BR_FORM_SECTION_MARKERS } from "./brFormModel";
import { createBrDocument, type BrDocument } from "./brModel";
import BrTitleBar from "./BrTitleBar";

function props(autoTitle?: boolean) {
  const document = createBrDocument({
    fileName: "Збережена назва.docx", bytes: [80, 75, 3, 4],
    paragraphs: ["{{Кому адресована БР}}", "{{Чия БР}}", "{{Ознайомлені}}", ...BR_FORM_SECTION_MARKERS].map((text, i) => ({ id: `p:${i}`, text })),
  });
  document.fieldValues["{{Номер БР}}"] = "123";
  if (autoTitle !== undefined) document.autoTitle = autoTitle;
  return { document, disabled: false, onChange: vi.fn<(patch: Partial<BrDocument>) => void>() };
}
type Control = { children?: ReactNode; "aria-label"?: string; disabled?: boolean; readOnly?: boolean; maxLength?: number; onClick?: () => void; onChange?: (event: { target: { value: string } }) => void };
function controls(node: ReactNode) {
  const result: Record<string, ReactElement<Control>> = {};
  Children.forEach(node, (child) => {
    if (!isValidElement<Control>(child)) return;
    if (child.props["aria-label"]) result[child.props["aria-label"]] = child;
    Object.assign(result, controls(child.props.children));
  });
  return result;
}

describe("BR title bar", () => {
  it("shows the live title and accepts only the short description in automatic mode", () => {
    const input = props(true);
    const tree = BrTitleBar(input);
    expect(renderToStaticMarkup(tree)).toContain('value="БР КР №123"');
    const fields = controls(tree);
    expect(fields["Назва файла БР"].props.readOnly).toBe(true);
    expect(fields["Короткий опис БР"].props.maxLength).toBe(100);
    fields["Короткий опис БР"].props.onChange?.({ target: { value: "Приклад" } });
    expect(input.onChange).toHaveBeenCalledExactlyOnceWith({ shortDescription: "Приклад" });
    fields["Ввести назву файла вручну"].props.onClick?.();
    expect(input.onChange).toHaveBeenLastCalledWith({ autoTitle: false, title: "БР КР №123" });
  });
  it("preserves a legacy form title until the user explicitly selects the suggested format", () => {
    const input = props();
    const tree = BrTitleBar(input);
    expect(renderToStaticMarkup(tree)).toContain('value="Збережена назва"');
    const fields = controls(tree);
    expect(fields["Короткий опис БР"]).toBeUndefined();
    fields["Назва файла БР"].props.onChange?.({ target: { value: "Нова назва" } });
    expect(input.onChange).toHaveBeenCalledExactlyOnceWith({ title: "Нова назва" });
    fields["Сформувати назву файла за зразком"].props.onClick?.();
    expect(input.onChange).toHaveBeenLastCalledWith({ autoTitle: true, title: "БР КР №123" });
  });
  it("keeps a generic document in manual mode", () => {
    const input = props();
    input.document.template.paragraphs = [{ id: "p:0", text: "Форма" }];
    expect(Object.keys(controls(BrTitleBar(input)))).toEqual(["Назва файла БР"]);
  });
  it("does not dispatch hidden changes from disabled controls", () => {
    for (const automatic of [true, false]) {
      const input = { ...props(automatic), disabled: true };
      for (const control of Object.values(controls(BrTitleBar(input)))) {
        expect(control.props.disabled).toBe(true);
        control.props.onChange?.({ target: { value: "Зміна" } });
        control.props.onClick?.();
      }
      expect(input.onChange).not.toHaveBeenCalled();
    }
  });
});
