import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import BcsWorkspace from "./BcsWorkspace";
import CrewBcsSheet from "./CrewBcsSheet";
import { normalizeEditorData, type BcsPosition } from "./bcsEditorData";
import { crewBcsModel, crewBcsName, type CrewBcsSource } from "./crewBcs";
import { crewFlightData, projectFlightPlan } from "./flightPlan";
import { changeCrewDay, restoreCrewBcsDays, type CrewBcsDays } from "./crewBcsDays";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { createBlock, emptyPerson, personKey } from "./structure";

function source(): CrewBcsSource {
  const positions: BcsPosition[] = ["1", "2", "3"].map((id) => ({
    id, name: "Позиція " + id, bro: "БРО " + id, broUnit: id === "1" ? "Підрозділ БРО" : "",
    workSector: id === "3" ? "Смуга Б" : "А", locality: "Район " + id, mgrs: "КОД-" + id,
  }));
  const blocks = ["a", "b", "c", "d", "e"].map((id) => ({
    ...createBlock("crew"), id, crewStrip: id === "d" ? "4 прикз" : "119 обр ТрО", status: id === "e" ? "Не активний" : "Працюючий", name: "Екіпаж " + id, uavName: "Модель " + id,
  }));
  const data = normalizeEditorData([...blocks, createBlock("department")], {
    [personKey("a", 0)]: { ...emptyPerson("a"), fullName: "Приховане ім’я" },
  }, positions, { a: "1", b: "2", c: "1", d: "3", e: "2" });
  return { data, unitName: "Підрозділ А", reportDate: "2026-12-25", flightPlanByBlock: {
    a: crewFlightData({ areaPoints: ["Пункт А", "Пункт Б"], routePoints: ["Інший пункт"], aircraft: [
      { id: "1", name: "Модель 1", serialNumbers: ["001"] }, { id: "2", name: "Модель 2", serialNumbers: ["002"] },
      { id: "3", name: "модель 1", serialNumbers: [] },
    ] }),
    b: crewFlightData({ area: "Пункт В", boardNumber: "003" }),
    c: crewFlightData({ aircraft: [] }),
    e: crewFlightData({ included: false }),
  } };
}

