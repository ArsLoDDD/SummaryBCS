import { describe, expect, it } from "vitest";
import { LOCATIONS } from "./structure";
import type { BcsPaymentPerson, BcsPaymentSnapshot } from "./paymentSources";
import { createPbdWorkspace } from "./pbdModel";
import { createPbdCrew, emptyPbdStructured } from "./pbdStructured";
import { refreshPaymentAutomatic } from "./paymentsAutomatic";
import { paymentCellLabel } from "./PaymentsWorkspace";
import { blankPaymentParameters, buildPaymentReport, effectivePaymentStatus, paymentBcsStatusLabel, paymentCounts, restorePaymentsWorkspace, setPaymentDays, type PaymentMonth, type PaymentPerson } from "./paymentsModel";

const date = "2026-12-09";
const person = (): PaymentPerson => ({ id: "person", sourceKey: "slot", sourceName: "ПРИКЛАД ІВАН", fullName: "ПРИКЛАД Іван", rank: "солдат", position: "Оператор", unitName: "Рота", taxId: "", category: "regular", includedInReport: true, discipline: "", days: {} });
const month = (): PaymentMonth => ({ month: "2026-12", people: [person()], parameters: blankPaymentParameters("Рота") });
const source = (location: string, trainingLocation?: BcsPaymentPerson["trainingLocation"], sourceDate = date): Record<string, BcsPaymentSnapshot> => ({ [sourceDate]: { version: 1, date: sourceDate, capturedAt: sourceDate + "T09:00:00.000Z", origin: "live", people: [{ sourceKey: "slot", fullName: "ПРИКЛАД Іван", rank: "солдат", position: "Оператор", unitName: "Рота", category: "regular", location, note: "", ...(trainingLocation ? { trainingLocation } : {}) }] } });
function pbd(flight: boolean) {
  const state = createPbdWorkspace(date, "Рота");
  state.days[date].structured = { ...emptyPbdStructured(), modes: { flight_operations: "structured" }, strips: [{ id: "strip", name: "Смуга", armyCorps: "", positions: [], crews: [{ ...createPbdCrew("Рота"), crewName: "ПАЛЯНИЦЯ", positionName: "ПОЗИЦІЯ", flightState: flight ? "recorded" : "none", flights: flight ? [{ id: "flight", date, time: "10:00" }] : [], members: [{ id: "member", person: { id: "slot|ПРИКЛАД Іван", fullName: "ПРИКЛАД Іван", rank: "солдат", position: "Оператор", callsign: "", unitName: "Рота" }, role: "task", periods: [{ id: "period", startDate: date, startTime: "08:00", endDate: date, endTime: "18:00" }] }] }] }] };
  return state;
}

