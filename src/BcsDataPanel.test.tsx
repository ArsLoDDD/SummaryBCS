import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import BcsDataPanel, { BcsExportTextField, BcsPositionFields, filterPersonnel, personnelPage, saveBlockCard, type BcsDataNavigation, type BcsDataTab } from "./BcsDataPanel";
import { editorPersonnelRows, normalizeEditorData, removeEditorBlock, updateEditorBlock, type BcsEditorData, type BcsPosition } from "./bcsEditorData";
import { createBattalionChild, createBlock, emptyPerson, LOCATIONS } from "./structure";
import { assignmentChoices } from "./BlockRoster";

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

it("warns when the export limit is exceeded without cutting saved or pasted text", () => {
  const input = (value: string) => renderToStaticMarkup(<BcsExportTextField label="П.І.Б." value={value} onChange={() => undefined} />);
  const atLimit = "Ї".repeat(249) + "🙂";
  expect(input(" " + atLimit + "  ")).not.toContain('role="alert"');
  const long = input(atLimit + "А");
  expect(long).toContain('aria-invalid="true"');
  expect(long).toContain('role="alert"');
  expect(long).toContain("251");
  expect(long).toContain("250");
  expect(long).toContain(atLimit + "А");
});

describe("battalion directory", () => {
  const staff = { ...createBattalionChild("staff"), id: "office", battalionStrength: 12 };
  const child = { ...createBattalionChild("staff", "independent", staff), id: "forms", name: "Канцелярія" };
  const other = { ...createBattalionChild("company1"), id: "other", name: child.name, battalionStrength: 5, battalionDisabled: true };
  const data = normalizeEditorData([staff, child, other], {
    "forms:0": { ...emptyPerson("forms"), fullName: "Перша особа", rank: "солдат", location: LOCATIONS[0] },
    "other:0": { ...emptyPerson("other"), fullName: "Друга особа" },
  });

  function panel(activeTab: BcsDataTab, battalionUnit: string) {
    return renderToStaticMarkup(<BcsDataPanel data={data} activeTab={activeTab} structureType="battalion" commanderByBlock={{}}
      battalionUnit={battalionUnit} battalionControls={<em>Основні підрозділи</em>}
      summary={{ main: [], functional: [], locations: [] }} onCommanderChange={() => undefined}
      onChange={() => undefined} onError={() => undefined} onAddBlock={() => undefined} />);
  }

  it("lists only the selected parent's children and protects the last child even if disabled", () => {
    const first = panel("blocks", "staff");
    expect(first).toContain("<em>Основні підрозділи</em>");
    expect(first).toContain('title="Окремий підрозділ"');
    expect(first.match(/class="bcs-data-row-actions"/g)).toHaveLength(2);
    expect(first).not.toContain("Єдиний внутрішній підрозділ");
    const last = panel("blocks", "company1");
    expect(last.match(/class="bcs-data-row-actions"/g)).toHaveLength(1);
    expect(last).toContain('disabled="" title="В основному підрозділі має залишитися хоча б один внутрішній підрозділ."');
    expect(last).toContain("Поза БЧС");
    expect(last).toContain('aria-label="Редагувати Канцелярія"');
    expect(() => removeEditorBlock(data, other.id)).toThrow(/Останній/);
    expect(() => updateEditorBlock(data, other.id, { battalionUnit: "staff" })).toThrow(/залишитися/);
  });

  it("searches and distinguishes same-named children across parents without hiding disabled personnel", () => {
    const markup = panel("people", "staff");
    expect(markup).not.toContain("<em>Основні підрозділи</em>");
    expect(markup).toContain('aria-label="Фільтр за основним підрозділом"');
    expect(markup).toContain("Поза БЧС: 1");
    expect(markup).not.toContain("Потрібно доповнити");
    for (const person of Object.values(data.peopleBySlot)) expect(markup).toContain(person.fullName);
    const labels = assignmentChoices(data.blocks).map(({ label }) => label);
    expect(labels).toEqual(["Штаб", "Штаб · Канцелярія", "1 РУБАК · Канцелярія (поза БЧС)"]);
    for (const label of labels) expect(markup).toContain(label);
    const rows = editorPersonnelRows(data);
    expect(filterPersonnel(rows, ["штаб", "канцелярія"], "", "").map(({ key }) => key)).toEqual(["forms:0"]);
    expect(filterPersonnel(rows, [], "", "", "company1").map(({ key }) => key)).toEqual(["other:0"]);
    expect(filterPersonnel(rows, [], "forms", "", "company1")).toEqual([]);
  });

  it("carries assignments intact while adopting destination inclusion and staffing", () => {
    const moved = updateEditorBlock(data, child.id, { battalionUnit: "company1" });
    expect(moved.peopleBySlot).toEqual(data.peopleBySlot);
    expect(moved.blocks.find((block) => block.id === child.id)).toMatchObject({
      battalionUnit: "company1", battalionDisabled: true, battalionStrength: 5,
    });
    const rows = filterPersonnel(editorPersonnelRows(moved), [], "", "", "company1");
    expect(rows.map(({ key }) => key).sort()).toEqual(["forms:0", "other:0"]);
  });
});

