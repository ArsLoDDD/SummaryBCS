import { isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import JournalDayEditor from "./JournalDayEditor";
import { createJournalSheet, type JournalSheet } from "./journalSheet";
import { createPbdEvent, createPbdWorkspace } from "./pbdModel";
import ReportDateControl from "./ReportDateControl";
import ManualDocumentPreview from "./ManualDocumentPreview";

const hooks = vi.hoisted(() => ({ cursor: 0, slots: [] as unknown[] }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useEffect() {},
  useMemo: (factory: () => unknown) => factory(),
  useState(initial: unknown) {
    const i = hooks.cursor++;
    if (i >= hooks.slots.length) hooks.slots.push(initial);
    return [hooks.slots[i], (value: unknown) => { hooks.slots[i] = value; }];
  },
}));

interface Props {
  children?: ReactNode;
  "aria-label"?: string;
  type?: string;
  value?: string;
  disabled?: boolean;
  onClick?: () => void;
  onChange?: (event: { target: { value: string } }) => void;
  journalSheet?: JournalSheet;
}
function nodes(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!isValidElement<Props>(node)) return [];
  return [node, ...nodes(node.props.children)];
}
const date = "2026-12-31";

function view() {
  hooks.slots.length = 0;
  const reports = createPbdWorkspace(date);
  reports.days[date].values.composition_changes = "Вихідний текст";
  const sheet = createJournalSheet(date, reports.days[date]);
  sheet.fields["1"] = "Внесено вручну";
  const onEdit = vi.fn<(next: JournalSheet) => boolean>(() => true);
  const props: ComponentProps<typeof JournalDayEditor> = { date, native: true, reports, entries: [], disabled: false,
    sheets: { [date]: sheet }, onEdit(next) {
      if (!onEdit(next)) return false;
      props.sheets = { [date]: next };
      return true;
    },
    onSaveAs: vi.fn(), onDate: vi.fn(), onOpenFolder: vi.fn(), onOpenPbd: vi.fn(), onShowEntries: vi.fn(),
  };
  function render() {
    hooks.cursor = 0;
    const tree = nodes(JournalDayEditor(props));
    const find = (predicate: (element: ReactElement<Props>) => boolean) => {
      const result = tree.find(predicate);
      if (!result) throw new Error("Missing journal control");
      return result.props;
    };
    return {
      sourceLinks: tree.filter((el) => el.type === "button" && Array.isArray(el.props.children) && el.props.children.includes("ПБД")),
      time: find((el) => el.type === "input" && el.props.type === "time"),
      field: find((el) => el.type === "textarea" && !!el.props["aria-label"]?.startsWith("5. ")),
      preview: find((el) => el.type === ManualDocumentPreview).journalSheet!,
      calendar: find((el) => el.type === ReportDateControl),
      action: (label: string) => find((el) => el.type === "button" &&
        (Array.isArray(el.props.children) ? el.props.children.includes(label) : el.props.children === label)),
    };
  }
  return { render, props, onEdit };
}

it("uses the latest sheet for Word and Save As and returns just one section to the source", () => {
  const { render, props, onEdit } = view();
  expect(render().preview.fields["1"]).toBe("Внесено вручну");
  expect(onEdit).not.toHaveBeenCalled();
  render().field.onChange!({ target: { value: "Ручний текст\nза дату" } });
  expect(onEdit).toHaveBeenCalledTimes(1);
  render().action("Замінити лише цей пункт").onClick!();
  const { preview, action } = render();
  expect(preview.fields).toMatchObject({ "1": "Вихідний текст", "5": "Ручний текст\nза дату" });
  action("Зберегти як…").onClick!();
  action("Відкрити папку").onClick!();
  expect(props.onSaveAs).toHaveBeenCalledExactlyOnceWith(preview);
  expect(props.onOpenFolder).toHaveBeenCalledOnce();
  expect(onEdit).toHaveBeenCalledTimes(2);
});

it("keeps partial times out of the stored sheet and retains rejected changes for another attempt", () => {
  const { render, onEdit } = view();
  render().time.onChange!({ target: { value: "" } });
  expect(render().time.value).toBe("");
  expect(render().calendar.disabled).toBe(true);
  expect(render().action("Зберегти як…").disabled).toBe(true);
  expect(onEdit).not.toHaveBeenCalled();
  render().time.onChange!({ target: { value: "09:07" } });
  expect(render().preview.time).toBe("09:07");
  onEdit.mockReturnValueOnce(false);
  render().field.onChange!({ target: { value: "Виправлення" } });
  expect(render().field.value).toBe("Виправлення");
  expect(render().calendar.disabled).toBe(true);
  render().action("Повторити збереження").onClick!();
  expect(render().calendar.disabled).toBe(false);
  expect(render().field.value).toBe("Виправлення");
});

it("links each report and refreshes the Word preview after a calendar rollover", () => {
  const { render, props } = view();
  props.sheets = undefined;
  expect(render().sourceLinks).toHaveLength(1);
  const next = "2027-01-01";
  const report = createPbdWorkspace(next).days[next];
  props.reports!.days[next] = report;
  expect(render().sourceLinks).toHaveLength(1);
  report.events = [{ ...createPbdEvent(date), time: "21:00", text: "Вечірній запис" }];
  const { sourceLinks, preview, action } = render();
  expect(sourceLinks).toHaveLength(2);
  for (const link of sourceLinks) link.props.onClick!();
  expect(props.onOpenPbd).toHaveBeenNthCalledWith(1, date);
  expect(props.onOpenPbd).toHaveBeenNthCalledWith(2, next);
  expect(preview.fields["6.2"]).toContain("Вечірній запис");
  action("Зберегти як…").onClick!();
  expect(props.onSaveAs).toHaveBeenCalledWith(preview);
});
