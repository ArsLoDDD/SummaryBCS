import DocumentLocalities from "./DocumentLocalities";
import { createBrSectionThreeDraft, blockIssue } from "./BrSectionThreeFields";
import { editableDocumentText } from "./editableDocumentText";
import { isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { createEditorPosition, type BcsEditorData } from "./bcsEditorData";
import { createBlock, emptyPerson, personKey } from "./structure";
import CustomSelect from "./CustomSelect";
import DocumentTextEditor from "./DocumentTextEditor";
import DocumentPeopleFields from "./DocumentPeopleFields";
import { spreadsheetPattern } from "./documentPlaceholders";
import { fillDocumentText, missingFields, restoreDocumentFill, startDocumentText } from "./documentTextFields";

// Exercise the shared editor's actual selectors without a native profile.
vi.mock("./brTextCatalogWorkspace", () => ({ useBrTextCatalogState: () => ({ saving: false }) }));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useMemo: (create: () => unknown) => create(),
  useRef: (value: unknown) => ({ current: value }),
  useState: (value: unknown) => [value, () => {}],
}));

type Element = ReactElement<Record<string, unknown>>;
function nodes(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...nodes(node.props.children as ReactNode)];
}

function editor(pattern: string) {
  const ids = ["А", "Б", "В"];
  const data: BcsEditorData = {
    blocks: ids.map((id) => ({ ...createBlock("crew"), name: "Група " + id, id, slots: 1, workSector: id === "В" ? "" : "Відділ " + id })),
    positions: ids.map((id) => ({
      ...createEditorPosition(), id: "p" + id, name: "Зала " + id,
      locality: id === "В" ? "" : "Місто " + id, mgrs: id === "В" ? "" : "ТЕСТ-" + id,
    })),
    positionByBlock: Object.fromEntries(ids.map((id) => [id, "p" + id])),
    peopleBySlot: Object.fromEntries(ids.map((id) => [
      personKey(id, 0), { ...emptyPerson(id), fullName: "Редактор " + id, rank: "Ранг " + id },
    ])),
  };
  const original = structuredClone(data);
  let value = startDocumentText(spreadsheetPattern(pattern), 4000);
  const render = () => nodes(DocumentTextEditor({ value, data, disabled: false, id: "doc", label: "Текст", max: 4000,
    onChange(next) { value = next; } }));
  function check() {
    expect(restoreDocumentFill(value.fill, value.text, 4000)).toEqual(value.fill);
    expect(render().find((e) => e.props.id === "doc")?.props.value).toBe(value.text);
    expect(data).toEqual(original);
    return value.text;
  }
  function select(label: string, id: string) {
    const field = render().find((e) => e.props.label === label && e.props.rows)!;
    if (typeof field.type !== "function") throw new Error(label);
    const select = nodes((field.type as (props: unknown) => ReactNode)(field.props)).find((e) => e.type === CustomSelect)!;
    expect(select.props.options).toContainEqual(expect.objectContaining({ value: id }));
    (select.props.onChange as (id: string) => void)(id);
    return check();
  }
  function type(label: string, value: string) {
    const list = render().find((e) => e.type === DocumentLocalities);
    const controls = list ? nodes(DocumentLocalities(list.props as unknown as ComponentProps<typeof DocumentLocalities>)) : [];
    const field = [...render(), ...controls].find((e) => e.props["aria-label"] === label)!;
    (field.props.onChange as (event: unknown) => void)({ target: { value } });
    return check();
  }
  function insert(key: string) {
    const tree = render();
    const input = tree.find((e) => e.props.id === "doc")!;
    const { ref } = input as Element & { ref: { current: unknown } };
    ref.current = { selectionStart: value.text.length, selectionEnd: value.text.length };
    const menu = tree.find((e) => e.props.ariaLabel === "Інші поля шаблону")!;
    expect(menu.props.options).toContainEqual(expect.objectContaining({ value: key }));
    (menu.props.onChange as (key: string) => void)(key);
    return check();
  }
  return { select, type, insert, render, missing: () => missingFields(value.fill!), data, read: () => value };
}

