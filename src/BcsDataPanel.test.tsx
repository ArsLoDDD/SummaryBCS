import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import BcsDataPanel, { BcsExportTextField, BcsPositionFields, filterPersonnel, personnelPage, type BcsDataTab } from "./BcsDataPanel";
import { editorPersonnelRows, normalizeEditorData, type BcsEditorData, type BcsPosition } from "./bcsEditorData";
import { createBlock, emptyPerson, LOCATIONS } from "./structure";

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

describe("large data tables", () => {
  function panel(data: BcsEditorData, activeTab: BcsDataTab) {
    return renderToStaticMarkup(<BcsDataPanel data={data} activeTab={activeTab} structureType="custom" commanderByBlock={{}}
      summary={{ main: [], functional: [], locations: [] }} onCommanderChange={() => undefined}
      onChange={() => undefined} onError={() => undefined} onAddBlock={() => undefined} />);
  }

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

  it("keeps counts per block, shared position links and the unpaginated small directory", () => {
    const blocks = ["ALPHA", "BETA"].map((name) => ({ ...createBlock("crew"), id: name, name, positionName: "P1", slots: 1 }));
    const data = normalizeEditorData(blocks, { "ALPHA:0": { ...emptyPerson("ALPHA"), rank: "солдат", fullName: "ТЕСТ", location: LOCATIONS[0] } });
    expect(panel(data, "people")).not.toContain("Сторінки особового складу");
    const blockList = panel(data, "blocks");
    expect(blockList).toContain("Заповнено: 1");
    expect(blockList).toContain("Заповнено: 0");
    const positions = panel(data, "positions");
    expect(positions).toContain("ALPHA, BETA");
    expect(positions).toContain("Підрозділів: 2");
  });
});
