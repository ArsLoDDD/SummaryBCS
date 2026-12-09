import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import PaymentsWorkspace, { filterPaymentPeople, paymentBcsStatusLabel, paymentCellLabel, paymentSelectionDates, readPaymentsWorkspace } from "./PaymentsWorkspace";
import { createPaymentsWorkspace, openPaymentsMonth, paymentDays, setPaymentDays, updatePaymentMonth } from "./paymentsModel";
import { normalizeEditorData } from "./bcsEditorData";
import type { SharedEditorBridge } from "./editorShared";
import { createBlock, emptyPerson, personKey } from "./structure";
import { createPbdWorkspace, pbdParticipants } from "./pbdModel";
import { createPbdCrew, emptyPbdStructured } from "./pbdStructured";

function source(): SharedEditorBridge {
  const blocks = [createBlock("companyManagement"), createBlock("attached"), createBlock("temporary")];
  return {
    unitName: "ТЕСТОВА РОТА", reportDate: "2040-01-01", ready: true, blocked: false, busy: false,
    data: normalizeEditorData(blocks, Object.fromEntries(blocks.map((block, index) => [personKey(block.id, 0), {
      ...emptyPerson(block.id), fullName: `ПРИКЛАД ${index}`, rank: "солдат", position: "Оператор", location: "НА ПОЗИЦІЇ",
    }]))), commanderByBlock: {},
    setUnitName: () => { throw new Error("Payments must not change the Data unit name"); },
    setReportDate: () => { throw new Error("Payments must not change the BCS date"); },
  };
}

describe("manual payments draft reads", () => {
  it("creates a roster snapshot with no decisions only when there is no saved draft", async () => {
    const value = source(); const before = structuredClone(value.data);
    const state = await readPaymentsWorkspace(async () => null, value.unitName, value.data, "2026-12");
    expect(state.selectedMonth).toBe("2026-12");
    expect(state.months["2026-12"].people).toHaveLength(3);
    expect(state.months["2026-12"].people.every((person) => !Object.keys(person.days).length && !person.discipline)).toBe(true);
    expect(value.data).toEqual(before);
  });
  it("restores all historical months, manual values, inclusion and sanctions without replacing them from current Data", async () => {
    const value = source();
    let state = createPaymentsWorkspace("2026-11", "ІСТОРИЧНА РОТА", value.data);
    state = updatePaymentMonth(state, (month) => setPaymentDays(month, month.people[1].id, ["2026-11-01"], "30Б"));
    state.months["2026-11"].people[1].includedInReport = false;
    state.months["2026-11"].people[0].discipline = "СЗЧ";
    state = openPaymentsMonth(state, "2026-12", "ІСТОРИЧНА РОТА", value.data);
    const payload = JSON.stringify(state);
    expect(await readPaymentsWorkspace(async () => payload, "ІНША РОТА", { blocks: [], peopleBySlot: {}, positions: [], positionByBlock: {} })).toEqual(state);
    expect(JSON.stringify(state)).toBe(payload);
  });
  it("rejects missing access, invalid JSON and invalid schema rather than overwriting with defaults", async () => {
    await expect(readPaymentsWorkspace(async () => { throw new Error("Доступ закрито"); }, "Рота")).rejects.toThrow("Доступ закрито");
    for (const value of ["", "not json", "{}", '{"version":99}']) await expect(readPaymentsWorkspace(async () => value, "Рота")).rejects.toThrow();
  });
});

describe("payments selection and search", () => {
  it("uses the actual BCS status as the cell label, not a numeric payment category", () => {
    for (const value of ["ВІДП", "НАВЧ", "ЛІК", "ВІДР", "ПТЗ"]) expect(paymentBcsStatusLabel(value)).toBe(value);
    expect(paymentBcsStatusLabel("ПТЗ Новостав")).toBe("ПТЗ");
    expect(paymentBcsStatusLabel("Відкомандировані")).toBe("");
    expect(paymentBcsStatusLabel(undefined)).toBe("");
    for (const value of ["ОХ", "ПУ", "На позиції", "ВЛК"]) expect(paymentBcsStatusLabel(value)).toBe("");
    const person = createPaymentsWorkspace("2026-12", "Тест", source().data).months["2026-12"].people[0];
    person.automaticDays = { "2026-12-09": { status: "ПУСТО", source: "bcs", bcsLocation: "ВІДП", details: "", sourceIds: [] } };
    expect(paymentCellLabel(person, "2026-12-09")).toBe("ВІДП");
    person.automaticDays["2026-12-09"].source = "pbd"; person.automaticDays["2026-12-09"].status = "БР";
    expect(paymentCellLabel(person, "2026-12-09")).toBe("100");
    person.automaticDays["2026-12-09"].status = "БР30"; expect(paymentCellLabel(person, "2026-12-09")).toBe("БР 30");
    person.days["2026-12-09"] = "30Б"; expect(paymentCellLabel(person, "2026-12-09")).toBe("10");
  });
  it("selects inclusive ranges in either direction and rejects dates outside the visible month", () => {
    const days = paymentDays("2028-02"); const before = [...days];
    expect(paymentSelectionDates(days, "2028-02-27", "2028-02-29")).toEqual(["2028-02-27", "2028-02-28", "2028-02-29"]);
    expect(paymentSelectionDates(days, "2028-02-29", "2028-02-27")).toEqual(["2028-02-27", "2028-02-28", "2028-02-29"]);
    expect(paymentSelectionDates(days, "2028-02-01", "2028-02-01")).toEqual(["2028-02-01"]);
    expect(paymentSelectionDates(days, "2028-01-31", "2028-02-02")).toEqual([]);
    expect(days).toEqual(before);
  });
  it("searches all roster categories and metadata without mutating payment decisions", () => {
    const value = source(); const people = createPaymentsWorkspace("2026-12", value.unitName, value.data).months["2026-12"].people;
    people[1].taxId = "0012345678"; const before = structuredClone(people);
    expect(filterPaymentPeople(people, "")).toEqual(people);
    expect(filterPaymentPeople(people, "приклад 1 солдат")).toEqual([people[1]]);
    expect(filterPaymentPeople(people, "0012345678")).toEqual([people[1]]);
    expect(filterPaymentPeople(people, "немає")).toEqual([]);
    expect(people).toEqual(before);
  });
});

