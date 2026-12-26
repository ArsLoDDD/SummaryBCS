import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import PbdWorkspace, { PbdEventFromCatalog, PbdFields, filterPbdParticipants, readPbdWorkspace } from "./PbdWorkspace";
import { buildPbdDocument, createPbdEvent, createPbdWorkspace, openPbdDate, type PbdEvent, type PbdParticipant } from "./pbdModel";
import PbdStructuredEditor from "./PbdStructuredEditor";
import { PBD_STRUCTURED_BLOCKS } from "./pbdStructured";
import { readEditorWord } from "./PbdWordImport";
import type { SharedEditorBridge } from "./editorShared";

function source(): SharedEditorBridge {
  return {
    unitName: "ТЕСТОВА РОТА", reportDate: "2040-01-01", ready: true, blocked: false, busy: false,
    data: { blocks: [], peopleBySlot: {}, positions: [], positionByBlock: {} }, commanderByBlock: {},
    setUnitName: () => { throw new Error("PBD must not change the data source"); },
    setReportDate: () => { throw new Error("PBD must not change the source date"); },
  };
}

describe("PBD draft reads", () => {
  it("rejects batches, non-Word files and Office locks before invoking the reader", async () => {
    const read = vi.fn();
    for (const paths of [[], ["a.docx", "b.doc"], ["a.xlsx"], ["b.docm"], ["/tmp/~$a.docx"], ["C:\\Звіти\\~$a.doc"]]) {
      await expect(readEditorWord(paths, read)).rejects.toThrow(/один файл|документ Word/u);
    }
    expect(read).not.toHaveBeenCalled();
  });
  it("keeps all imported text blocks editable even after clearing them", () => {
    const day = createPbdWorkspace("2026-12-08", "Група А").days["2026-12-08"];
    day.importedWord = true;
    for (const value of ["Попередній текст", ""]) {
      for (const key of PBD_STRUCTURED_BLOCKS) day.values[key] = value;
      const html = renderToStaticMarkup(createElement(PbdStructuredEditor, {
        day, data: source().data, participants: [], disabled: false, onChange: vi.fn(), onValue: vi.fn(),
      }));
      expect(html.match(/<textarea /gu)).toHaveLength(PBD_STRUCTURED_BLOCKS.length);
      expect(html).not.toContain("Цей збережений текст не редагується");
      if (value) expect(html.match(/Попередній текст<\/textarea>/gu)).toHaveLength(PBD_STRUCTURED_BLOCKS.length);
    }
  });
  it("creates a blank dated report only when there is no saved draft", async () => {
    const state = await readPbdWorkspace(async () => null, "ТЕСТОВА РОТА", "2026-12-08");
    expect(state.selectedDate).toBe("2026-12-08");
    expect(state.days["2026-12-08"].values.unit_short_name).toBe("ТЕСТОВА РОТА");
    expect(state.days["2026-12-08"].events).toEqual([]);
  });
  it("restores all dates, inclusion choices and captured people without applying current source data", async () => {
    const state = createPbdWorkspace("2026-12-08", "ІСТОРИЧНА РОТА");
    const event = { ...createPbdEvent("2026-12-08"), text: "Факт зафіксовано", included: false,
      participants: [{ id: "captured", fullName: "ТЕСТОВИЙ Іван", rank: "солдат", position: "Оператор", callsign: "ТЕСТ", unitName: "ПРИКОМАНДИРОВАНІ" }] };
    state.days["2026-12-08"].events.push(event);
    const twoDates = openPbdDate(state, "2026-12-09", "ІСТОРИЧНА РОТА");
    const payload = JSON.stringify(twoDates);
    expect(await readPbdWorkspace(async () => payload, "ІНША РОТА")).toEqual(twoDates);
    expect(payload).toBe(JSON.stringify(twoDates));
  });
  it("rejects unreadable, invalid JSON and invalid schema rather than substituting defaults", async () => {
    await expect(readPbdWorkspace(async () => { throw new Error("Доступ закрито"); }, "РОТА")).rejects.toThrow("Доступ закрито");
    await expect(readPbdWorkspace(async () => "not json", "РОТА")).rejects.toThrow();
    await expect(readPbdWorkspace(async () => "{}", "РОТА")).rejects.toThrow("не перезаписано");
    await expect(readPbdWorkspace(async () => "", "РОТА")).rejects.toThrow();
  });
});

describe("participant lookup", () => {
  const people: PbdParticipant[] = [
    { id: "own", fullName: "АЛЬФА Іван", rank: "солдат", position: "Водій", callsign: "ДУБ", unitName: "Управління роти" },
    { id: "attached", fullName: "БЕТА Петро", rank: "сержант", position: "Оператор", callsign: "КЛЕН", unitName: "Прикомандировані" },
    { id: "temporary", fullName: "ГАММА Андрій", rank: "солдат", position: "Майстер", callsign: "ЛІС", unitName: "Тимчасово прибулі" },
  ];
  it("searches names, callsigns, positions and all administrative groups without filtering external people out", () => {
    expect(filterPbdParticipants(people, "")).toEqual(people);
    expect(filterPbdParticipants(people, "клен сержант")).toEqual([people[1]]);
    expect(filterPbdParticipants(people, "тимчасово майстер")).toEqual([people[2]]);
    expect(filterPbdParticipants(people, "ДУБ")).toEqual([people[0]]);
    expect(filterPbdParticipants(people, "немає")).toEqual([]);
    expect(people).toHaveLength(3);
  });
});