describe("large data tables", () => {
  function panel(data: BcsEditorData, activeTab: BcsDataTab, saved?: BcsDataNavigation) {
    return renderToStaticMarkup(<BcsDataPanel data={data} activeTab={activeTab} navigation={{ current: saved ?? null }} structureType="custom" commanderByBlock={{}}
      summary={{ main: [], functional: [], locations: [] }} onCommanderChange={() => undefined}
      onChange={() => undefined} onError={() => undefined} onAddBlock={() => undefined} />);
  }

  it("keeps display-only cards editable and occupied without increasing the personnel or attached totals", () => {
    const block = { ...createBlock("attached"), id: "a", slots: 1 };
    const person = { ...emptyPerson("a"), rank: "солдат", fullName: "ПРИКЛАД Іван", location: LOCATIONS[0], attachedFrom: "Рота А" };
    const directory = (excludeFromCounts: boolean) => normalizeEditorData([block], { "a:0": { ...person, excludeFromCounts } });
    const marked = panel(directory(true), "people");
    expect(marked).toContain('aria-label="Редагувати ПРИКЛАД Іван"');
    expect(marked).toContain("Не враховано в чисельності");
    expect(marked).not.toContain("Вільно:");
    expect(marked).toContain("Враховано: <strong>0</strong> з 1");
    expect(panel(directory(true), "blocks")).toContain("Враховано: 0");
    for (const label of ["Особовий склад", "Прикомандировані"]) {
      const badge = label + '</span><span class="bcs-data-tab-count">';
      expect(marked).toContain(badge + "0");
      expect(panel(directory(false), "people")).toContain(badge + "1");
    }
  });

  it("shows crew readiness and work status separately in the directory", () => {
    const a = createBlock("crew"), b = createBlock("crew");
    const data = normalizeEditorData([{ ...a, crewStrip: "4 прикз", readiness: "БГ" }, { ...b, readiness: "Не БГ" }, createBlock("crew")], {});
    const html = panel(data, "blocks");
    expect(html).toContain('scope="col">Смуга</th>');
    expect(html).toContain("<td>4 прикз</td>");
    expect(html).toContain('scope="col">БГ екіпажу</th>');
    expect(html.match(/>Працюючий<\/span>/gu)).toHaveLength(3);
    expect(html.match(/>БГ<\/span>/gu)).toHaveLength(1);
    expect(html.match(/>Не БГ<\/span>/gu)).toHaveLength(1);
    expect(html).toContain('>Працюючий</span></td><td><span class="bcs-data-empty">—</span>');
  });

  it("reopens the filtered page with fresh data and a separate search per tab", () => {
    const block = { ...createBlock("independent"), id: "first", name: "Відділ", slots: 151 };
    const people = Object.fromEntries(Array.from({ length: block.slots }, (_, index) => [
      "first:" + index, { ...emptyPerson("first"), position: "Посада", fullName: "ЗАПИС " + index, location: LOCATIONS[0] },
    ]));
    const data = normalizeEditorData([block], people);
    const saved: BcsDataNavigation = {
      tab: "people", requestedPage: 2, chosenBlock: "first", locationFilter: LOCATIONS[0],
      queries: { people: "Посада", blocks: "Відділ" }, unitFilter: "", kindFilter: "",
    };
    const before = panel(data, "people", saved);
    expect(before).toContain("Сторінка 2 з 2");
    expect(before).toContain("ЗАПИС 150");
    expect(before).not.toContain("ЗАПИС 149");
    expect(panel(data, "blocks", saved)).toContain('value="Відділ"');
    const updated = { ...people["first:150"], note: "Зміна у БЧС", positionIndex: "Індекс-001" };
    const current = normalizeEditorData([block], { ...people, "first:150": updated });
    expect(panel(current, "people", saved)).toContain("ЗАПИС 149");
    const firstPage = panel(current, "people", { ...saved, requestedPage: 1 });
    expect(firstPage).toContain("Зміна у БЧС");
    expect(firstPage).not.toContain("Індекс-001");
    expect(firstPage).not.toContain("Індекс посади");
  });

  it("renders only the first 150 rows, keeps totals and searches the entire directory", () => {
    const blocks = Array.from({ length: 10 }, (_, n) => ({ ...createBlock("crew"), id: "b" + n, name: "Тест " + n, slots: 2000 }));
    const data: BcsEditorData = {
      blocks, positions: [], positionByBlock: {},
      peopleBySlot: { "b9:1999": { ...emptyPerson("b9"), rank: "солдат", fullName: "ОСТАННІЙ", location: LOCATIONS[0] } },
    };
    const markup = panel(data, "people");
    expect(markup).toContain("Сторінка 1 з 134");
    expect(markup).toContain("Заповнено: <strong>1</strong> з 20000");
    expect(markup.match(/class="bcs-data-row-actions"/g)).toHaveLength(150);
    expect(markup).not.toContain("ОСТАННІЙ");

    const all = editorPersonnelRows(data);
    const last = personnelPage(all, 134);
    expect(last.offset).toBe(19950);
    expect(last.items).toHaveLength(50);
    expect(last.items[49].key).toBe("b9:1999");
    const filtered = filterPersonnel(all, ["останній", "тест"], "b9", LOCATIONS[0]);
    expect(filtered).toEqual([last.items[49]]);
    expect(personnelPage(filtered, 134)).toMatchObject({ page: 1, pages: 1, offset: 0, items: filtered });
    expect(personnelPage(all.slice(0, 150), 2).page).toBe(1);
    expect(personnelPage([], 2)).toMatchObject({ page: 1, pages: 1, offset: 0, items: [] });
  });

  it("ignores stale non-crew links in personnel, block search and position counts", () => {
    const department = { ...createBlock("department"), id: "dept", name: "Тест відділення", positionName: "МАРКЕР" };
    const data = {
      blocks: [department],
      peopleBySlot: { "dept:0": { ...emptyPerson("dept"), position: "Посада за штатом" } },
      positions: [{ id: "p", name: "МАРКЕР", bro: "", workSector: "" }],
      positionByBlock: { dept: "p" },
    };
    expect(panel(data, "blocks")).not.toContain("МАРКЕР");
    const people = panel(data, "people");
    expect(people).toContain("Посада за штатом");
    expect(people).not.toContain("МАРКЕР");
    expect(filterPersonnel(editorPersonnelRows(data), ["маркер"], "", "")).toEqual([]);
    const positions = panel(data, "positions");
    expect(positions).toContain("МАРКЕР");
    expect(positions).toContain("Без екіпажів");
    expect(positions).not.toContain(department.name);
  });

  it("keeps counts per block, shared position links and the unpaginated small directory", () => {
    const blocks = ["ALPHA", "BETA"].map((name) => ({ ...createBlock("crew"), id: name, name, positionName: "P1", slots: 1 }));
    const data = normalizeEditorData(blocks, { "ALPHA:0": { ...emptyPerson("ALPHA"), rank: "солдат", fullName: "ТЕСТ", location: LOCATIONS[0] } });
    expect(panel(data, "people")).not.toContain("Сторінки особового складу");
    const blockList = panel(data, "blocks");
    expect(blockList).toContain("Заповнено: 1");
    expect(blockList).toContain("Заповнено: 0");
    const positions = panel(data, "positions");
    expect(positions).toContain("ALPHA, BETA");
    expect(positions).toContain("Екіпажів: 2");
  });
});

