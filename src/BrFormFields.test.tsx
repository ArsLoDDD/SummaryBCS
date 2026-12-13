import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import BrFormFields, { type BrFormFieldsProps } from "./BrFormFields";
import CustomSelect from "./CustomSelect";
import BrAcknowledgementPicker from "./BrAcknowledgementPicker";
import { BR_SECTION_THREE_LEAD_KEY } from "./brFormModel";

type ControlProps = { children?: ReactNode; "aria-label"?: string; onChange?: (event: { target: { value: string } }) => void; onClick?: () => void; disabled?: boolean };
function elements(node: ReactNode): ReactElement<ControlProps>[] {
  const result: ReactElement<ControlProps>[] = [];
  Children.forEach(node, (child) => {
    if (!isValidElement<ControlProps>(child)) return;
    result.push(child); result.push(...elements(child.props.children));
  });
  return result;
}
function props(): BrFormFieldsProps {
  return { values: {}, acknowledgements: [], disabled: false, onFieldChange: vi.fn(), onAcknowledgementsChange: vi.fn() };
}

function signerPicker(value: BrFormFieldsProps, label: string) {
  type SelectProps = { ariaLabel: string; options: { label: string; value: string; disabled?: boolean }[]; onChange: (choice: string) => void };
  const node = elements(BrFormFields(value)).find((element) =>
    element.type === CustomSelect && isValidElement<SelectProps>(element) && element.props.ariaLabel === label);
  if (!isValidElement<SelectProps>(node)) throw new Error(`Missing selector ${label}`);
  return node.props;
}