describe("БЧС Екіпажі", () => {
  it("adds a cell per named crew member only by request, using flight-plan ranks and initials", () => {
    const input = source();
    const first = input.data.blocks.find((block) => block.id === "a")!;
    first.slots = 3;
    input.data.peopleBySlot = {
      "a:0": { ...emptyPerson("a"), rank: "старший солдат", fullName: "Приклад Іван Петрович", callsign: "Позивний" },
      "a:1": { ...emptyPerson("a"), rank: "молодший сержант", fullName: "Зразок О.М." },
      "a:2": { ...emptyPerson("a"), rank: "лейтенант", fullName: " " },
      "e:0": { ...emptyPerson("e"), rank: "капітан", fullName: "Тест Марія Василівна" },
    };
    const before = structuredClone(input);
    const usual = crewBcsModel(input);
    const model = crewBcsModel({ ...input, withPersonnel: true });
    const roster = ["мол. серж. ЗРАЗОК О.М.", "ст. сол. ПРИКЛАД І.П."];
    expect(usual.sections.every((section) => !("personnel" in section))).toBe(true);
    expect(model.sections.map((section) => section.personnel)).toEqual([[roster, [], []], [[]], [["кап. ТЕСТ М.В."]]]);
    expect(model.sections).toMatchObject(usual.sections);
    expect(JSON.stringify(model.sections)).not.toMatch(/Позивний|Петрович|00[123]/u);
    expect(input).toEqual(before);
    const html = renderToStaticMarkup(<CrewBcsSheet model={model} reportDate={input.reportDate}
      setWithPersonnel={() => {}} setReportDate={() => {}} battalion={false} disabled={false}
      setUnit={() => {}} memory={new Map()} onChange={() => {}} />);
    expect(html).toMatch(/type="checkbox"[^>]*checked=""\/>З ОС/);
    expect(html.match(/>Особовий склад</g)).toHaveLength(3);
    expect(html).toContain("<div>" + roster.join("</div><div>") + "</div>");
    expect(html).toContain("кап. ТЕСТ М.В.");
    input.data.blocks.forEach((block) => { block.battalionUnit = block.id === "a" ? "company1" : "company2"; });
    const single = crewBcsModel({ ...input, withPersonnel: true }, "1 РУБАК");
    expect(single.sections.map((section) => section.personnel)).toEqual([[roster]]);
    expect(JSON.stringify(single.sections)).not.toContain("ТЕСТ М.В.");
  });

  it("reads the live position and the entire work area without rewriting the plan or leaking serials", () => {
    const input = source();
    const snapshot = structuredClone(input);
    const project = () => projectFlightPlan({ ...input, commanderByBlock: {} }, input.reportDate);
    const plan = project();
    const model = crewBcsModel(input);
    expect(model.issue).toBe("");
    expect(model.sections.map((s) => s.title)).toEqual(["Смуга 119 обр ТрО", "Смуга 4 прикз", "Екіпажі, що формуються, та неактивні екіпажі"]);
    const [first, second, rest] = model.sections;
    expect(first.rows[0]).toEqual(["Підрозділ А", "ФПВ", "КОД-1", "ПОЗИЦІЯ 1", "", "ЕКІПАЖ A", "БЧ",
      "Модель 1 (ФПВ)\nМодель 2 (ФПВ)", "", "Підрозділ БРО", "Район 1", "Пункт А, Пункт Б", ""]);
    expect(first.rows[2].slice(7, 12)).toEqual(["Модель b (ФПВ)", "", "БРО 2", "Район 2", "Пункт В"]);
    expect(first.rows[1][7]).toBe("");
    expect(second.rows[0][5]).toBe("ЕКІПАЖ D");
    expect(rest.rows).toEqual([["Підрозділ А", "ФПВ", "ЕКІПАЖ E", "", "Модель e (ФПВ)", ""]]);
    expect(JSON.stringify(model.sections)).not.toMatch(/Приховане|Інший пункт|00[123]/u);
    expect(project()).toEqual(plan);
    expect(input).toEqual(snapshot);
  });

  it("uses only the crew strip even if a shared position has a valid strip in its sector or BRO", () => {
    const input = source();
    input.data.positions[0].workSector = "Смуга 22 ОМБр";
    input.data.positions[0].bro = "115 обр ТрО";
    input.data.blocks.find((b) => b.id === "c")!.crewStrip = "105 обр ТрО";
    delete input.data.blocks.find((b) => b.id === "b")!.crewStrip;
    const model = crewBcsModel(input);
    expect(model.sections.slice(0, -1).map((s) => s.title)).toEqual([
      "Смуга 119 обр ТрО", "Смугу не вказано", "Смуга 105 обр ТрО", "Смуга 4 прикз",
    ]);
    expect(model.groups.map((group) => group.map((e) => e.id))).toEqual([["a"], ["b"], ["c"], ["d"], ["e"]]);
    expect(model.footerLabel).toBe("ЗАГАЛЬНА КІЛЬКІСТЬ ЕКІПАЖІВ - 5");
  });

  it("uses one type per model, preserves distinct names, and skips missing types and empty models", () => {
    const input = source();
    const crew = (id: string) => input.data.blocks.find((b) => b.id === id)!;
    crew("a").uavType = "Коптер";
    input.flightPlanByBlock!.a.aircraft = [
      { id: "1", name: "Модель А ( коптер )", serialNumbers: ["secret"] },
      { id: "2", name: "модель а", serialNumbers: [] },
      { id: "3", name: "Модель Б (нічна)", serialNumbers: [] },
      { id: "4", name: " ", serialNumbers: ["secret"] },
    ];
    crew("b").uavType = "";
    crew("e").uavType = "Літаковий Розвідувальний";
    crew("e").uavName = "Зразок А\r\nЗразок Б";
    const [full, , compact] = crewBcsModel(input).sections;
    expect(full.rows[0][7]).toBe("Модель А (Коптер)\nМодель Б (нічна) (Коптер)");
    expect(full.rows[1][7]).toBe("");
    expect(full.rows[2][7]).toBe("Модель b");
    expect(compact.rows[0][4]).toBe("Зразок А (Літаковий Розвідувальний)\nЗразок Б (Літаковий Розвідувальний)");
    expect(compact.rows[0][1]).toBe("Літаковий Розвідувальний");
  });

  it("counts one position for non-adjacent crews, independently of identical display names", () => {
    const input = source();
    input.data.positions[1].name = input.data.positions[0].name;
    const model = crewBcsModel(input);
    expect([model.planned, model.positions, model.entries.length]).toEqual([4, 3, 5]);
    const [group] = model.sections;
    expect(group.totals[0]).toMatchObject({ count: 2, crewCount: 3 });
    for (const col of [2, 3, 4]) expect(group.merges).toContainEqual({ col, first: 0, last: 1 });
    expect(group.rows[1].slice(2, 5)).toEqual(["", "", ""]);
    expect(group.rows[2][2]).toBe("КОД-2");
  });

  it("does not merge different unnamed positions or infer readiness from the plan", () => {
    const input = source();
    input.data = normalizeEditorData(["A", "B"].map((name) => ({ ...createBlock("crew"), name })), {});
    const result = crewBcsModel(input);
    const [only] = result.sections;
    expect(only.title).toBe("Смугу не вказано");
    expect(only.merges.every((m) => m.col < 2)).toBe(true);
    expect(only.totals[0]).toMatchObject({ count: 0, crewCount: 2 });
    expect(only.rows.every((row) => !row[4] && row[6] === "БЧ" && !row[8])).toBe(true);
    expect(result.missing).toBe(2);
  });

  it("respects deliberate inclusion and exclusion independently of working status", () => {
    const input = source();
    input.data.blocks.find((b) => b.id === "d")!.status = "Формується";
    input.flightPlanByBlock!.c.included = false;
    input.flightPlanByBlock!.d = crewFlightData({ included: true });
    const model = crewBcsModel(input);
    expect(model.entries.filter((e) => e.included).map((e) => e.id)).toEqual(["a", "b", "d"]);
    expect(model.sections[0].rows[1][6]).toBe("Відпочинок після БЧ");
    expect(model.active).toBe(3);
    expect(model.planned).toBe(2);
    expect(model.sections.at(-1)?.rows.map((row) => row[2])).toEqual(["ЕКІПАЖ D", "ЕКІПАЖ E"]);
  });

  it.each(["1 РУБАК", "ІСВ"])("uses just %s in the full and compact crew tables and file name but totals all crews under the parent names", (unit) => {
    const input = { ...source(), unitName: `  ${unit}  `, seniorUnitShortName: "  000 ББпС  ", regimentShortName: "  00  пБпС  " };
    const before = projectFlightPlan({ ...input, commanderByBlock: {} }, input.reportDate);
    const model = crewBcsModel(input);
    expect(model.sections.some((section) => section.compact)).toBe(true);
    for (const section of model.sections) expect(section.rows[0][0]).toBe(unit);
    expect(model.unitName).toBe(unit);
    expect(model.footerLabel).toBe("ЗАГАЛЬНА КІЛЬКІСТЬ ЕКІПАЖІВ 000 ББпС 00 пБпС - 5");
    expect(model.units).toEqual([unit]);
    expect(crewBcsName(model.unitName, input.reportDate)).toBe(`БЧС Екіпажі ${unit} 25.12.2026.xlsx`);
    expect(projectFlightPlan({ ...input, commanderByBlock: {} }, input.reportDate)).toEqual(before);
  });

  it("removes a legacy battalion from a crew report without changing unrelated parentheses", () => {
    const input = { ...source(), unitName: "000 ББпС (1 РУБАК)" };
    for (const seniorUnitShortName of [undefined, "  ", "000 ББпС"]) {
      const model = crewBcsModel({ ...input, seniorUnitShortName });
      for (const section of model.sections) expect(section.rows[0][0]).toBe("1 РУБАК");
      expect(model.footerLabel).toBe("ЗАГАЛЬНА КІЛЬКІСТЬ ЕКІПАЖІВ 000 ББпС - 5");
      expect(model.unitName).toBe("1 РУБАК");
    }
    expect(crewBcsModel({ ...input, unitName: "Група (нічна)" }).unitName).toBe("Група (нічна)");
    expect(crewBcsModel({ ...input, unitName: "Бат (А) (Група (нічна))", seniorUnitShortName: "Бат (А)" }).unitName)
      .toBe("Група (нічна)");
  });

  it("supports a single battalion unit and excludes disabled units", () => {
    const input = source();
    input.unitName = "000 ББпС";
    input.seniorUnitShortName = "Старший підрозділ батальйону";
    input.data.blocks.forEach((block) => {
      block.battalionUnit = block.id === "a" ? "company1" : block.id === "c" ? "company3" : "company2";
      block.battalionDisabled = block.id === "c";
    });
    expect(crewBcsModel(input).units).toEqual(["1 РУБАК", "2 РУБАК"]);
    expect(crewBcsModel(input).entries).toHaveLength(4);
    const one = crewBcsModel(input, "1 РУБАК");
    expect(one.unitName).toBe("1 РУБАК");
    expect(one.sections[0].rows[0][0]).toBe("1 РУБАК");
    expect(one.entries).toHaveLength(1);
    expect(one.footerLabel).toBe("ЗАГАЛЬНА КІЛЬКІСТЬ ЕКІПАЖІВ 000 ББпС Старший підрозділ батальйону - 1");
    expect(crewBcsModel(input).footerLabel).toBe("ЗАГАЛЬНА КІЛЬКІСТЬ ЕКІПАЖІВ 000 ББпС Старший підрозділ батальйону - 4");
    expect(JSON.stringify(crewBcsModel(input).sections)).not.toContain("000 ББпС");
    const two = crewBcsModel(input, "2 РУБАК");
    expect(two.sections.some((section) => section.compact)).toBe(true);
    for (const section of two.sections) expect(section.rows[0][0]).toBe("2 РУБАК");
    const disabled = crewBcsModel(input, "3 РУБАК");
    expect(disabled.issue).toContain("Немає екіпажів");
    expect(disabled.sections).toEqual([]);
  });

  it("uses the BCS date and a safe file name, blocks an empty roster", () => {
    const input = source();
    expect(crewBcsName("А/Б", input.reportDate)).toBe("БЧС Екіпажі А-Б 25.12.2026.xlsx");
    expect(new TextEncoder().encode(crewBcsName("Ї".repeat(260), input.reportDate)).length).toBeLessThanOrEqual(255);
    expect(crewBcsModel({ ...input, unitName: "" }).issue).toContain("підрозділу");
    expect(crewBcsModel({ ...input, reportDate: "" }).issue).toContain("дату");
    expect(crewBcsModel({ ...input, data: normalizeEditorData([], {}) }).issue).toContain("Немає екіпажів");
  });

  it("renders separate personnel and crew switches, both layouts and no flight-plan editor", () => {
    const screen = renderToStaticMarkup(<BcsWorkspace variant="editor" view="bcs" />);
    expect(screen).toContain("БЧС ОС");
    expect(screen).toContain("БЧС Екіпажі");
    expect(renderToStaticMarkup(<BcsWorkspace variant="editor" view="data" />)).not.toContain("БЧС Екіпажі");
    const input = source();
    input.seniorUnitShortName = "000 ББпС";
    input.data.blocks.find((block) => block.id === "a")!.readiness = "БГ";
    input.data.blocks.find((block) => block.id === "c")!.readiness = "Не БГ";
    const model = crewBcsModel(input);
    const exported = structuredClone(model.sections);
    const html = renderToStaticMarkup(<CrewBcsSheet model={model} reportDate={input.reportDate}
      setWithPersonnel={() => {}}
      setReportDate={() => {}} battalion={false} disabled={false} setUnit={() => {}} memory={new Map()} onChange={() => {}} />);
    expect(html).toContain("Район і напрямок роботи");
    expect(html).toContain("З ОС");
    expect(html).not.toMatch(/Особовий склад|ПРИХОВАНЕ/u);
    expect(html).toContain("Модель 1 (ФПВ)\nМодель 2 (ФПВ)");
    expect(html).toContain("Модель e (ФПВ)");
    expect(html).not.toContain("<small>ФПВ</small>");
    expect(html).not.toMatch(/rowspan=|colspan=|Масштаб БЧС|crew-bcs-paper/i);
    expect(html.match(/<th scope="row">/g)).toHaveLength(5);
    expect(html.match(/<textarea/g)).toHaveLength(5);
    expect(html.match(/aria-label="Ротація · /g)).toHaveLength(4);
    expect(html).toContain('<strong class="crew-bcs-footer">ЗАГАЛЬНА КІЛЬКІСТЬ ЕКІПАЖІВ 000 ББпС - 5</strong>');
    expect(html.match(/<small>Підрозділ А<\/small>/g)).toHaveLength(5);
    expect(html.match(/КОД-1/g)).toHaveLength(2);
    expect(html.match(/>Боєздатна</g)).toHaveLength(2);
    expect(html).toContain("Не активний");
    expect(model.sections).toEqual(exported);
    expect(model.sections.map((s) => s.rows[0].length)).toEqual([13, 13, 6]);
    expect(model.sections[0].rows[1].slice(2, 5)).toEqual(["", "", ""]);
    expect(html).toContain("Екіпажі, що формуються, та неактивні екіпажі");
    expect(html).not.toContain("Включити екіпаж у план польотів");
  });
});

describe("Готовність, ротація і примітки", () => {
  it.each([
    ["БГ", "Не БГ", "Боєздатна"], ["Не БГ", "БГ", "Боєздатна"],
    ["Не БГ", "Не БГ", "Небоєздатна"], [undefined, "БГ", "Боєздатна"],
    [undefined, "Не БГ", ""], ["Не БГ", undefined, ""], [undefined, undefined, ""],
  ] as const)("combines %s and %s only once → %s", (a, c, expected) => {
    const input = source();
    for (const b of input.data.blocks) {
      if (b.id === "a") b.readiness = a;
      if (b.id === "c") b.readiness = c;
      if (b.id === "e") b.readiness = "Не БГ";
    }
    const [section, , remainder] = crewBcsModel(input).sections;
    expect(section.rows[0][4]).toBe(expected);
    expect(section.rows[1][4]).toBe("");
    expect(section.totals[1].count).toBe(Number(expected === "Боєздатна"));
    expect(section.totals[2].count).toBe(Number(expected === "Небоєздатна"));
    expect(section.totals[1].crewCount).toBe([a, c].filter((s) => s === "БГ").length);
    expect(section.totals[2].crewCount).toBe([a, c].filter((s) => s === "Не БГ").length);
    expect(remainder.rows[0][3]).toBe("Небоєготовий");
    expect(remainder.totals[1].crewCount).toBe(1);
  });

  it("keeps notes by stable ID and pairs both crews for one date, even after draft recovery", () => {
    const input = source();
    const date = input.reportDate;
    input.data.blocks.find((b) => b.id === "a")!.readiness = "БГ";
    input.flightPlanByBlock!.c.included = false;
    const snapshot = structuredClone(input);
    let days: CrewBcsDays = changeCrewDay({}, date, { id: "c", partner: "a", time: "19:00" });
    days = changeCrewDay(days, date, { id: "e", note: "Примітка до скороченої таблиці" });
    days = changeCrewDay(days, date, { id: "a", note: "Перший рядок\nДругий рядок" });
    days = changeCrewDay(days, "2026-12-26", { id: "a", note: "Інша дата" });
    const draft = { version: 1, ...input.data, structureType: "company", authorizedStrength: 15, reportDate: date,
      unitName: input.unitName, crewBcsDays: days, flightPlanByBlock: input.flightPlanByBlock };
    const restored = restoreWorkspaceDraft(JSON.parse(JSON.stringify(draft)))!;
    expect(restored.draft.crewBcsDays).toEqual(days);
    expect(restored.data.blocks.find((b) => b.id === "a")!.readiness).toBe("БГ");
    const model = crewBcsModel({ ...input, data: restored.data, day: restored.draft.crewBcsDays![date] });
    expect(model.sections[0].rows.map((r) => r[6])).toEqual(["Ротація 19:00", "Ротація 19:00", "БЧ"]);
    expect(model.sections[0].rows[0][12]).toBe("Перший рядок\nДругий рядок");
    expect(model.sections[2].rows[0][5]).toBe("Примітка до скороченої таблиці");
    expect(input).toEqual(snapshot);
    const cleared = changeCrewDay(days, date, { id: "a", partner: "", time: "" });
    const after = crewBcsModel({ ...input, day: cleared[date] });
    expect(after.sections[0].rows.map((r) => r[6])).toEqual(["БЧ", "Відпочинок після БЧ", "БЧ"]);
    expect(cleared[date].notes).toEqual(days[date].notes);
    expect(cleared["2026-12-26"].notes.a).toBe("Інша дата");
  });

  it("rejects duplicate partners, unknown times, self-pairs and orphaned rotation markers", () => {
    const date = "2026-02-01";
    const ids = new Set(["a", "b", "c"]);
    const days = changeCrewDay({}, date, { id: "a", partner: "b", time: "00:00" });
    expect(changeCrewDay(days, date, { id: "c", partner: "b", time: "17:22" })).toBe(days);
    expect(changeCrewDay(days, date, { id: "a", partner: "a", time: "12:30" })).toBe(days);
    expect(changeCrewDay(days, date, { id: "a", partner: "c", time: "24:00" })).toBe(days);
    expect(restoreCrewBcsDays(days, new Set(["a"]))).toEqual({});
    expect(restoreCrewBcsDays({ [date]: { notes: {}, rotations: [...days[date].rotations, ...days[date].rotations] } }, ids)).toBeNull();
    expect(restoreCrewBcsDays(undefined, ids)).toEqual({});
    const input = source();
    input.data.blocks.find((b) => b.id === "b")!.status = "Не активний";
    const model = crewBcsModel({ ...input, day: days[date] });
    expect(model.sections[0].rows[0][6]).toBe("БЧ");
    const working = new Set(model.working.map((crew) => crew.id));
    const edit = { id: "c", partner: "a", time: "17:22" };
    expect(changeCrewDay(days, date, edit, ids)).toBe(days);
    expect(changeCrewDay(days, date, { ...edit, partner: "b" }, working)).toBe(days);
    const moved = changeCrewDay(days, date, edit, working);
    expect(moved[date].rotations).toEqual([{ first: "c", second: "a", time: "17:22" }]);
  });
});