describe("crew-only position field in the block card", () => {
  const first = { id: "p1", name: "ПЕРША", bro: "А", workSector: "А" };
  const second = { id: "p2", name: "ДРУГА", bro: "Б", workSector: "Б" };
  const dept = { ...createBlock("department"), id: "dept" };
  const crew = { ...createBlock("crew"), id: "crew" };
  const other = { ...createBlock("crew"), id: "other" };
  const data = normalizeEditorData([dept, crew, other], {}, [first, second], { crew: "p1", other: "p1" });

  it("applies a pending kind change before linking and drops the link on conversion back", () => {
    const asCrew = saveBlockCard(data, { ...dept, kind: "crew" }, "p1");
    expect(asCrew.positionByBlock.dept).toBe("p1");
    expect(asCrew.blocks.find((b) => b.id === "dept")?.positionName).toBe(first.name);
    const back = saveBlockCard(asCrew, dept, "p1");
    expect(back.positionByBlock).toEqual({ crew: "p1", other: "p1" });
    expect(back.blocks.find((b) => b.id === "dept")).toMatchObject({ positionName: "", bro: "", workSector: "" });
    expect(back.positions).toEqual([first, second]);
  });

  it("retains a shared position through unrelated edits, reassignment, and manual sector edits", () => {
    const edited = { ...data.blocks.find((b) => b.id === "crew")!, name: "Зміна" };
    const same = saveBlockCard(data, edited, "p1");
    expect(same.positionByBlock).toEqual(data.positionByBlock);
    expect(same.positions).toEqual(data.positions);
    const changed = saveBlockCard(same, edited, "p2");
    expect(changed.positions).toEqual(data.positions);
    expect(changed.positionByBlock).toEqual({ crew: "p2", other: "p1" });
    const sector = saveBlockCard(same, { ...edited, workSector: "В" }, "p2", true);
    expect(sector.positions).toEqual([first, { ...second, workSector: "В" }]);
    const detached = saveBlockCard(same, edited, "");
    expect(detached.positions).toEqual(data.positions);
    expect(detached.positionByBlock).toEqual({ other: "p1" });
  });
});
