import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import PbdWorkspace, { PbdFields, filterPbdParticipants, readPbdWorkspace } from "./PbdWorkspace";
import { createPbdEvent, createPbdWorkspace, openPbdDate, type PbdParticipant } from "./pbdModel";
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
      expect(markup).toContain("9. Інші питання");
      expect(markup).toContain("Експорт DOCX");
      expect(markup).not.toContain("<select");
      expect(JSON.stringify(value.data)).toBe(before);
    } finally { vi.useRealTimers(); }
  });
  it("keeps saved-report editing separate from an unavailable shared data source", () => {
    const markup = renderToStaticMarkup(createElement(PbdWorkspace, { source: { ...source(), blocked: true }, onOpenData: () => undefined }));
    expect(markup).toContain("Збережене ПБД залишається окремим документом");
    expect(markup).toContain('aria-label="Заповнення донесення"');
    expect(markup).toContain("вибір нових учасників тимчасово недоступний");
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
