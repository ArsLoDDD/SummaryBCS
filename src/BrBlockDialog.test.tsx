import { Children, isValidElement, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import BrSectionThreeFields, { BrSectionThreeBlockFields, BrSectionThreeBlockList } from "./BrSectionThreeFields";
import { EditorDialog } from "./EditorDialog";
import { notifyTransient } from "./notifications";
import { fillDocumentText } from "./documentTextFields";

// Let the dialog keep its working state between actual add, edit and submit callbacks.
const hooks = vi.hoisted(() => ({ cursor: 0, slots: [] as unknown[] }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useEffect: () => {},
  useState(initial: unknown) {
    const slot = hooks.cursor++;
    if (slot >= hooks.slots.length) hooks.slots.push(initial);
    return [hooks.slots[slot], (update: unknown) => {
      hooks.slots[slot] = typeof update === "function" ? update(hooks.slots[slot]) : update;
    }];
  },
}));
vi.mock("./notifications", () => ({ notifyTransient: vi.fn() }));

function child<T extends typeof EditorDialog | typeof BrSectionThreeBlockList | typeof BrSectionThreeBlockFields>(
  tree: ReactNode, type: T,
): ComponentProps<T> {
  for (const node of Children.toArray(tree)) {
    if (isValidElement<ComponentProps<T>>(node) && node.type === type) return node.props;
  }
  throw new Error("Missing " + type.name);
}

it("notifies about incomplete fields and rejected saves while keeping the block open without a second picker", () => {
  const personnel = { blocks: [], positions: [], peopleBySlot: {}, positionByBlock: {} };
  const onChange = vi.fn(() => false);
  const render = () => {
    hooks.cursor = 0;
    return BrSectionThreeFields({ blocks: [], personnel, disabled: false, onChange }).props.children;
  };
  child(render(), BrSectionThreeBlockList).onAdd();
  const dialog = () => child(render(), EditorDialog);
  const fields = () => child(dialog().children, BrSectionThreeBlockFields);
  const submit = () => dialog().onSubmit({ preventDefault() {}, stopPropagation() {} } as FormEvent<HTMLFormElement>);
  const block = { ...fields().block, text: "Контроль", items: [{ id: "item", ...fillDocumentText({ pattern: "{{Підрозділ}}" }, 4000) }] };
  fields().onChange(block);
  submit();
  expect(notifyTransient).toHaveBeenCalledExactlyOnceWith("error", "У пункті 1 заповніть поля «Підрозділ».");
  expect(onChange).not.toHaveBeenCalled();
  expect(fields().block).toEqual(block);
  expect(Children.toArray(dialog().children)).toHaveLength(1);
  fields().onChange({ ...block, items: [{ id: "item", text: "Готово" }] });
  submit();
  expect(notifyTransient).toHaveBeenLastCalledWith("error", expect.stringContaining("Не вдалося зберегти блок"));
  expect(fields().block.items[0].text).toBe("Готово");
  expect(onChange).toHaveBeenCalledExactlyOnceWith([fields().block]);
  onChange.mockReturnValue(true);
  submit();
  expect(Children.toArray(render())).toHaveLength(1);
});
