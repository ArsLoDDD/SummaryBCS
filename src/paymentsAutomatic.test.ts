import { describe, expect, it } from "vitest";
import type { BcsPaymentPerson, BcsPaymentSnapshot } from "./paymentSources";
import type { AttendancePeriod } from "./attendancePeriods";
import type { PbdParticipant, PbdWorkspaceState } from "./pbdModel";
import { createPbdCrew, emptyPbdStructured, type PbdCrew, type PbdMember, type PbdPeriod, type PbdTypedEvent } from "./pbdStructured";
import { refreshPaymentAutomatic } from "./paymentsAutomatic";
import { blankPaymentParameters, buildPaymentReport, effectivePaymentDay, effectivePaymentStatus, paymentCounts, paymentDays, restorePaymentsWorkspace, setPaymentDays, validatePaymentsDraftPayload, type PaymentMonth, type PaymentPerson } from "./paymentsModel";

const TODAY = "2026-12-09";
const participant: PbdParticipant = { id: "slot-1|ПРИКЛАД Іван", fullName: "ПРИКЛАД Іван", rank: "солдат", position: "Оператор", callsign: "Тест", unitName: "ПАЛЯНИЦЯ" };
const person = (override: Partial<PaymentPerson> = {}): PaymentPerson => ({ id: "person-1", sourceKey: "slot-1", sourceName: "ПРИКЛАД ІВАН", fullName: participant.fullName, rank: participant.rank, position: participant.position, unitName: participant.unitName, taxId: "", category: "regular", includedInReport: true, days: {}, discipline: "", ...override });
const month = (people = [person()], value = "2026-12"): PaymentMonth => ({ month: value, people, parameters: blankPaymentParameters("1 РУБпАК") });
const period = (startDate = "2026-12-08", startTime = "18:01", endDate = TODAY, endTime = "18:00"): PbdPeriod => ({ id: "period", startDate, startTime, endDate, endTime });
const member = (override: Partial<PbdMember> = {}): PbdMember => ({ id: "member", person: participant, periods: [period()], role: "task", ...override });
const crew = (override: Partial<PbdCrew> = {}): PbdCrew => ({ ...createPbdCrew("1 РУБпАК"), id: "crew", crewName: "ПАЛЯНИЦЯ", positionName: "ПРИКЛАД", sourceCrewId: "source-crew", sourcePositionId: "source-position", members: [member()], flightState: "none", inBro: false, ...override });
function pbd(crews = [crew()], date = TODAY): PbdWorkspaceState {
  return { version: 1, selectedDate: date, days: { [date]: { date, values: {}, events: [], shellings: [], structured: { ...emptyPbdStructured(), modes: { flight_operations: "structured" }, strips: [{ id: "strip", name: "Смуга А", armyCorps: "", positions: [], crews }] } } } };
}
const bcsPerson = (location: string, override: Partial<BcsPaymentPerson> = {}): BcsPaymentPerson => ({ sourceKey: "slot-1", fullName: participant.fullName, rank: participant.rank, position: participant.position, unitName: participant.unitName, category: "regular", location, note: "", ...override });
function bcs(location: string, date = TODAY, override: Partial<BcsPaymentPerson> = {}): Record<string, BcsPaymentSnapshot> {
  return { [date]: { version: 1, date, capturedAt: date + "T08:00:00.000Z", origin: "confirmed", people: [bcsPerson(location, override)] } };
}
function event(override: Partial<PbdTypedEvent> = {}): PbdTypedEvent {
  return { id: "event", kind: "recon", included: true, date: TODAY, time: "10:00", phase: "continue", locationKind: "position", positionName: "ПРИКЛАД", mgrs: "", locality: "", workStrip: "", crewName: "", unitName: "", battleOrder: "", task: "", members: [member()], overrideText: null, inBro: true, ...override };
}
function history(periods: AttendancePeriod[], date = TODAY, from = periods.map((period) => period.startDate).sort()[0]): Record<string, BcsPaymentSnapshot> {
  const result = bcs("ОХ", date, { attendancePeriods: periods, ...(from ? { attendanceHistoryFrom: from } : {}) });
  result[date].capturedAt = TODAY + "T12:00:00.000Z";
  return result;
}

