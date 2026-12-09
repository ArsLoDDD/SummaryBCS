import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { normalizeEditorData } from "./bcsEditorData";
import { createBlock, emptyPerson } from "./structure";
import { PAYMENT_DAY_MARKERS, buildPaymentReport, createPaymentsWorkspace, effectivePaymentDay, effectivePaymentStatus, hasManualPaymentDay, openPaymentsMonth, paymentCounts, restorePaymentsWorkspace, setPaymentDays, type PaymentDayMarker } from "./paymentsModel";
import { PaymentCellChoices, paymentCellChoice, paymentCellLabel } from "./PaymentsWorkspace";

function setup() {
  const block = { ...createBlock("temporary"), id: "temporary", slots: 1 };
  const data = normalizeEditorData([block], { "temporary:0": { ...emptyPerson(block.id), fullName: "УМОВНИЙ Іван", rank: "солдат", location: "ОХ" } });
  const state = createPaymentsWorkspace("2026-12", "УМОВНА РОТА", data);
  return { state, data, month: state.months["2026-12"] };
}
describe("manual day markers, independent of payment rates and BCS", () => {
  it("supports every marker for one day or a range without manufacturing a financial rate", () => {
    for (const { value } of PAYMENT_DAY_MARKERS) {
      const { month, data } = setup(); const original = structuredClone(data);
      const result = setPaymentDays(month, month.people[0].id, ["2026-12-09", "2026-12-10"], value);
      const person = result.people[0];
      expect(person.days).toEqual({});
      expect(person.dayMarkers).toEqual({ "2026-12-09": value, "2026-12-10": value });
      expect(paymentCellLabel(person, "2026-12-09")).toBe(value);
      expect(paymentCellChoice(person, "2026-12-09")).toBe(value);
      expect(hasManualPaymentDay(person, "2026-12-09")).toBe(true);
      expect(effectivePaymentDay(person, "2026-12-09")).toMatchObject({ source: "manual", status: "ПУСТО", sourceIds: [] });
      expect(effectivePaymentStatus(person, "2026-12-11")).toBeUndefined();
      expect(paymentCounts(person, result.month)).toMatchObject({ hundred: 0, thirty: 0, ten: 0, empty: 2 });
      for (const kind of ["duty", "tenK"] as const) expect(buildPaymentReport(result, kind).people[0].days).toEqual({ "2026-12-09": "ПУСТО", "2026-12-10": "ПУСТО" });
      expect(data).toEqual(original); expect(month.people[0].dayMarkers).toBeUndefined();
    }
  });
  it("switches marker to a rate and restores the underlying automatic fact when cleared", () => {
    const { month } = setup(); const id = month.people[0].id;
    month.people[0].automaticDays = { "2026-12-09": { status: "БР", source: "pbd", details: "Фактичний політ", sourceIds: ["pbd:2026-12-09:flight"] } };
    const withRate = setPaymentDays(month, id, ["2026-12-09"], "30Б");
    const withMarker = setPaymentDays(withRate, id, ["2026-12-09"], "ВІДП");
    expect(withMarker.people[0].days).toEqual({}); expect(paymentCellLabel(withMarker.people[0], "2026-12-09")).toBe("ВІДП");
    expect(withMarker.people[0].automaticDays).toEqual(month.people[0].automaticDays);
    const changedRate = setPaymentDays(withMarker, id, ["2026-12-09"], "БР30");
    expect(changedRate.people[0].dayMarkers).toEqual({}); expect(paymentCellLabel(changedRate.people[0], "2026-12-09")).toBe("БР");
    const cleared = setPaymentDays(withMarker, id, ["2026-12-09"], "");
    expect(hasManualPaymentDay(cleared.people[0], "2026-12-09")).toBe(false);
    expect(paymentCellLabel(cleared.people[0], "2026-12-09")).toBe("100");
  });
  it("restores manual markers strictly and does not carry them into a different month", () => {
    const { state, month, data } = setup();
    state.months["2026-12"] = setPaymentDays(month, month.people[0].id, ["2026-12-09"], "НАВЧ");
    const restored = restorePaymentsWorkspace(JSON.parse(JSON.stringify(state)));
    expect(restored).toEqual(state);
    expect(openPaymentsMonth(restored, "2027-01", "УМОВНА РОТА", data).months["2027-01"].people[0].dayMarkers).toBeUndefined();
    for (const markers of [{ "2026-12-09": "UNKNOWN" }, { "2026-12-32": "ВІДП" }, []]) {
      const bad = structuredClone(restored); bad.months["2026-12"].people[0].dayMarkers = markers as unknown as Record<string, PaymentDayMarker>;
      expect(() => restorePaymentsWorkspace(bad)).toThrow();
    }
    const mixed = structuredClone(restored); mixed.months["2026-12"].people[0].days["2026-12-09"] = "30";
    expect(() => restorePaymentsWorkspace(mixed)).toThrow();
  });
  it("shows Інше with the rate choices, and a separate neutral marker list without rates", () => {
    const props = { disabled: false, onChange: () => undefined, onOther: () => undefined };
    const rates = renderToStaticMarkup(createElement(PaymentCellChoices, { ...props, other: false }));
    expect(rates).toContain("Інше"); expect(rates).toContain("100 тис."); expect(rates).not.toContain("Відпустка");
    const markers = renderToStaticMarkup(createElement(PaymentCellChoices, { ...props, other: true, selected: "ВІДП" }));
    for (const { value } of PAYMENT_DAY_MARKERS) expect(markers).toContain(value);
    expect(markers).not.toContain("100 тис."); expect(markers).toContain('aria-pressed="true"'); expect(markers).toContain("payment-tone-neutral");
  });
});