describe("shared text editor", () => {
  it("keeps repeated toolbar fields separate, including when the template is reopened", () => {
    const { insert, render, read, type, missing } = editor("Автор ");
    expect(insert("person")).toBe("Автор {{Звання і ПІБ}}");
    const controls = () => render().find((e) => e.type === DocumentPeopleFields)!.props as unknown as ComponentProps<typeof DocumentPeopleFields>;
    controls().onChange([controls().people[0]]);
    type("Текст", read().text + " — ");
    expect(insert("person")).toBe("Автор Ранг А Редактор А — {{Звання і ПІБ 2}}");
    expect(missing()).toEqual(["Особа 2"]);
    expect(controls()).toMatchObject({ minimum: 2, indexed: true });
    controls().onChange(controls().people.slice(0, 2));
    expect(read().text).toBe("Автор Ранг А Редактор А — Ранг Б Редактор Б");
    expect(missing()).toEqual([]);
    const saved = "{{Звання і ПІБ 1}};\n{{Звання і ПІБ 2}}.";
    expect(spreadsheetPattern(saved)).toBe(saved);
  });

  it("offers an existing crew strip, supports manual text and replaces a previous selection", () => {
    const { select, insert, render, read, missing } = editor("{{Екіпаж}} · ");
    select("Екіпаж у тексті", "А");
    expect(insert("strip")).toBe("Група А · Відділ А");
    expect(select("Смуга у тексті", "ВІДДІЛ Б")).toBe("Група А · Відділ Б");
    expect(select("Екіпаж у тексті", "В")).toBe("Група В · {{Смуга}}");
    expect(missing()).toEqual(["Смуга"]);
    const control = render().find((e) => e.props.label === "Смуга у тексті")!;
    (control.props.onManualChange as (row: unknown) => void)({ id: "manual-field", name: "Зразок" });
    expect(read().text).toBe("Група В · Зразок");
    expect(select("Екіпаж у тексті", "Б")).toBe("Група Б · Відділ Б");
    expect(spreadsheetPattern("ТЕСТ_СМУГА / НАЗВА_СМУГИ")).toBe("{{Смуга}} / {{Смуга}}");
  });
  it("refreshes both linked fields on a group or position change, clears absent data and permits corrections", () => {
    const { select, type, missing } = editor("ТЕСТЕКІПАЖ. «ТЕСТПОЗИЦІЯ». {{Список ПІБ}}");
    expect(select("Екіпаж у тексті", "А")).toBe("Група А. «Зала А» (ТЕСТ-А), н. п. Місто А. Редактор А");
    expect(select("Екіпаж у тексті", "Б")).toBe("Група Б. «Зала Б» (ТЕСТ-Б), н. п. Місто Б. Редактор Б");
    expect(select("Позиція в тексті", "pА")).toBe("Група Б. «Зала А» (ТЕСТ-А), н. п. Місто А. Редактор Б");
    expect(select("Екіпаж у тексті", "В")).not.toMatch(/ТЕСТ-А|Місто А|Редактор Б/u);
    expect(missing()).toEqual(["Координати", "Населений пункт"]);
    type("Координати у тексті", "Вручну");
    expect(type("Населений пункт у тексті", "Місто В")).toContain("«Зала В» (Вручну), н. п. Місто В");
    expect(missing()).toEqual([]);
    expect(select("Екіпаж у тексті", "")).not.toMatch(/Вручну|Зала В|Місто В|Редактор В/u);
  });

  it("keeps the free list independent of the linked locality", () => {
    const { select, type, missing } = editor("ТЕСТЕКІПАЖ. ТЕСТПОЗИЦІЯ, ТЕСТНП. У районі ТЕСТ1, ТЕСТ2, ТЕСТ3, ТЕСТ4.");
    select("Екіпаж у тексті", "А");
    expect(missing()).toEqual(["Населені пункти"]);
    type("Кількість НП", "1");
    expect(type("НП 1", "Один")).toContain("У районі Один.");
    expect(missing()).toEqual([]);
    type("НП 1", "Один, Два\nТри; Чотири\nП’ять, Шість");
    expect(select("Екіпаж у тексті", "Б")).toContain("ТЕСТ-Б), Місто Б. У районі Один, Два, Три, Чотири, П’ять, Шість.");
  });
});