describe("source-derived payments", () => {
  it("does not invent 30 for an empty day, backfill a newcomer, or mutate source data", () => {
    const input = month(); const source = bcs("ОХ"); const before = structuredClone({ input, source });
    const result = refreshPaymentAutomatic(input, null, source, TODAY);
    expect(effectivePaymentStatus(result.month.people[0], TODAY)).toBe("30");
    expect(effectivePaymentStatus(result.month.people[0], "2026-12-01")).toBeUndefined();
    expect(effectivePaymentStatus(result.month.people[0], "2026-12-10")).toBeUndefined();
    expect({ input, source }).toEqual(before);
    expect(refreshPaymentAutomatic(result.month, null, source, TODAY)).toEqual(result);
  });
  it.each(["ЛІК", "ПТЗ Новостав", "ПТЗ"])("records confirmed %s as an unpriced marker, never10", (location) => {
    const result = refreshPaymentAutomatic(month(), null, bcs(location), TODAY);
    expect(effectivePaymentStatus(result.month.people[0], TODAY)).toBe("ПУСТО");
    expect(effectivePaymentDay(result.month.people[0], TODAY)).toMatchObject({ source: "bcs", sourceIds: ["bcs:2026-12-09:slot-1"] });
  });
  it.each(["ВІДП", "ВІДР", "НАВЧ"])("records %s without inventing its rate or a monthly sanction", (location) => {
    const result = refreshPaymentAutomatic(month(), null, bcs(location), TODAY);
    expect(result.month.people[0].automaticDays?.[TODAY].status).toBe("ПУСТО");
    expect(result.month.people[0].discipline).toBe("");
    expect(result.month.people[0].automaticDays?.["2026-12-08"]).toBeUndefined();
  });
  it("ignores all legacytraining subtypes and records only the training marker", () => {
    for (const trainingLocation of ["unit", "external", undefined] as const) expect(effectivePaymentStatus(refreshPaymentAutomatic(month(), null, bcs("НАВЧ", TODAY, { trainingLocation }), TODAY).month.people[0], TODAY)).toBe("ПУСТО");
    const unknown = refreshPaymentAutomatic(month(), null, bcs("НАВЧ", TODAY, { note: "В/Ч 1234 або ТОВ" }), TODAY);
    expect(unknown.warnings).toEqual([]);
    expect(effectivePaymentStatus(unknown.month.people[0], TODAY)).toBe("ПУСТО");
  });
  it("does not treat attached incoming personnel as outward secondment", () => {
    const incoming = month([person({ category: "attached" })]);
    expect(effectivePaymentStatus(refreshPaymentAutomatic(incoming, null, bcs("ОХ", TODAY, { category: "attached" }), TODAY).month.people[0], TODAY)).toBe("30");
    expect(effectivePaymentStatus(refreshPaymentAutomatic(incoming, null, bcs("Відкомандировані", TODAY, { category: "attached" }), TODAY).month.people[0], TODAY)).toBe("30");
  });
  it("uses the requested default30 for a dated named record and separately warns about an invalid field", () => {
    const result = refreshPaymentAutomatic(month(), null, bcs("не вказано"), TODAY);
    expect(effectivePaymentStatus(result.month.people[0], TODAY)).toBe("30"); expect(result.warnings.join(" ")).toContain("невідоме");
  });
  it("keeps a dated historicalBCS person and applies the requested default only on that date", () => {
    const result = refreshPaymentAutomatic(month([]), null, bcs(""), TODAY);
    expect(result.month.people).toHaveLength(1);
    expect(effectivePaymentStatus(result.month.people[0], TODAY)).toBe("30");
    expect(Object.keys(result.month.people[0].automaticDays!)).toEqual([TODAY]);
  });
  it("uses confirmedpositionpresence for yellow30, not100 from an unproven BRO/task", () => {
    for (const location of ["На позиції", "ЗБЗ", "ПБЗ"]) expect(effectivePaymentStatus(refreshPaymentAutomatic(month(), null, bcs(location), TODAY).month.people[0], TODAY)).toBe("БР30");
    for (const location of ["Реко", "Облаштування", "ГШР", "ОХП", "Логістика на позиції"]) {
      const result = refreshPaymentAutomatic(month(), null, bcs(location), TODAY);
      expect(effectivePaymentStatus(result.month.people[0], TODAY)).toBe("30"); expect(result.warnings).toEqual([]);
    }
  });
  it("does not infer a monthly incident sanction from a one-day BCS status", () => {
    for (const location of ["СЗЧ", "АЛКО"]) {
      const result = refreshPaymentAutomatic(month(), null, bcs(location), TODAY);
      expect(result.month.people[0].discipline).toBe("");
      expect(paymentCounts(result.month.people[0], "2026-12").thirty).toBe(1);
      expect(result.warnings).toEqual([]);
    }
  });
  it("counts personal flights on their calendar date only when the member was present at launch", () => {
    const source = pbd([crew({ flightState: "recorded", flights: [{ id: "f1", date: "2026-12-08", time: "19:00" }, { id: "f2", date: TODAY, time: "09:00" }], members: [member({ periods: [period(TODAY, "09:30", TODAY, "18:00")] })] })]);
    const result = refreshPaymentAutomatic(month(), source, {}, TODAY);
    expect(effectivePaymentStatus(result.month.people[0], "2026-12-08")).toBeUndefined();
    expect(effectivePaymentStatus(result.month.people[0], TODAY)).toBe("БР30");
    source.days[TODAY].structured!.strips[0].crews[0].members[0].periods[0].startTime = "09:00";
    const updated = refreshPaymentAutomatic(result.month, source, {}, TODAY);
    expect(effectivePaymentStatus(updated.month.people[0], TODAY)).toBe("БР");
    expect(updated.month.people[0].automaticDays?.[TODAY].details).toContain("вильотів під час особистої участі: 1");
    expect(updated.month.people[0].automaticDays?.[TODAY].details).toContain("Смуга А");
  });
  it("assigns a cross-calendar PBD presence to both actual dates and deduplicates flights", () => {
    const flight = { id: "f", date: TODAY, time: "09:00" };
    const result = refreshPaymentAutomatic(month(), pbd([crew({ flightState: "recorded", flights: [flight, { ...flight, id: "duplicate" }] })]), {}, TODAY);
    expect(effectivePaymentStatus(result.month.people[0], "2026-12-08")).toBe("БР30");
    expect(effectivePaymentStatus(result.month.people[0], TODAY)).toBe("БР");
    expect(result.month.people[0].automaticDays?.[TODAY].details).toContain("участі: 1");
    expect(paymentCounts(result.month.people[0], "2026-12")).toMatchObject({ hundred: 1, thirty: 1 });
  });
  it("guards property in BRO without a flight, pays30 outsideBRO, and warns for missingBRO evidence", () => {
    for (const [inBro, status] of [[true, "БР"], [false, "БР30"], [undefined, undefined]] as const) {
      const result = refreshPaymentAutomatic(month(), pbd([crew({ dutyTask: "propertyGuard", inBro, flightState: "unconfirmed" })]), {}, TODAY);
      expect(effectivePaymentStatus(result.month.people[0], TODAY)).toBe(status);
      if (inBro === undefined) expect(result.warnings.join(" ")).toContain("не підтверджено");
    }
  });
  it("excludes unselected members and manual/legacy prose blocks from automaticpay", () => {
    const source = pbd([crew({ members: [member({ included: false })], dutyTask: "propertyGuard", inBro: true })]);
    expect(refreshPaymentAutomatic(month(), source, {}, TODAY).month.people[0].automaticDays).toEqual({});
    source.days[TODAY].structured!.strips[0].crews[0].members[0].included = true;
    source.days[TODAY].structured!.modes.flight_operations = "manual";
    source.days[TODAY].events.push({ id: "freehand", date: TODAY, time: "09:00", text: "Охорона майна в БРО, політ", included: true, participants: [participant] });
    expect(refreshPaymentAutomatic(month(), source, {}, TODAY).month.people[0].automaticDays).toEqual({});
  });
  it("ignores invalid intervals, invalid flights and tomorrow's prepared reports", () => {
    const source = pbd([crew({ flightState: "recorded", flights: [{ id: "f", date: TODAY, time: "25:00" }], members: [member({ periods: [period(TODAY, "12:00", TODAY, "09:00")] })] })]);
    const result = refreshPaymentAutomatic(month(), source, {}, TODAY);
    expect(result.month.people[0].automaticDays).toEqual({}); expect(result.warnings).toHaveLength(2);
    const future = pbd([crew({ dutyTask: "propertyGuard", inBro: true, members: [member({ periods: [period(TODAY, "18:01", "2026-12-10", "18:00")] })] })], "2026-12-10");
    expect(refreshPaymentAutomatic(month(), future, bcs("ОХ", "2026-12-10"), TODAY).month.people[0].automaticDays).toEqual({});
  });
  it("requires explicitBRO and actualperiods for KSPguard/command", () => {
    const source = pbd([]); const structured = source.days[TODAY].structured!;
    structured.modes.command_duties = "structured";
    structured.duties = [{ id: "duty", kind: "command", person: participant, periods: [period()], kspName: "КСП", mgrs: "", locality: "", unitName: "", inBro: true }];
    expect(effectivePaymentStatus(refreshPaymentAutomatic(month(), source, {}, TODAY).month.people[0], TODAY)).toBe("БР");
    structured.duties[0].inBro = false;
    expect(effectivePaymentStatus(refreshPaymentAutomatic(month(), source, {}, TODAY).month.people[0], TODAY)).toBe("БР30");
    delete structured.duties[0].inBro;
    expect(effectivePaymentStatus(refreshPaymentAutomatic(month(), source, {}, TODAY).month.people[0], TODAY)).toBeUndefined();
  });
  it("uses typed actual recon/arrangement events, never freehand overrides or an impossible phase", () => {
    const source = pbd([]); source.days[TODAY].structured!.events = [event()];
    expect(effectivePaymentStatus(refreshPaymentAutomatic(month(), source, {}, TODAY).month.people[0], TODAY)).toBe("БР");
    source.days[TODAY].structured!.events[0].inBro = false;
    expect(effectivePaymentStatus(refreshPaymentAutomatic(month(), source, {}, TODAY).month.people[0], TODAY)).toBe("БР30");
    source.days[TODAY].structured!.events[0].overrideText = "Виконували завдання у БРО";
    expect(refreshPaymentAutomatic(month(), source, {}, TODAY).month.people[0].automaticDays).toEqual({});
    source.days[TODAY].structured!.events[0] = event({ phase: "start" });
    const invalid = refreshPaymentAutomatic(month(), source, {}, TODAY);
    expect(invalid.month.people[0].automaticDays).toEqual({}); expect(invalid.warnings.join(" ")).toContain("суперечить");
  });
  it("keeps actual PBD100 primary, but does not let mere PBD presence erase BCS absence", () => {
    const flight = pbd([crew({ flightState: "recorded", flights: [{ id: "f", date: TODAY, time: "09:00" }] })]);
    const exclusion = refreshPaymentAutomatic(month(), flight, bcs("ВІДП"), TODAY);
    expect(effectivePaymentStatus(exclusion.month.people[0], TODAY)).toBe("БР");
    expect(exclusion.warnings.join(" ")).toContain("конфлікт БЧС та ПБД");
    expect(effectivePaymentStatus(refreshPaymentAutomatic(month(), pbd(), bcs("ЛІК"), TODAY).month.people[0], TODAY)).toBe("ПУСТО");
    const work = refreshPaymentAutomatic(month(), flight, bcs("ЛІК"), TODAY);
    expect(effectivePaymentStatus(work.month.people[0], TODAY)).toBe("БР"); expect(work.warnings.join(" ")).toContain("конфлікт БЧС та ПБД");
  });
  it("returns to ordinary30 on a confirmed returned status, or100 for actual work that day", () => {
    const snapshots = { ...bcs("ВІДП", "2026-12-08"), ...bcs("ОХ") };
    const result = refreshPaymentAutomatic(month(), null, snapshots, TODAY);
    expect(effectivePaymentStatus(result.month.people[0], "2026-12-08")).toBe("ПУСТО");
    expect(effectivePaymentStatus(result.month.people[0], TODAY)).toBe("30");
    const source = pbd([crew({ members: [member({ periods: [period(TODAY, "08:00")] })], flightState: "recorded", flights: [{ id: "f", date: TODAY, time: "09:00" }] })]);
    const actual = refreshPaymentAutomatic(month(), source, snapshots, TODAY);
    expect(effectivePaymentStatus(actual.month.people[0], TODAY)).toBe("БР");
  });
  it("preserves manual overrides through refresh and clearing reverts to updated sourcefacts", () => {
    let state = refreshPaymentAutomatic(month(), null, bcs("ЛІК"), TODAY).month;
    state = setPaymentDays(state, "person-1", [TODAY, "2026-12-31"], "БР");
    state = refreshPaymentAutomatic(state, null, bcs("ВІДП"), TODAY).month;
    expect(effectivePaymentStatus(state.people[0], TODAY)).toBe("БР");
    expect(effectivePaymentStatus(state.people[0], "2026-12-31")).toBe("БР");
    expect(effectivePaymentDay(state.people[0], TODAY)).toMatchObject({ source: "manual", status: "БР" });
    const cleared = setPaymentDays(state, "person-1", [TODAY], "");
    expect(effectivePaymentStatus(cleared.people[0], TODAY)).toBe("ПУСТО");
    const explicitZero = setPaymentDays(cleared, "person-1", [TODAY], "ПУСТО");
    expect(effectivePaymentStatus(refreshPaymentAutomatic(explicitZero, null, bcs("ОХ"), TODAY).month.people[0], TODAY)).toBe("ПУСТО");
  });
  it("removes deleted sources rather than retaining stale auto facts, while keeping historical people and manual choices", () => {
    const historic = refreshPaymentAutomatic(month([]), null, bcs("ОХ", TODAY, { category: "temporary" }), TODAY).month;
    expect(historic.people[0]).toMatchObject({ category: "temporary", sourceKey: "slot-1" });
    const withManual = setPaymentDays(historic, historic.people[0].id, ["2026-12-01"], "30Б");
    const removed = refreshPaymentAutomatic(withManual, null, {}, TODAY).month;
    expect(removed.people).toHaveLength(1); expect(removed.people[0].automaticDays).toEqual({});
    expect(removed.people[0].days).toEqual({ "2026-12-01": "30Б" });
  });
  it("keeps an incominghistoricalperson's category from a PBD snapshot after removal from Data", () => {
    const source = pbd([crew({ dutyTask: "propertyGuard", inBro: true, members: [member({ person: { ...participant, category: "operational" } })] })]);
    const result = refreshPaymentAutomatic(month([]), source, {}, TODAY);
    expect(result.month.people[0]).toMatchObject({ category: "operational", includedInReport: true });
    expect(result.warnings.join(" ")).not.toContain("категорії");
  });
  it("warns when sourcecategories change inside the month without overwriting the chosenmonthlycategory", () => {
    const sources = { ...bcs("ОХ", "2026-12-08", { category: "attached" }), ...bcs("ОХ", TODAY, { category: "regular" }) };
    const result = refreshPaymentAutomatic(month([person({ category: "temporary" })]), null, sources, TODAY);
    expect(result.month.people).toHaveLength(1); expect(result.month.people[0].category).toBe("temporary");
    expect(result.warnings.join(" ")).toContain("категорія обліку");
  });
  it("matches a uniquely moved person across PBD and BCS without treating the move as a namesake", () => {
    const target = month([person({ sourceKey: "new-slot" })]);
    const result = refreshPaymentAutomatic(target, pbd([crew({ dutyTask: "propertyGuard", inBro: true })]), bcs("ОХ", TODAY, { sourceKey: "new-slot" }), TODAY);
    expect(result.month.people).toHaveLength(1); expect(effectivePaymentStatus(result.month.people[0], TODAY)).toBe("БР");
    expect(result.warnings.join(" ")).not.toContain("однофамільців");
  });
  it("does not guess ambiguous namesakes but accepts their exact key+name matches", () => {
    const snapshots = bcs("ОХ"); snapshots[TODAY].people.push(bcsPerson("ЛІК", { sourceKey: "slot-2" }));
    const ambiguous = refreshPaymentAutomatic(month([person({ sourceKey: "other-slot" })]), null, snapshots, TODAY);
    expect(ambiguous.month.people).toHaveLength(1); expect(ambiguous.month.people[0].automaticDays).toEqual({});
    expect(ambiguous.warnings.join(" ")).toContain("однофамільців");
    const exact = refreshPaymentAutomatic(month([person(), person({ id: "person-2", sourceKey: "slot-2" })]), null, snapshots, TODAY);
    expect(exact.month.people.map((item) => effectivePaymentStatus(item, TODAY))).toEqual(["30", "ПУСТО"]);
  });
  it("supports leapday and a PBD crossing into the nextmonth without paying the wrong month", () => {
    const source = pbd([crew({ dutyTask: "propertyGuard", inBro: true, members: [member({ periods: [period("2028-02-29", "18:01", "2028-03-01", "18:00")] })] })], "2028-03-01");
    const result = refreshPaymentAutomatic(month([person()], "2028-02"), source, {}, "2028-03-01");
    expect(Object.keys(result.month.people[0].automaticDays!)).toEqual(["2028-02-29"]);
    expect(paymentCounts(result.month.people[0], "2028-02")).toMatchObject({ hundred: 1, unfilled: 28 });
  });
  it("warns about concurrent incompatible work without duplicating a paid day", () => {
    const second = crew({ id: "crew2", crewName: "ДОЩ", sourceCrewId: "other-crew", sourcePositionId: "other-position", dutyTask: "propertyGuard", inBro: true });
    const result = refreshPaymentAutomatic(month(), pbd([crew({ dutyTask: "propertyGuard", inBro: true }), second]), {}, TODAY);
    expect(result.warnings.join(" ")).toContain("перетинаються");
    expect(paymentCounts(result.month.people[0], "2026-12").hundred).toBe(2);
  });
  it("exports effective statuses and preserves a separate fullmonth disciplinary decision", () => {
    const automatic = refreshPaymentAutomatic(month(), pbd([crew({ dutyTask: "propertyGuard", inBro: true })]), bcs("ОХ"), TODAY).month;
    const manual = setPaymentDays(automatic, "person-1", [TODAY], "30Б");
    const report = buildPaymentReport(manual, "duty");
    expect(report.people[0].days).toEqual({ "2026-12-08": "БР", "2026-12-09": "30Б" });
    expect(report.people[0]).not.toHaveProperty("automaticDays");
    manual.people[0].discipline = "АЛКО";
    expect(paymentCounts(manual.people[0], "2026-12")).toMatchObject({ hundred: 0, ten: 0, empty: 31 });
    expect(manual.people[0].days[TODAY]).toBe("30Б");
    expect(manual.people[0].automaticDays?.[TODAY].status).toBe("БР");
    expect(effectivePaymentDay(manual.people[0], TODAY).details).toContain("ПАЛЯНИЦЯ");
  });
  it("restores sourcefacts and datedBCS snapshots alongside old manual data, rejecting malformed provenance", () => {
    const sources = bcs("ОХ"); const automatic = refreshPaymentAutomatic(month(), null, sources, TODAY).month;
    const state = { version: 1, selectedMonth: "2026-12", months: { "2026-12": automatic }, bcsSnapshots: sources };
    expect(restorePaymentsWorkspace(structuredClone(state))).toEqual(state);
    for (const mutate of [
      (raw: typeof state) => { raw.months["2026-12"].people[0].automaticDays![TODAY].sourceIds = ["x".repeat(2049)]; },
      (raw: typeof state) => { raw.months["2026-12"].people[0].automaticDays!["2026-12-32"] = raw.months["2026-12"].people[0].automaticDays![TODAY]; },
      (raw: typeof state) => { raw.bcsSnapshots[TODAY].date = "2026-12-08"; },
    ]) { const raw = structuredClone(state); mutate(raw); expect(() => restorePaymentsWorkspace(raw)).toThrow(); }
  });
  it("processes a complete500-person month and roundtrips all evidence without transferring one person's decisions", () => {
    const people = Array.from({ length: 500 }, (_, index) => person({ id: "person-" + index, sourceKey: "slot-" + index, fullName: "ПРИКЛАД " + index, sourceName: "ПРИКЛАД " + index }));
    const snapshots = Object.fromEntries(paymentDays("2026-12").map((date) => [date, { version: 1 as const, date, capturedAt: date + "T08:00:00.000Z", origin: "confirmed" as const, people: people.map((item) => bcsPerson("ОХ", { sourceKey: item.sourceKey, fullName: item.fullName })) }]));
    const input = setPaymentDays(month(people), "person-250", ["2026-12-15"], "БР");
    const result = refreshPaymentAutomatic(input, null, snapshots, "2026-12-31");
    expect(result.warnings).toEqual([]); expect(result.month.people).toHaveLength(500);
    expect(paymentCounts(result.month.people[249], "2026-12")).toMatchObject({ thirty: 31, hundred: 0 });
    expect(paymentCounts(result.month.people[250], "2026-12")).toMatchObject({ thirty: 30, hundred: 1 });
    const payload = JSON.stringify({ version: 1, selectedMonth: "2026-12", months: { "2026-12": result.month }, bcsSnapshots: snapshots });
    expect(validatePaymentsDraftPayload(payload)).toBe(payload);
  });
  it("updates a new BCSmarker while retaining independent previous-day PBD100 during a PBDload failure", () => {
    const source = pbd([crew({ dutyTask: "propertyGuard", inBro: true, members: [member({ periods: [period("2026-12-08", "18:01", "2026-12-08", "23:59")] })] })]);
    const previous = refreshPaymentAutomatic(month(), source, {}, TODAY).month;
    const before = structuredClone(previous);
    const result = refreshPaymentAutomatic(previous, null, bcs("ПТЗ Новостав"), TODAY, { preserveUnavailablePbd: true }).month;
    expect(effectivePaymentStatus(result.people[0], "2026-12-08")).toBe("БР");
    expect(effectivePaymentStatus(result.people[0], TODAY)).toBe("ПУСТО");
    expect(result.people[0].automaticDays?.["2026-12-08"].pbdEvidence).toMatchObject({ status: "БР", priority: 800 });
    expect(previous).toEqual(before);
    expect(refreshPaymentAutomatic(result, null, bcs("ПТЗ Новостав"), TODAY, { preserveUnavailablePbd: true }).month).toEqual(result);
  });
  it("keeps PBD100 primary over currentBCSleave even when PBD is unavailable, without overridingmanualchoices", () => {
    const source = pbd([crew({ dutyTask: "propertyGuard", inBro: true })]);
    const previous = refreshPaymentAutomatic(month(), source, bcs("ВІДП"), TODAY).month;
    expect(previous.people[0].automaticDays?.[TODAY]).toMatchObject({ status: "БР", pbdEvidence: { status: "БР", priority: 800 } });
    const unavailable = refreshPaymentAutomatic(previous, null, bcs("ВІДП"), TODAY, { preserveUnavailablePbd: true });
    expect(effectivePaymentStatus(unavailable.month.people[0], TODAY)).toBe("БР");
    const returned = refreshPaymentAutomatic(unavailable.month, null, bcs("ОХ"), TODAY, { preserveUnavailablePbd: true }).month;
    expect(effectivePaymentStatus(returned.people[0], TODAY)).toBe("БР");
    const manual = setPaymentDays(returned, "person-1", [TODAY], "30Б");
    expect(effectivePaymentStatus(refreshPaymentAutomatic(manual, null, bcs("ВІДП"), TODAY, { preserveUnavailablePbd: true }).month.people[0], TODAY)).toBe("30Б");
    const authoritativeEmpty = refreshPaymentAutomatic(returned, pbd([]), bcs("ОХ"), TODAY, { preserveUnavailablePbd: true }).month;
    expect(effectivePaymentStatus(authoritativeEmpty.people[0], TODAY)).toBe("30");
    expect(authoritativeEmpty.people[0].automaticDays?.[TODAY].pbdEvidence).toBeUndefined();
  });
  it("conservatively preserves legacyPBD records and warns rather than manufacturing unknown mixed evidence", () => {
    const pure = month([person({ automaticDays: { "2026-12-08": { status: "БР", source: "pbd", details: "Зафіксований політ", sourceIds: ["pbd:2026-12-08:flight:f1"] } } })]);
    const restored = refreshPaymentAutomatic(pure, null, bcs("ПТЗ"), TODAY, { preserveUnavailablePbd: true });
    expect(effectivePaymentStatus(restored.month.people[0], "2026-12-08")).toBe("БР");
    expect(restored.warnings.join(" ")).toContain("Точний пріоритет");
    const mixed = month([person({ automaticDays: { [TODAY]: { status: "ПУСТО", source: "bcs", details: "Відпустка та стара робота", sourceIds: ["bcs:2026-12-09:slot-1", "pbd:2026-12-09:flight:f1"] } } })]);
    const frozen = refreshPaymentAutomatic(mixed, null, bcs("ПТЗ"), TODAY, { preserveUnavailablePbd: true });
    expect(effectivePaymentStatus(frozen.month.people[0], TODAY)).toBe("ПУСТО");
    expect(frozen.month.people[0].automaticDays?.[TODAY].pbdEvidence).toBeUndefined();
    expect(frozen.warnings.join(" ")).toContain("старий запис змішує");
    const withoutOption = refreshPaymentAutomatic(mixed, null, bcs("ПТЗ"), TODAY);
    expect(effectivePaymentStatus(withoutOption.month.people[0], TODAY)).toBe("ПУСТО");
  });
  it("strictly restores independentPBD evidence and rejects a forged priority or a BCS reference", () => {
    const current = refreshPaymentAutomatic(month(), pbd([crew({ dutyTask: "propertyGuard", inBro: true })]), bcs("ВІДП"), TODAY).month;
    const state = { version: 1, selectedMonth: "2026-12", months: { "2026-12": current } };
    expect(restorePaymentsWorkspace(structuredClone(state))).toEqual(state);
    for (const patch of [{ priority: 1000 }, { priority: -1 }, { status: "30Б" }, { sourceIds: ["bcs:2026-12-09:slot-1"] }, { sourceIds: [] }]) {
      const invalid = structuredClone(state); Object.assign(invalid.months["2026-12"].people[0].automaticDays![TODAY].pbdEvidence!, patch);
      expect(() => restorePaymentsWorkspace(invalid)).toThrow();
    }
  });
  it("accepts automaticactualBCS edits without an export and preserves manualdays", () => {
    const input = month(); const source = bcs("  птз   Новостав "); source[TODAY].origin = "live";
    const ptz = refreshPaymentAutomatic(input, null, source, TODAY, { preserveUnavailablePbd: true }).month;
    expect(effectivePaymentStatus(ptz.people[0], TODAY)).toBe("ПУСТО");
    source[TODAY].people[0].location = "ВІДП";
    expect(effectivePaymentStatus(refreshPaymentAutomatic(ptz, null, source, TODAY, { preserveUnavailablePbd: true }).month.people[0], TODAY)).toBe("ПУСТО");
    source[TODAY].people[0] = bcsPerson("НАВЧ", { trainingLocation: "external" });
    const training = refreshPaymentAutomatic(ptz, null, source, TODAY, { preserveUnavailablePbd: true }).month;
    expect(effectivePaymentStatus(training.people[0], TODAY)).toBe("ПУСТО");
    const manual = setPaymentDays(training, "person-1", [TODAY], "30");
    source[TODAY].people[0].trainingLocation = "unit";
    const retained = refreshPaymentAutomatic(manual, null, source, TODAY, { preserveUnavailablePbd: true }).month;
    expect(effectivePaymentStatus(retained.people[0], TODAY)).toBe("30");
    expect(retained.people[0].automaticDays?.[TODAY].status).toBe("ПУСТО");
  });
});

