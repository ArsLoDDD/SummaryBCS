import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import DocumentTextEditor from "./DocumentTextEditor";
import { fillDocumentText, type FieldText } from "./documentTextFields";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import BrSectionThreeFields, {
  BrSectionThreeBlockFields, BrSectionThreeBlockList, BrSectionThreeTextPickerView, appendBrSectionThreeItem,
  blockIssue, moveBrItem, commitBrSectionThreeDraft, createBrSectionThreeDraft, isBrSectionThreeDraftDirty, type BrSectionThreeTextPicker,
} from "./BrSectionThreeFields";
import { blockNumber, itemNumber, BR_SECTION_THREE_BLOCK_LIMIT, BR_SECTION_THREE_ITEM_LIMIT, BR_SECTION_THREE_TEXT_LIMIT, type BrSectionThreeBlock } from "./brSectionThree";

type ControlProps = { children?: ReactNode; "aria-label"?: string; className?: string; onChange?: (event: { target: { value: string } }) => void; onClick?: () => void; disabled?: boolean; maxLength?: number; value?: string };
function elements(node: ReactNode): ReactElement<ControlProps>[] {
  const result: ReactElement<ControlProps>[] = [];
  Children.forEach(node, (child) => {
    if (!isValidElement<ControlProps>(child)) return;
    result.push(child); result.push(...elements(child.props.children));
  });
  return result;
}
const blocks = (): BrSectionThreeBlock[] => [
  { id: "block-a", text: "Перший ручний текст\nПродовження", items: [{ id: "item-a", text: "Текст А" }, { id: "item-b", text: "Текст Б" }] },
  { id: "block-b", text: "Другий ручний текст", items: [{ id: "item-c", text: "Текст В" }] },
];
function fieldProps(block = blocks()[0]) { return { block, blockIndex: 0, disabled: false, onChange: vi.fn<(block: BrSectionThreeBlock) => void>() }; }
function listProps(value: BrSectionThreeBlock[] = []) { return { blocks: value, disabled: false, onAdd: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn() }; }
const control = (tree: ReactNode, label: string) => elements(tree).find((element) => element.props["aria-label"] === label);

function editorFor(tree: ReactNode, number: string) {
  const editor = elements(tree).find((element) => element.type === DocumentTextEditor
    && isValidElement<{ label: string }>(element) && element.props.label === "Текст пункту " + number);
  if (!isValidElement<{ value: FieldText; onChange: (value: FieldText) => void; disabled: boolean; max: number }>(editor)) {
    throw new Error("Missing text editor");
  }
  return editor.props;
}