describe("numbered fields in new and saved tasks", () => {
  const labels = Array.from({ length: 5 }, (_, i) => "{{Значення " + (i + 1) + "}}").join(", ");
  const pattern = "Перелік населених пунктів " + labels
    + ". «{{Позиція}}» (37U BR 00000 00000), {{Населений пункт}}. {{Екіпаж}}.";
  it("opens legacy items as editable lists without overwriting the original block", () => {
    const { data } = editor("");
    const old = fillDocumentText({
      pattern, position: { id: "pБ", name: "Зала Б" }, locality: "Місто Б",
      crew: { id: "Б", name: "Група Б" }, extra1: "Перше", extra3: "Третє",
    }, 4000);
    const block = { id: "b", text: "Перелік", items: [{ id: "old", ...old }] };
    const saved = structuredClone(block);
    const draft = createBrSectionThreeDraft(block, data);
    const item = draft.block.items[0];
    expect(item.text).toBe("Перелік населених пунктів Перше, {{НП 2}}, Третє, {{НП 4}}. «Зала Б» (ТЕСТ-Б), Місто Б. Група Б.");
    expect(item.fill?.coordinates).toBe("ТЕСТ-Б");
    expect(item.fill?.pattern).not.toContain("Значення");
    expect(blockIssue(draft.block)).toContain("НП 2, 4");
    expect(restoreDocumentFill(item.fill, item.text, 4000)).toEqual(item.fill);
    expect(editableDocumentText(item, 4000, data)).toBe(item);
    expect(block).toEqual(saved);
    expect(draft.original).toEqual(saved);
    expect(restoreDocumentFill(old.fill, old.text, 4000)).toEqual(old.fill);
  });

  it("keeps exactly the requested number of slots, with stable names and a round trip", () => {
    const { select, type, missing, read } = editor(pattern);
    expect(read().text.match(/\{\{НП \d+\}\}/gu)).toHaveLength(4);
    expect(read().text).not.toContain("Значення");
    expect(type("Кількість НП", "6").match(/\{\{НП \d+\}\}/gu)).toHaveLength(6);
    expect(select("Екіпаж у тексті", "Б")).toContain("«Зала Б» (ТЕСТ-Б), Місто Б");
    expect(missing()).toEqual(["Населені пункти"]);
    const six = ["Перший", "Другий", "Третій", "Четвертий", "П’ятий", "Шостий"];
    six.forEach((name, index) => type("НП " + (index + 1), name));
    expect(select("Екіпаж у тексті", "А")).toBe("Перелік населених пунктів " + six.join(", ")
      + ". «Зала А» (ТЕСТ-А), Місто А. Група А.");
    expect(missing()).toEqual([]);
    expect(read().fill).not.toHaveProperty("localityCount");
    expect(type("Кількість НП", "2")).toContain("пунктів Перший, Другий.");
    expect(type("Кількість НП", "1")).toContain("пунктів Перший.");
    expect(type("НП 1", "")).toContain("пунктів {{НП 1}}.");
    expect(missing()).toEqual(["Населені пункти"]);
  });

  it("does not guess a missing directory row or change unrelated literal text", () => {
    const { data } = editor("");
    const value = fillDocumentText({ pattern, position: { id: "gone", name: "Зала Б" } }, 4000);
    const next = editableDocumentText(value, 4000, data);
    expect(next.text).toContain("«Зала Б» ({{Координати}})");
    expect(next.text).not.toContain("ТЕСТ-Б");
    const literal = fillDocumentText({ pattern: "«{{Позиція}}» (Дані автора)", position: { id: "pА", name: "Зала А" } }, 4000);
    expect(editableDocumentText(literal, 4000, data)).toBe(literal);
    expect(editableDocumentText({ text: "Пояснення (37U BR 00000 00000)" }, 4000, data).text)
      .toBe("Пояснення (37U BR 00000 00000)");
  });
});