describe("daily BCS facts without period inference", () => {
  it("records only the selected day even if legacy range metadata is present", () => {
    const snapshots = history([{ id: "legacy", location: "ЛІК", startDate: "2026-12-01", endDate: "2026-12-20" }]);
    snapshots[TODAY].people[0].location = "ВІДП";
    const result = refreshPaymentAutomatic(month(), null, snapshots, TODAY).month.people[0];
    expect(Object.keys(result.automaticDays!)).toEqual([TODAY]);
    expect(effectivePaymentDay(result, TODAY)).toMatchObject({ status: "ПУСТО", source: "bcs", bcsLocation: "ВІДП" });
    expect(effectivePaymentStatus(result, "2026-12-08")).toBeUndefined();
    expect(effectivePaymentStatus(result, "2026-12-10")).toBeUndefined();
    expect(result.automaticDays?.[TODAY].sourceIds).toEqual(["bcs:2026-12-09:slot-1"]);
  });
  it("keeps a previous day when the next day receives a different status", () => {
    const snapshots = { ...bcs("ПТЗ Новостав", "2026-12-08"), ...bcs("ВІДП", TODAY, { attendancePeriods: [], attendanceHistoryFrom: "2026-12-01" }) };
    const result = refreshPaymentAutomatic(month(), null, snapshots, TODAY).month.people[0];
    expect(effectivePaymentDay(result, "2026-12-08")).toMatchObject({ bcsLocation: "ПТЗ Новостав", status: "ПУСТО" });
    expect(effectivePaymentDay(result, TODAY)).toMatchObject({ bcsLocation: "ВІДП", status: "ПУСТО" });
    expect(Object.keys(result.automaticDays!)).toEqual(["2026-12-08", TODAY]);
  });
  it("does not calculate from old period-only snapshots, but keeps their archive and manual decisions", () => {
    const snapshots = history([{ id: "legacy", location: "ВІДП", startDate: "2026-12-01" }]);
    snapshots[TODAY].origin = "periods";
    const before = structuredClone(snapshots);
    const previous = month([person({ days: { "2026-12-02": "БР" }, automaticDays: { "2026-12-03": { status: "ПУСТО", source: "bcs", details: "Old calculated range", sourceIds: ["bcs:2026-12-09:period:legacy:slot-1"] } } })]);
    const result = refreshPaymentAutomatic(previous, null, snapshots, TODAY).month.people[0];
    expect(result.automaticDays).toEqual({});
    expect(result.days).toEqual({ "2026-12-02": "БР" });
    expect(snapshots).toEqual(before);
  });
  it("never copies an old current status or range to a future BCS day", () => {
    const snapshots = history([{ id: "past", location: "ЛІК", startDate: "2026-12-05", endDate: "2026-12-08" }], "2026-12-10");
    snapshots["2026-12-10"].people[0].location = "ВІДП";
    expect(refreshPaymentAutomatic(month(), null, snapshots, TODAY).month.people[0].automaticDays).toEqual({});
  });
  it("keeps an actual daily fact after roster removal without filling surrounding days", () => {
    const snapshots = { ...bcs("ЛІК", "2026-12-08"), ...bcs("ОХ") };
    snapshots[TODAY].people = [];
    const result = refreshPaymentAutomatic(month([]), null, snapshots, TODAY).month.people[0];
    expect(Object.keys(result.automaticDays!)).toEqual(["2026-12-08"]);
    expect(result.automaticDays?.["2026-12-08"].bcsLocation).toBe("ЛІК");
  });
  it("uses only the actual calendar date across month and leapday boundaries", () => {
    const snapshots = bcs("НАВЧ", "2028-02-29", { trainingLocation: "external" });
    expect(Object.keys(refreshPaymentAutomatic(month([person()], "2028-02"), null, snapshots, "2028-03-01").month.people[0].automaticDays!)).toEqual(["2028-02-29"]);
    expect(refreshPaymentAutomatic(month([person()], "2028-03"), null, snapshots, "2028-03-01").month.people[0].automaticDays).toEqual({});
  });
  it("takes30/100 from actual PBD while preserving the daily BCS label and manual overrides", () => {
    const source = pbd([crew({ flightState: "recorded", flights: [{ id: "f", date: TODAY, time: "09:00" }] })]);
    const result = refreshPaymentAutomatic(month(), source, bcs("ВІДП"), TODAY).month;
    expect(result.people[0].automaticDays?.[TODAY]).toMatchObject({ source: "pbd", status: "БР", bcsLocation: "ВІДП" });
    expect(effectivePaymentStatus(result.people[0], "2026-12-08")).toBe("БР30");
    const manual = setPaymentDays(result, "person-1", [TODAY], "30Б");
    expect(effectivePaymentStatus(refreshPaymentAutomatic(manual, source, bcs("ВІДП"), TODAY).month.people[0], TODAY)).toBe("30Б");
  });
  it("remains stable after repeated daily recalculation and saved-workspace restoration", () => {
    const snapshots = bcs("ВІДР");
    let result = refreshPaymentAutomatic(month(), null, snapshots, TODAY).month;
    const baseline = JSON.stringify(result);
    for (let index = 0; index < 5; index += 1) {
      result = refreshPaymentAutomatic(result, null, snapshots, TODAY).month;
      expect(JSON.stringify(result)).toBe(baseline);
      const state = { version: 1, selectedMonth: "2026-12", months: { "2026-12": result }, bcsSnapshots: snapshots };
      expect(restorePaymentsWorkspace(structuredClone(state))).toEqual(state);
    }
  });
});