describe("manual section-three block dialog", () => {
  it("starts with a compact list, not inline editors or generated content", () => {
    const onChange = vi.fn(() => true);
    const markup = renderToStaticMarkup(createElement(BrSectionThreeFields, { blocks: blocks(), disabled: false, onChange }));
    expect(markup).toContain("Додати блок"); expect(markup).toContain("2 пункти"); expect(markup).toContain("1 пункт");
    expect(markup).not.toContain("<textarea"); expect(markup).not.toContain('role="combobox"');
    expect(markup).not.toContain("Екіпаж"); expect(markup).not.toContain("Позиція"); expect(onChange).not.toHaveBeenCalled();
  });
  it("keeps one clearly named main action per block and independent delete actions", () => {
    const value = listProps(blocks()); const tree = BrSectionThreeBlockList(value);
    for (let index = 0; index < value.blocks.length; index++) {
      const edit = elements(tree).filter((element) => element.props["aria-label"] === `Редагувати блок ${blockNumber(index)}`);
      expect(edit).toHaveLength(1); expect(edit[0].type).toBe("button");
      expect(renderToStaticMarkup(edit[0])).toContain(value.blocks[index].text.split("\n")[0]);
      edit[0].props.onClick?.(); expect(value.onEdit).toHaveBeenLastCalledWith(value.blocks[index]);
    }
    expect(value.onDelete).not.toHaveBeenCalled();
  });
  it("does not show placeholder panels for empty blocks or items", () => {
    const empty = listProps(); const listMarkup = renderToStaticMarkup(createElement(BrSectionThreeBlockList, empty));
    expect(listMarkup).not.toContain("Блоків ще немає"); expect(listMarkup).toContain("Додати блок"); expect(empty.onAdd).not.toHaveBeenCalled();
    const fields = fieldProps({ id: "empty", text: "", items: [] }); const tree = BrSectionThreeBlockFields(fields);
    expect(renderToStaticMarkup(tree)).not.toContain("Пунктів ще немає");
    expect(control(tree, "Додати задачу")?.props.className).toContain("primary"); expect(fields.onChange).not.toHaveBeenCalled();
  });
  it("opens isolated add/edit drafts without modifying the committed array", () => {
    const value = listProps(blocks()); const before = structuredClone(value.blocks); const tree = BrSectionThreeBlockList(value);
    control(tree, "Додати блок")?.props.onClick?.();
    control(tree, `Редагувати блок ${blockNumber(0)}`)?.props.onClick?.();
    expect(value.onAdd).toHaveBeenCalledOnce(); expect(value.onEdit).toHaveBeenCalledWith(value.blocks[0]);
    const draft = createBrSectionThreeDraft(value.blocks[0]);
    draft.block.text = "Зміна лише чернетки"; draft.block.items[0].text = "Інша зміна";
    expect(draft.original).toEqual(before[0]); expect(value.blocks).toEqual(before); expect(value.onDelete).not.toHaveBeenCalled();
  });
  it("creates only an empty manual draft and distinguishes pristine from dirty changes", () => {
    const draft = createBrSectionThreeDraft(); expect(draft.original).toBeNull();
    expect(draft.block).toMatchObject({ text: "", items: [] }); expect(draft.block.id).toBeTruthy();
    expect(isBrSectionThreeDraftDirty(draft)).toBe(false);
    expect(isBrSectionThreeDraftDirty({ ...draft, block: { ...draft.block, items: [{ id: "new", text: "" }] } })).toBe(true);
    const edit = createBrSectionThreeDraft(blocks()[0]); expect(isBrSectionThreeDraftDirty(edit)).toBe(false);
    edit.block.text += " "; expect(isBrSectionThreeDraftDirty(edit)).toBe(true);
    edit.block.text = edit.original!.text; expect(isBrSectionThreeDraftDirty(edit)).toBe(false);
  });
  it("keeps the first field multiline and passes literal title/item text only to the local draft", () => {
    const value = fieldProps(); const before = structuredClone(value.block); const tree = BrSectionThreeBlockFields(value);
    const markup = renderToStaticMarkup(createElement(BrSectionThreeBlockFields, value));
    expect(markup.indexOf("Назва блоку")).toBeLessThan(markup.indexOf("Додати задачу")); expect(markup).toContain("Продовження");
    const text = "  {{Маркер}} & <рядок>\nДруга лінія  ";
    control(tree, "Назва блоку")?.props.onChange?.({ target: { value: text } });
    expect(value.onChange).toHaveBeenLastCalledWith({ ...before, text });
    editorFor(tree, itemNumber(0, 1)).onChange({ text });
    expect(value.onChange).toHaveBeenLastCalledWith({ ...before, items: [before.items[0], { ...before.items[1], text }] });
    expect(value.block).toEqual(before);
  });
  it("adds blank local items with stable IDs and renumbers by order after deletion", () => {
    const value = fieldProps(); const before = structuredClone(value.block);
    control(BrSectionThreeBlockFields(value), "Додати задачу")?.props.onClick?.();
    const [added] = value.onChange.mock.calls[0];
    expect(added.items.slice(0, 2)).toEqual(before.items); expect(added.items[2].text).toBe(""); expect(added.items[2].id).toBeTruthy();
    control(BrSectionThreeBlockFields(value), `Видалити пункт ${itemNumber(0, 0)}`)?.props.onClick?.();
    const [removed] = value.onChange.mock.calls[1]; expect(removed.items).toEqual([before.items[1]]);
    expect(editorFor(BrSectionThreeBlockFields({ ...value, block: removed }), itemNumber(0, 0)).value.text).toBe(before.items[1].text);
    expect(value.block).toEqual(before);
  });
  it("opens the optional picker explicitly while keeping manual entry available", () => {
    const value = { ...fieldProps(), onAddItem: vi.fn() }; const before = structuredClone(value.block);
    const tree = BrSectionThreeBlockFields(value);
    expect(value.onAddItem).not.toHaveBeenCalled(); expect(value.onChange).not.toHaveBeenCalled();
    control(tree, "Додати задачу")?.props.onClick?.();
    expect(value.onAddItem).toHaveBeenCalledOnce(); expect(value.onChange).not.toHaveBeenCalled();
    control(tree, "Порожній пункт")?.props.onClick?.();
    expect(value.onChange).toHaveBeenCalledOnce();
    expect(value.onChange.mock.calls[0][0].items.at(-1)).toMatchObject({ text: "" });
    expect(value.block).toEqual(before);
  });
  it("appends selected text literally with no substitution, trimming, or mutation", () => {
    const block = blocks()[0]; const before = structuredClone(block);
    const text = "  {{Зразок}} НАЗВА_ПРИКЛАДУ & <текст> $&\nДругий рядок  ";
    const next = appendBrSectionThreeItem(block, text)!;
    expect(next.items.slice(0, block.items.length)).toEqual(before.items);
    expect(next.items.at(-1)).toMatchObject({ text }); expect(next.items.at(-1)?.id).toBeTruthy();
    expect(block).toEqual(before);
    const again = appendBrSectionThreeItem(next, text)!;
    expect(again.items.at(-1)?.text).toBe(text); expect(again.items.at(-1)?.id).not.toBe(next.items.at(-1)?.id);
  });
  it("rejects oversized or excess selected text without truncating the previous draft", () => {
    const block = blocks()[0]; const before = structuredClone(block);
    const boundary = "😀".repeat(BR_SECTION_THREE_TEXT_LIMIT / 2);
    expect(appendBrSectionThreeItem(block, boundary)?.items.at(-1)?.text).toBe(boundary);
    expect(appendBrSectionThreeItem(block, `${boundary}x`)).toBeNull(); expect(block).toEqual(before);
    const full = { ...block, items: Array.from({ length: BR_SECTION_THREE_ITEM_LIMIT }, (_, index) => ({ id: `full-${index}`, text: "" })) };
    expect(appendBrSectionThreeItem(full, "Короткий власний текст")).toBeNull();
    const value = { ...fieldProps(full), onAddItem: vi.fn() };
    control(BrSectionThreeBlockFields(value), "Додати задачу")?.props.onClick?.();
    control(BrSectionThreeBlockFields(value), "Порожній пункт")?.props.onClick?.();
    expect(value.onAddItem).not.toHaveBeenCalled(); expect(value.onChange).not.toHaveBeenCalled();
  });
  it("reuses picker content without loading during render and forwards only literal selection", () => {
    const text = "  Власний збережений текст {{без заміни}}\n  "; const onSelect = vi.fn(); const onManual = vi.fn();
    const picker: BrSectionThreeTextPicker = {
      load: vi.fn(), render: vi.fn((props) => createElement("button", { type: "button", "aria-label": "Обрати збережений текст", disabled: props.disabled, onClick: () => props.onSelect(text) }, "Обрати")),
    };
    const tree = BrSectionThreeTextPickerView({ picker, disabled: false, error: "Текст не доданий: перевищено ліміт.", onSelect, onManual });
    expect(picker.load).not.toHaveBeenCalled();
    control(tree, "Обрати збережений текст")?.props.onClick?.(); expect(onSelect).toHaveBeenCalledExactlyOnceWith(text);
    control(tree, "Порожній пункт")?.props.onClick?.(); expect(onManual).toHaveBeenCalledOnce();
    const markup = renderToStaticMarkup(tree); expect(markup).toContain('role="alert"'); expect(markup).toContain("перевищено ліміт");
    expect(markup).not.toContain('role="dialog"');
    const locked = BrSectionThreeTextPickerView({ picker, disabled: true, error: "", onSelect, onManual });
    const lockedControls = elements(locked).filter((element) => element.type === "button");
    expect(lockedControls.every((element) => element.props.disabled)).toBe(true);
    lockedControls.forEach((element) => element.props.onClick?.());
    expect(onSelect).toHaveBeenCalledOnce(); expect(onManual).toHaveBeenCalledOnce(); expect(picker.load).not.toHaveBeenCalled();
  });
  it("saves a new block in one atomic callback and retains existing IDs and values", () => {
    const previous = blocks(); const before = structuredClone(previous); const draft = createBrSectionThreeDraft();
    draft.block.text = "Власна назва"; draft.block.items.push({ id: "item-new", text: "Власний пункт" });
    const onChange = vi.fn<(blocks: BrSectionThreeBlock[]) => boolean>(() => true);
    expect(commitBrSectionThreeDraft(previous, draft, onChange)).toBe(true); expect(onChange).toHaveBeenCalledOnce();
    expect(onChange.mock.calls[0][0]).toEqual([...before, draft.block]); expect(previous).toEqual(before);
  });
  it("replaces only the edited block and reports failed commits without changing the draft", () => {
    const previous = blocks(); const before = structuredClone(previous); const draft = createBrSectionThreeDraft(previous[0]);
    draft.block.text = "Змінений текст"; draft.block.items = [draft.block.items[1]];
    const onChange = vi.fn<(blocks: BrSectionThreeBlock[]) => boolean>(() => false); const edited = structuredClone(draft);
    expect(commitBrSectionThreeDraft(previous, draft, onChange)).toBe(false);
    expect(onChange).toHaveBeenCalledOnce(); expect(onChange.mock.calls[0][0]).toEqual([draft.block, before[1]]);
    expect(draft).toEqual(edited); expect(previous).toEqual(before); expect(isBrSectionThreeDraftDirty(draft)).toBe(true);
  });
  it("does not silently replace a removed or concurrently edited block", () => {
    const previous = blocks(); const draft = createBrSectionThreeDraft(previous[0]); const onChange = vi.fn(() => true);
    expect(commitBrSectionThreeDraft(previous.slice(1), draft, onChange)).toBe(false);
    expect(commitBrSectionThreeDraft([{ ...previous[0], text: "Зміна іншого редактора" }, previous[1]], draft, onChange)).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });
  it("routes deletion through the owner and renumbers the compact list using current order", () => {
    const value = listProps(blocks());
    control(BrSectionThreeBlockList(value), `Видалити блок ${blockNumber(0)}`)?.props.onClick?.();
    expect(value.onDelete).toHaveBeenCalledWith(value.blocks[0]);
    const markup = renderToStaticMarkup(createElement(BrSectionThreeBlockList, { ...value, blocks: value.blocks.slice(1) }));
    expect(markup).toContain(`Редагувати блок ${blockNumber(0)}`); expect(markup).not.toContain(`Редагувати блок ${blockNumber(1)}`);
    expect(markup).toContain("Другий ручний текст");
  });
  it("disables all local changes and list actions while a parent operation is active", () => {
    const fields = { ...fieldProps(), disabled: true }; const list = { ...listProps(blocks()), disabled: true };
    const controls = [...elements(BrSectionThreeBlockFields(fields)), ...elements(BrSectionThreeBlockList(list))].filter((element) => ["textarea", "button"].includes(String(element.type)));
    expect(controls.every((element) => element.props.disabled)).toBe(true);
    expect(controls.filter((element) => element.type === "textarea").every((element) => element.props.maxLength === BR_SECTION_THREE_TEXT_LIMIT)).toBe(true);
    const editor = editorFor(BrSectionThreeBlockFields(fields), itemNumber(0, 0));
    expect(editor).toMatchObject({ disabled: true, max: BR_SECTION_THREE_TEXT_LIMIT });
    editor.onChange({ text: "Не застосовувати" });
    controls.forEach((element) => { element.props.onClick?.(); element.props.onChange?.({ target: { value: "Не застосовувати" } }); });
    expect(fields.onChange).not.toHaveBeenCalled(); expect(list.onAdd).not.toHaveBeenCalled(); expect(list.onEdit).not.toHaveBeenCalled(); expect(list.onDelete).not.toHaveBeenCalled();
  });
  it("enforces both addition limits before creating or committing another block/item", () => {
    const many = Array.from({ length: BR_SECTION_THREE_BLOCK_LIMIT }, (_, index) => ({ id: `block-${index}`, text: "", items: [] }));
    const list = listProps(many); const addBlock = control(BrSectionThreeBlockList(list), "Додати блок");
    expect(addBlock?.props.disabled).toBe(true); addBlock?.props.onClick?.(); expect(list.onAdd).not.toHaveBeenCalled();
    const onChange = vi.fn(() => true); expect(commitBrSectionThreeDraft(many, createBrSectionThreeDraft(), onChange)).toBe(false); expect(onChange).not.toHaveBeenCalled();
    const fields = fieldProps({ id: "block", text: "", items: Array.from({ length: BR_SECTION_THREE_ITEM_LIMIT }, (_, index) => ({ id: `item-${index}`, text: "" })) });
    const addItem = control(BrSectionThreeBlockFields(fields), "Додати задачу");
    expect(addItem?.props.disabled).toBe(true); addItem?.props.onClick?.(); expect(fields.onChange).not.toHaveBeenCalled();
  });
});