describe("manual payments editor", () => {
  it("shows an independent current month, full monthly grid and external roster without automatic statuses or native tooltips", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-09T14:00:00"));
    try {
      const value = source(); const before = JSON.stringify(value.data);
      const markup = renderToStaticMarkup(createElement(PaymentsWorkspace, { source: value, onOpenData: () => undefined }));
      expect(markup).toContain("грудень 2026");
      expect(markup).toMatch(/aria-label="Місяць виплат" type="month"[^>]*value="2026-12"/u);
      expect(markup).not.toContain("2040-01");
      expect(markup).not.toContain("ПБД — основа виплат");
      expect(markup).not.toContain("Врахувати БЧС");
      expect(markup).not.toContain("payments-information");
      expect(markup).not.toContain("payments-notice");
      expect(markup).not.toContain("Періоди БЧС оновлюються автоматично");
      expect(markup).toContain("Оновити список із Даних");
      expect(markup).toContain("Тимчасово прибулі, прикомандировані та оперативне підпорядкування");
      expect(markup).toContain("ПРИКЛАД 1, 31.12.2026: не заповнено");
      expect(markup).toContain("Перегляд у браузері · без збереження на диск");
      expect(markup).not.toContain("Автоматичний розрахунок");
      expect(markup).not.toContain('title="');
      expect(markup).not.toContain("<select");
      expect(markup.match(/data-payment-cell="true"/gu)).toHaveLength(93);
      expect(JSON.stringify(value.data)).toBe(before);
    } finally { vi.useRealTimers(); }
  });
  it("renders actual PBD guard work as100 on both involved calendar dates, but not on future dates", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    try {
      const value = source(); const participant = pbdParticipants(value.data)[0];
      const pbdSource = createPbdWorkspace("2026-12-09", value.unitName);
      const day = pbdSource.days["2026-12-09"];
      day.structured = { ...emptyPbdStructured(), modes: { flight_operations: "structured" }, strips: [{ id: "strip", name: "Сектор А", armyCorps: "", positions: [], crews: [{
        ...createPbdCrew(value.unitName), crewName: "ПАЛЯНИЦЯ", positionName: "ПРИКЛАД", dutyTask: "propertyGuard", inBro: true,
        members: [{ id: "m", person: participant, role: "guard", periods: [{ id: "p", startDate: "2026-12-08", startTime: "18:01", endDate: "2026-12-09", endTime: "18:00" }] }],
      }] }] };
      const before = JSON.stringify(pbdSource);
      const markup = renderToStaticMarkup(createElement(PaymentsWorkspace, { source: value, pbdSource, onOpenData: () => undefined }));
      expect(markup).toContain("ПРИКЛАД 0, 08.12.2026: 100");
      expect(markup).toContain("ПРИКЛАД 0, 09.12.2026: 100");
      expect(markup).toContain("ПРИКЛАД 0, 10.12.2026: не заповнено");
      expect(markup).toContain("payment-tone-green");
      expect(markup).not.toContain("ПБД ще не завантажено");
      expect(markup).not.toContain('title="');
      expect(JSON.stringify(pbdSource)).toBe(before);
    } finally { vi.useRealTimers(); }
  });
  it("keeps the saved-month workspace independent of an unavailable Data source", () => {
    const markup = renderToStaticMarkup(createElement(PaymentsWorkspace, { source: { ...source(), blocked: true }, onOpenData: () => undefined }));
    expect(markup).toContain("Місяць виплат");
    expect(markup).toMatch(/disabled=""[^>]*><svg[^]*?Оновити список із Даних/u);
    expect(markup).not.toContain("payments-information");
  });
  it("does not render an inactive editor while retaining its mounted state", () => {
    expect(renderToStaticMarkup(createElement(PaymentsWorkspace, { source: source(), onOpenData: () => undefined, active: false }))).toBe("");
  });
});