describe("PBD event from the Excel catalogue", () => {
  it("adds only confirmed text to period_events once, keeps line breaks and leaves time editable", () => {
    const date = "2026-12-08";
    const day = createPbdWorkspace(date, "Зразок").days[date];
    const onConfirm = vi.fn((event: PbdEvent) => day.events.push(event));
    const picker = PbdEventFromCatalog({ date, unitName: "Зразок", disabled: false, onConfirm });
    expect(picker.props).toMatchObject({ buttonLabel: "Додати задачу", date, unitName: "Зразок", value: "", column: "pbdText" });
    expect(day.events).toEqual([]);
    picker.props.onChange("   ");
    expect(onConfirm).not.toHaveBeenCalled();
    const text = "Документи перевірено.\nОпис долучено.";
    const fragments = [{ label: "Опис", text, offset: 0 }];
    picker.props.onChange(text, fragments);
    expect(day.events[0].fragments).toEqual(fragments);
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(day.events[0]).toMatchObject({ date, text, time: "", included: true, participants: [] });
    const document = buildPbdDocument(day);
    expect(document.values.period_events.split(text)).toHaveLength(2);
    expect(document.blocks.period_events.filter((row) => row.text.includes("Документи перевірено."))).toHaveLength(1);
    day.events[0].time = "12:05";
    expect(buildPbdDocument(day).values.period_events).toContain("12:05");
    day.events[0].included = false;
    expect(buildPbdDocument(day).values.period_events).not.toContain(text);
  });
  it("ignores a stale submit while the editor is disabled", () => {
    const onConfirm = vi.fn();
    const picker = PbdEventFromCatalog({ date: "2026-12-08", unitName: "Зразок", disabled: true, onConfirm });
    picker.props.onChange("Текст");
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe("PBD editor shell", () => {
  it("shows explicit browser preview limitations, independent reporting date, events and all template sections", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T14:00:00"));
    try {
      const value = source();
      const before = JSON.stringify(value.data);
      const markup = renderToStaticMarkup(createElement(PbdWorkspace, { source: value, onOpenData: () => undefined }));
      expect(markup).toContain("Текстовий перегляд");
      expect(markup).toContain("Точний Word-перегляд та експорт доступні у встановленій програмі");
      expect(markup).toContain('aria-label="Дата донесення" type="date"');
      expect(markup).toContain('value="2026-12-08"');
      expect(markup).not.toContain('value="2040-01-01"');
      expect(markup).toContain("Події за звітний період");
      expect(markup).toContain("1. Висновки з оцінки противника");
      expect(markup.match(/aria-label="Заповнити порожні нулями · /gu)).toHaveLength(3);
      expect(markup).toContain("3.3. Позиції та екіпажі по смугах");
      expect(markup).toContain("3.3. Склад екіпажів, час і вильоти");
      expect(markup.indexOf("3.3. Склад екіпажів")).toBeGreaterThan(markup.indexOf("3.3. Дії свого підрозділу"));
      expect(markup).not.toMatch(/inputMode="numeric"[^>]*value="0"/u);
      expect(markup).toContain("9. Інші питання");
      expect(markup).toContain("Експортувати Word");
      expect(markup).toContain('class="pbd-layout pbd-show-editor"');
      expect(markup.indexOf('class="pbd-controls"')).toBeLessThan(markup.indexOf('class="pbd-preview-panel"'));
      expect(markup.indexOf(">Заповнення</button>")).toBeLessThan(markup.indexOf(">Документ</button>"));
      expect(markup).not.toContain("<select");
      expect(JSON.stringify(value.data)).toBe(before);
    } finally { vi.useRealTimers(); }
  });
  it("keeps saved-report editing separate from an unavailable shared data source", () => {
    const markup = renderToStaticMarkup(createElement(PbdWorkspace, { source: { ...source(), blocked: true }, onOpenData: () => undefined }));
    expect(markup).toContain('aria-label="Заповнення донесення"');
    expect(markup).not.toContain('class="pbd-notice');
    expect(markup).toContain("Довідники недоступні");
  });
  it("renders labels and plaintext field values safely without HTML content editing", () => {
    const markup = renderToStaticMarkup(createElement(PbdFields, {
      fields: [{ key: "text", label: "Опис", multiline: true }, { key: "count", label: "Кількість", numeric: true }],
      values: { text: "<script>нічого</script>\nдругий рядок", count: "0" }, disabled: false, onChange: () => undefined,
    }));
    expect(markup).toContain("&lt;script&gt;");
    expect(markup).not.toContain("<script>");
    expect(markup).toContain('inputMode="numeric"');
    expect(markup).toContain('value="0"');
    expect(markup).not.toContain("contenteditable");
  });
});