describe("manual administrative BR form", () => {
  it("shows recipient, numbering, five manual sections and acknowledgement without operational selectors", () => {
    const markup = renderToStaticMarkup(createElement(BrFormFields, props()));
    for (const label of ["Кому адресована БР", "Номер БР", "Дата документа", "Час документа", "Підписант БР", "Ознайомлені", "Додати особу"]) expect(markup).toContain(label);
    for (let number = 1; number <= 5; number++) expect(markup).toContain(`aria-label="Розділ ${number}"`);
    expect(markup).not.toContain("required="); expect(markup).not.toContain('role="combobox"');
    expect(markup).not.toContain("Екіпаж"); expect(markup).not.toContain("Позиція");
  });
  it("keeps existing date/time strings, manually authored text and partial drafts visible", () => {
    const value = props();
    value.values = { "{{Кому адресована БР}}": "Адресат\nДруга лінія", "{{Дата документа}}": "11.12.2026", "{{Час документа}}": "14.00", "{{Розділ 3}}": '<текст> & {{Нічого не підставляти}}', "{{Номер БР}}": "" };
    const before = structuredClone(value.values);
    const markup = renderToStaticMarkup(createElement(BrFormFields, value));
    expect(markup).toContain('value="11.12.2026"'); expect(markup).toContain('value="14.00"');
    expect(markup).toContain("&lt;текст&gt; &amp; {{Нічого не підставляти}}");
    expect(value.values).toEqual(before); expect(value.onFieldChange).not.toHaveBeenCalled();
  });
  it("forwards literal field changes with the agreed keys and no formatting or substitution", () => {
    const value = props(); const tree = BrFormFields(value);
    const control = elements(tree).find((element) => element.props["aria-label"] === "Розділ 3");
    control?.props.onChange?.({ target: { value: "  {{Назва}} & <запис>\n  " } });
    expect(value.onFieldChange).toHaveBeenCalledExactlyOnceWith("{{Розділ 3}}", "  {{Назва}} & <запис>\n  ");
  });
  it("offers an optional editable lead immediately above the first block and never edits the block itself", () => {
    const value = props();
    value.sectionThreeBlocks = [{ id: "b1", text: "Приклад", items: [] }];
    value.onSectionThreeChange = vi.fn(() => true);
    const find = (label: string) => elements(BrFormFields(value)).find((el) => el.props["aria-label"] === label)?.props;
    const markup = renderToStaticMarkup(createElement(BrFormFields, value));
    expect(markup.indexOf("Рядок перед 3.1")).toBeGreaterThan(markup.indexOf("Розділ 3"));
    expect(markup.indexOf("Рядок перед 3.1")).toBeLessThan(markup.indexOf("Редагувати блок 3.1"));
    expect(value.onFieldChange).not.toHaveBeenCalled();
    find("Вставити НАКАЗУЮ: перед 3.1")?.onClick?.();
    expect(value.onFieldChange).toHaveBeenCalledExactlyOnceWith(BR_SECTION_THREE_LEAD_KEY, "НАКАЗУЮ:");
    value.values[BR_SECTION_THREE_LEAD_KEY] = "НАКАЗУЮ:";
    expect(find("Вставити НАКАЗУЮ: перед 3.1")).toBeUndefined();
    find("Рядок перед 3.1")?.onChange?.({ target: { value: "Редакція автора" } });
    expect(value.onFieldChange).toHaveBeenLastCalledWith(BR_SECTION_THREE_LEAD_KEY, "Редакція автора");
    find("Очистити рядок перед 3.1")?.onClick?.();
    expect(value.onFieldChange).toHaveBeenLastCalledWith(BR_SECTION_THREE_LEAD_KEY, "");
    value.disabled = true;
    find("Очистити рядок перед 3.1")?.onClick?.();
    expect(value.onFieldChange).toHaveBeenCalledTimes(3);
    expect(value.onSectionThreeChange).not.toHaveBeenCalled();
  });
  it("adds only an empty manual signer and never invents a person", () => {
    const value = props(); const tree = BrFormFields(value);
    const button = elements(tree).find((element) => element.type === "button" && !element.props["aria-label"]);
    button?.props.onClick?.();
    expect(value.onAcknowledgementsChange).toHaveBeenCalledTimes(1);
    const [next] = vi.mocked(value.onAcknowledgementsChange).mock.calls[0];
    expect(next).toHaveLength(1); expect(next[0]).toMatchObject({ position: "", rank: "", fullName: "" }); expect(next[0].id).toBeTruthy();
    expect(value.acknowledgements).toEqual([]);
  });
  it("edits and removes the selected manual signer without changing other rows", () => {
    const value = props();
    value.acknowledgements = [{ id: "a", position: "Посада А", rank: "Звання А", fullName: "ПРИКЛАД А" }, { id: "b", position: "Посада Б", rank: "Звання Б", fullName: "ПРИКЛАД Б" }];
    const before = structuredClone(value.acknowledgements); const tree = BrFormFields(value);
    elements(tree).find((element) => element.props["aria-label"] === "Ім’я та прізвище особи 2")?.props.onChange?.({ target: { value: "Введено вручну" } });
    expect(value.onAcknowledgementsChange).toHaveBeenLastCalledWith([before[0], { ...before[1], fullName: "Введено вручну" }]);
    elements(tree).find((element) => element.props["aria-label"] === "Видалити особу 1")?.props.onClick?.();
    expect(value.onAcknowledgementsChange).toHaveBeenLastCalledWith([before[1]]);
    expect(value.acknowledgements).toEqual(before);
  });
  it("offers named settings signers and adds a detached editable copy", () => {
    const value = props();
    const saved = { id: "s1", position: "Керівник відділу", rank: "капітан", fullName: "Іван ПРИКЛАД" };
    value.acknowledgementSigners = [saved, { id: "unfinished", position: "Без імені", rank: "", fullName: " " }];
    const select = signerPicker(value, "Додати особу для ознайомлення");
    expect(select.options).toEqual([{ value: "manual", label: "Вписати вручну" }, { value: "saved:s1", label: "Іван ПРИКЛАД · капітан · Керівник відділу" }]);
    select.onChange("saved:s1");
    const [next] = vi.mocked(value.onAcknowledgementsChange).mock.calls[0];
    expect(next).toEqual([{ ...saved, id: expect.any(String) }]);
    expect(next[0].id).not.toBe(saved.id);
    expect(next[0]).not.toBe(saved);
    select.onChange("manual");
    expect(value.onAcknowledgementsChange).toHaveBeenLastCalledWith([{ id: expect.any(String), position: "", rank: "", fullName: "" }]);
    select.onChange("saved:missing");
    expect(value.onAcknowledgementsChange).toHaveBeenCalledTimes(2);
  });
  it("updates issuer fields together without mixing old and new roles or editing the settings", () => {
    const value = props();
    value.values = { "{{Звання підписанта}}": "Колишнє звання", "{{Підписант}}": "Введено вручну" };
    value.signerDefaults = { signerPosition: "Основна\nпосада", signerRank: "Звання", signerFullName: "Основний ПРИКЛАД" };
    value.acknowledgementSigners = [{ id: "profile", position: "Інша посада", rank: "", fullName: "Інший ПРИКЛАД" }];
    value.onFieldsChange = vi.fn();
    const controls = elements(BrFormFields(value));
    expect(value.onFieldsChange).not.toHaveBeenCalled();
    const picker = signerPicker(value, "Обрати підписанта БР");
    picker.onChange("saved:missing");
    picker.onChange("saved:profile");
    expect(value.onFieldsChange).toHaveBeenCalledExactlyOnceWith({
      "{{Посада підписанта}}": "Інша посада", "{{Звання підписанта}}": "", "{{Підписант}}": "Інший ПРИКЛАД",
    });
    controls.find((control) => control.props["aria-label"] === "Відновити підписанта з параметрів")?.props.onClick?.();
    expect(value.onFieldsChange).toHaveBeenLastCalledWith({
      "{{Посада підписанта}}": "Основна\nпосада", "{{Звання підписанта}}": "Звання", "{{Підписант}}": "Основний ПРИКЛАД",
    });
    controls.find((control) => control.props["aria-label"] === "Посада підписанта БР")?.props.onChange?.({ target: { value: "Ручна\nпосада" } });
    expect(value.onFieldChange).toHaveBeenCalledExactlyOnceWith("{{Посада підписанта}}", "Ручна\nпосада");
    expect(value.signerDefaults.signerPosition).toBe("Основна\nпосада");
    expect(value.acknowledgementSigners[0].rank).toBe("");
    expect(value.onAcknowledgementsChange).not.toHaveBeenCalled();
  });
  it("only writes fields present in the template and keeps disabled profiles inert", () => {
    const value = props();
    value.availableMarkers = ["{{Підписант}}"];
    value.onFieldsChange = vi.fn();
    value.acknowledgementSigners = [{ id: "s", fullName: "Зразок", rank: "Звання", position: "Посада" }];
    signerPicker(value, "Обрати підписанта БР").onChange("saved:s");
    expect(value.onFieldsChange).toHaveBeenCalledExactlyOnceWith({ "{{Підписант}}": "Зразок" });
    value.disabled = true;
    signerPicker(value, "Обрати підписанта БР").onChange("saved:s");
    expect(value.onFieldsChange).toHaveBeenCalledTimes(1);
    value.availableMarkers = [];
    expect(elements(BrFormFields(value)).some((control) => control.props["aria-label"] === "Підписант БР")).toBe(false);
  });
  it("prevents repeat profile selection and flags matching names without deleting manually entered people", () => {
    const value = props();
    const profile = { id: "s1", fullName: "Олена ЗРАЗОК", position: "Секретар", rank: "" };
    const same = { ...profile, id: "s2", fullName: "  ОЛЕНА  Зразок ", position: "секретар" };
    const another = { ...same, id: "s3", position: "Інша посада" };
    value.values = { "{{Підписант}}": "Олена Зразок" };
    value.acknowledgementSigners = [profile, same, another];
    value.acknowledgements = [{ ...same, id: "already" }];
    const picker = signerPicker(value, "Додати особу для ознайомлення");
    expect(picker.options).toHaveLength(3);
    expect(picker.options[1]).toMatchObject({ value: "saved:s1", disabled: true });
    picker.onChange("saved:s1");
    expect(value.onAcknowledgementsChange).not.toHaveBeenCalled();
    picker.onChange("saved:s3");
    expect(value.onAcknowledgementsChange).toHaveBeenCalledTimes(1);
    value.acknowledgements = vi.mocked(value.onAcknowledgementsChange).mock.calls[0][0];
    const markup = renderToStaticMarkup(createElement(BrFormFields, value));
    expect(markup).toContain("збігаються з підписантом БР");
    expect(markup).toContain("вже є в рядку 1");
    expect(value.acknowledgements).toHaveLength(2);
  });
  it("renders a supplied people picker in the acknowledgements section only", () => {
    const value = props();
    value.personnel = { blocks: [], positions: [], peopleBySlot: {}, positionByBlock: {} };
    value.sectionThreeBlocks = [];
    value.onSectionThreeChange = vi.fn(() => true);
    value.acknowledgementPicker = <BrAcknowledgementPicker active disabled={false} current={[]}
      data={value.personnel} onChange={() => true} />;
    const markup = renderToStaticMarkup(createElement(BrFormFields, value));
    const [issuer, acknowledgements] = markup.split('aria-label="Ознайомлені"');
    expect(issuer).toContain("Додати блок");
    expect(issuer).not.toContain("Додати до ознайомлення");
    expect(acknowledgements.match(/Додати до ознайомлення/gu)).toHaveLength(1);
  });
  it("respects disabled inputs/actions and the limit of 30 manual signers", () => {
    const value = props(); value.disabled = true; value.acknowledgements = [{ id: "a", position: "", rank: "", fullName: "" }];
    const controls = elements(BrFormFields(value)).filter((element) => ["input", "textarea", "button"].includes(String(element.type)));
    expect(controls.every((element) => element.props.disabled)).toBe(true);
    controls.forEach((control) => { control.props.onClick?.(); control.props.onChange?.({ target: { value: "Не застосовувати" } }); });
    expect(value.onFieldChange).not.toHaveBeenCalled(); expect(value.onAcknowledgementsChange).not.toHaveBeenCalled();
    const full = props(); full.acknowledgements = Array.from({ length: 30 }, (_, index) => ({ id: `${index}`, position: "", rank: "", fullName: "" }));
    const add = elements(BrFormFields(full)).find((element) => element.type === "button" && !element.props["aria-label"]);
    expect(add?.props.disabled).toBe(true); add?.props.onClick?.();
    expect(full.onAcknowledgementsChange).not.toHaveBeenCalled();
  });
});