describe("exact current daily payroll status matrix", () => {
  it.each(LOCATIONS)("records %s on its source day with no invented training classification", (location) => {
    const marker = ["ВІДР", "ВІДП", "ЛІК", "НАВЧ"].includes(location) ? location : location === "ПТЗ Новостав" ? "ПТЗ" : "";
    const position = ["На позиції", "ЗБЗ", "ПБЗ"].includes(location);
    const result = refreshPaymentAutomatic(month(), null, source(location), date).month.people[0];
    expect(effectivePaymentStatus(result, date)).toBe(marker ? "ПУСТО" : position ? "БР30" : "30");
    expect(paymentCellLabel(result, date)).toBe(marker || (position ? "БР 30" : "30"));
    expect(Object.keys(result.automaticDays!)).toEqual([date]);
    expect(paymentCounts(result, "2026-12").ten).toBe(0);
  });
  it.each([undefined, "unit", "external"] as const)("ignores legacy trainingLocation=%s in calculations, labels and reports", (trainingLocation) => {
    const snapshots = source("НАВЧ", trainingLocation);
    const result = refreshPaymentAutomatic(month(), null, snapshots, date);
    expect(paymentCellLabel(result.month.people[0], date)).toBe("НАВЧ");
    expect(result.warnings).toEqual([]);
    expect(paymentCounts(result.month.people[0], "2026-12").ten).toBe(0);
    expect(buildPaymentReport(result.month, "tenK").people[0].days[date]).toBe("ПУСТО");
    const restored = restorePaymentsWorkspace({ version: 1, selectedMonth: "2026-12", months: { "2026-12": result.month }, bcsSnapshots: snapshots });
    expect(paymentCellLabel(refreshPaymentAutomatic(restored.months["2026-12"], null, restored.bcsSnapshots!, date).month.people[0], date)).toBe("НАВЧ");
  });
  it("normalizes only the five markers, including the existing PTZ label", () => {
    for (const marker of ["ВІДР", "ВІДП", "ЛІК", "НАВЧ", "ПТЗ"]) expect(paymentBcsStatusLabel(marker.toLocaleLowerCase("uk"))).toBe(marker);
    expect(paymentBcsStatusLabel("  ПТЗ   Новостав  ")).toBe("ПТЗ");
    for (const ordinary of ["ОХ", "ВЛК", "На позиції", "Відкомандировані", "АЛКО", "СЗЧ", ""]) expect(paymentBcsStatusLabel(ordinary)).toBe("");
  });
  it("excludes unclassified markers from paid reports without changing explicit manual choices", () => {
    for (const marker of ["ВІДР", "ВІДП", "ЛІК", "НАВЧ", "ПТЗ"]) {
      const result = refreshPaymentAutomatic(month(), null, source(marker), date).month;
      expect(buildPaymentReport(result, "duty").people[0].days[date]).toBe("ПУСТО");
      expect(buildPaymentReport(result, "tenK").people[0].days[date]).toBe("ПУСТО");
      const manual = setPaymentDays(result, "person", [date], "30Б");
      const refreshed = refreshPaymentAutomatic(manual, null, source(marker), date).month;
      expect(paymentCellLabel(refreshed.people[0], date)).toBe("10");
      expect(buildPaymentReport(refreshed, "tenK").people[0].days[date]).toBe("30Б");
      expect(refreshed.people[0].automaticDays?.[date].bcsLocation).toBe(marker);
    }
  });
  it("keeps five BCS markers above PBD presence30, but actual PBD100 above those markers", () => {
    for (const marker of ["ВІДП", "ВІДР", "ЛІК", "НАВЧ", "ПТЗ"]) for (const flight of [false, true]) {
      const result = refreshPaymentAutomatic(month(), pbd(flight), source(marker), date);
      expect(paymentCellLabel(result.month.people[0], date)).toBe(flight ? "100" : marker);
      expect(result.month.people[0].automaticDays?.[date].bcsLocation).toBe(marker);
      expect(result.month.people[0].automaticDays?.[date].pbdEvidence?.status).toBe(flight ? "БР" : "БР30");
      expect(result.warnings.join(" ")).toContain("конфлікт БЧС та ПБД");
      expect(buildPaymentReport(result.month, "duty").people[0].days[date]).toBe(flight ? "БР" : "ПУСТО");
      const restored = restorePaymentsWorkspace(JSON.parse(JSON.stringify({ version: 1, selectedMonth: "2026-12", months: { "2026-12": result.month }, bcsSnapshots: source(marker) })));
      expect(paymentCellLabel(refreshPaymentAutomatic(restored.months["2026-12"], null, restored.bcsSnapshots!, date, { preserveUnavailablePbd: true }).month.people[0], date)).toBe(flight ? "100" : marker);
    }
  });
  it("defaults the dated roster to30 without inventing earlier or future days", () => {
    const result = refreshPaymentAutomatic(month(), null, source(""), date);
    expect(paymentCellLabel(result.month.people[0], date)).toBe("30");
    expect(Object.keys(result.month.people[0].automaticDays!)).toEqual([date]);
    expect(effectivePaymentStatus(result.month.people[0], "2026-12-08")).toBeUndefined();
    expect(refreshPaymentAutomatic(month(), null, source("ОХ", undefined, "2026-12-10"), date).month.people[0].automaticDays).toEqual({});
  });
  it("retains a manual opt-out and an explicit monthly sanction above all automatic rules", () => {
    const recorded = refreshPaymentAutomatic(month(), pbd(true), source("ОХ"), date).month;
    const manual = setPaymentDays(recorded, "person", [date], "ПУСТО");
    expect(paymentCellLabel(refreshPaymentAutomatic(manual, pbd(true), source("ОХ"), date).month.people[0], date)).toBe("—");
    recorded.people[0].discipline = "СЗЧ";
    expect(paymentCellLabel(refreshPaymentAutomatic(recorded, pbd(true), source("ОХ"), date).month.people[0], date)).toBe("СЗЧ");
  });
});