it("keeps catalog labels out of the Word text, validates new entries and reorders stable records", () => {
  const block = blocks()[0];
  const next = appendBrSectionThreeItem(block, "Зміст", " Назва з таблиці ")!;
  expect(next.items[2].label).toBe("Назва з таблиці");
  const moved = moveBrItem(next, 2, -1);
  expect(moved.items.map((item) => item.id)).toEqual([next.items[0].id, next.items[2].id, next.items[1].id]);
  expect(moveBrItem(moved, 0, -1)).toBe(moved);
  expect(blockIssue({ ...block, text: "  " })).toContain("назву");
  expect(blockIssue(appendBrSectionThreeItem(block, "  ")!)).toContain("пункт 3");
  expect(blockIssue(moved)).toBe("");
  const html = renderToStaticMarkup(createElement(BrSectionThreeBlockFields, { ...fieldProps(moved), blockIndex: 2 }));
  expect(html).toContain("Назва з таблиці");
  expect(html).toContain("3.3.2. Зміст");
  expect(html).not.toContain("3.3.2. Назва з таблиці");
});

it("changes only the selected task and keeps independent snapshots when a block is reopened", () => {
  const value = fieldProps();
  const first = fillDocumentText({ pattern: "Картка {{Екіпаж}}", crew: { id: "a", name: "Група" } }, BR_SECTION_THREE_TEXT_LIMIT);
  editorFor(BrSectionThreeBlockFields(value), "3.1.1").onChange(first);
  const [updated] = value.onChange.mock.calls[0];
  expect(updated.items[0]).toMatchObject({ text: "Картка Група", fill: first.fill });
  expect(updated.items[1]).toEqual(value.block.items[1]);
  const draft = createBrSectionThreeDraft(updated);
  draft.block.items[0].fill!.crew!.id = "b";
  expect(isBrSectionThreeDraftDirty(draft)).toBe(true);
  expect(updated.items[0].fill!.crew!.id).toBe("a");
  const incoming = structuredClone(updated);
  incoming.items[0].fill!.crew!.id = "c";
  expect(commitBrSectionThreeDraft([incoming], draft, vi.fn())).toBe(false);
});

it("reports required blank document fields but keeps unrelated text intact", () => {
  const next = appendBrSectionThreeItem(blocks()[0], "{{ПІБ}} {{Посада}} {{текст автора}}")!;
  expect(blockIssue(next)).toContain("ПІБ");
  expect(blockIssue(next)).toContain("Посада");
  expect(blockIssue(next)).not.toContain("текст автора");
});
