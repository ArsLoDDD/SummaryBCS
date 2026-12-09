import { describe, expect, it } from "vitest";
import { editorPersonnelRows, normalizeEditorData } from "./bcsEditorData";
import { createBlock, emptyPerson, personKey } from "./structure";
import { PAYMENT_OPTIONS, buildPaymentReport, createPaymentsWorkspace, currentPaymentMonth, openPaymentsMonth, paymentCounts, paymentDays, paymentExportIssues, paymentFileName, paymentMonthLabel, paymentStatusLabel, restorePaymentsWorkspace, setPaymentDays, shiftPaymentMonth, syncPaymentPeople, updatePaymentMonth, validatePaymentsDraftPayload } from "./paymentsModel";

function data() {
  const blocks = ["companyManagement", "crew", "attached", "operationalSubordination", "temporary", "temporaryActing"].map((kind) => createBlock(kind as Parameters<typeof createBlock>[0]));
  return normalizeEditorData(blocks, Object.fromEntries(blocks.map((block, index) => [personKey(block.id, 0), { ...emptyPerson(block.id), fullName: `ПРИКЛАД ${index}`, rank: "солдат", position: `Посада ${index}`, location: "НА ПОЗИЦІЇ" }])));
}
describe("manual payments", () => {
  it("copies the roster in staff order and leaves every day unassigned regardless of BCS status", () => {
    const source = data(); const before = structuredClone(source);
    const state = createPaymentsWorkspace("2026-12", "1 РУБпАК", source);
    const month = state.months[state.selectedMonth];
    expect(month.people.map((person) => person.fullName)).toEqual(editorPersonnelRows(source).filter(({ person }) => person.fullName).map(({ person }) => person.fullName));
    expect(month.people.map((person) => person.category)).toEqual(["regular", "regular", "attached", "operational", "temporary", "temporary"]);
    expect(month.people.every((person) => Object.keys(person.days).length === 0 && !person.discipline)).toBe(true);
    expect(paymentCounts(month.people[0], month.month)).toEqual({ hundred: 0, thirty: 0, ten: 0, empty: 0, unfilled: 31 });
    expect(source).toEqual(before);
  });
  it("matches original manual codes but displays 10, not obsolete 30Б", () => {
    expect(PAYMENT_OPTIONS.map((item) => item.value)).toEqual(["БР", "БР30", "30Б", "30", "ПУСТО"]);
    expect(paymentStatusLabel("30Б")).toBe("10");
    expect(paymentStatusLabel("ПУСТО")).toBe("—");
    expect(paymentStatusLabel()).toBe("");
  });
  it("handles leap February and year edges without local timezone drift", () => {
    expect(paymentDays("2028-02")).toHaveLength(29);
    expect(paymentDays("2026-02").at(-1)).toBe("2026-02-28");
    expect(shiftPaymentMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftPaymentMonth("2027-01", -1)).toBe("2026-12");
    expect(paymentMonthLabel("2026-12")).toBe("грудень 2026");
    expect(currentPaymentMonth(new Date(2026, 11, 9))).toBe("2026-12");
    expect(currentPaymentMonth(new Date("2026-11-30T23:30:00Z"))).toBe("2026-12");
    expect(currentPaymentMonth(new Date("2026-06-30T22:30:00Z"))).toBe("2026-07");
    for (const invalid of ["2026-2", "2026-13", "1999-12", "2201-01", "../../bad"]) expect(() => paymentDays(invalid)).toThrow();
  });
  it("updates only selected dates of one person including future dates and external personnel", () => {
    const state = createPaymentsWorkspace("2026-12", "Рота", data()); const month = state.months["2026-12"];
    const before = structuredClone(month); const external = month.people[2];
    const next = setPaymentDays(month, external.id, ["2026-12-01", "2026-12-31"], "БР");
    expect(next.people[2].days).toEqual({ "2026-12-01": "БР", "2026-12-31": "БР" });
    expect(next.people[0]).toBe(month.people[0]);
    expect(month).toEqual(before);
    expect(setPaymentDays(next, external.id, ["2026-12-01"], "ПУСТО").people[2].days["2026-12-01"]).toBe("ПУСТО");
    expect(setPaymentDays(next, external.id, ["2026-12-01"], "").people[2].days["2026-12-01"]).toBeUndefined();
    expect(() => setPaymentDays(month, external.id, ["2027-01-01"], "30")).toThrow();
    expect(() => setPaymentDays(month, "missing", ["2026-12-01"], "30")).toThrow();
  });
  it("keeps month snapshots, metadata and removed people without carrying decisions forward", () => {
    const source = data();
    let state = createPaymentsWorkspace("2026-12", "Рота", source);
    state = updatePaymentMonth(state, (month) => setPaymentDays(month, month.people[0].id, ["2026-12-01"], "30Б"));
    const month = state.months["2026-12"]; month.people[0].taxId = "0012345678"; month.people[0].discipline = "СЗЧ"; month.people[2].includedInReport = false;
    month.parameters.militaryUnit = "А0000"; month.parameters.combatAreas = ["Ділянка тестування"];
    const next = openPaymentsMonth(state, "2027-01", "Інша рота", source);
    expect(next.months["2026-12"]).toBe(month);
    expect(next.months["2027-01"].people.every((person) => !person.discipline && !Object.keys(person.days).length)).toBe(true);
    expect(next.months["2027-01"].people[0].taxId).toBe("0012345678");
    expect(next.months["2027-01"].people[2].includedInReport).toBe(false);
    expect(next.months["2027-01"].parameters.militaryUnit).toBe("А0000");
    expect(next.months["2027-01"].parameters.combatAreas).not.toBe(month.parameters.combatAreas);
    expect(openPaymentsMonth(next, "2026-12", "Переписана назва", source).months["2026-12"]).toBe(month);
    const roster = structuredClone(source); delete roster.peopleBySlot[personKey(roster.blocks[0].id, 0)];
    const refreshed = syncPaymentPeople(month, roster);
    expect(refreshed.people.find((person) => person.id === month.people[0].id)).toEqual(month.people[0]);
  });
  it("preserves moved unique people but never gives a replacement the old person's money", () => {
    const source = data(); const month = createPaymentsWorkspace("2026-12", "Рота", source).months["2026-12"];
    month.people.find((person) => person.fullName === "ПРИКЛАД 0")!.days["2026-12-01"] = "БР";
    const roster = structuredClone(source);
    const first = personKey(roster.blocks[0].id, 0); const second = personKey(roster.blocks[1].id, 0);
    [roster.peopleBySlot[first], roster.peopleBySlot[second]] = [roster.peopleBySlot[second], roster.peopleBySlot[first]];
    const moved = syncPaymentPeople(month, roster);
    expect(moved.people).toHaveLength(month.people.length);
    expect(moved.people.find((person) => person.fullName === "ПРИКЛАД 0")?.days).toEqual({ "2026-12-01": "БР" });
    roster.peopleBySlot[first].fullName = "ЗАМІНА Іван";
    const replaced = syncPaymentPeople(month, roster);
    expect(replaced.people.find((person) => person.fullName === "ЗАМІНА Іван")?.days).toEqual({});
  });
  it("counts manual categories together exactly as report sections and retains days under a monthly sanction", () => {
    const month = createPaymentsWorkspace("2026-12", "Рота", data()).months["2026-12"]; const person = month.people[0];
    person.days = { "2026-12-01": "БР", "2026-12-02": "БР30", "2026-12-03": "30", "2026-12-04": "30Б", "2026-12-05": "ПУСТО" };
    expect(paymentCounts(person, month.month)).toEqual({ hundred: 1, thirty: 2, ten: 1, empty: 1, unfilled: 26 });
    person.discipline = "АЛКО";
    expect(paymentCounts(person, month.month)).toEqual({ hundred: 0, thirty: 0, ten: 0, empty: 31, unfilled: 0 });
    expect(person.days["2026-12-01"]).toBe("БР");
  });
  it("builds native input with explicit metadata and short-unit name in both filenames", () => {
    const month = createPaymentsWorkspace("2026-12", "1 РУБпАК", data()).months["2026-12"];
    expect(paymentExportIssues(month)).toHaveLength(2);
    month.parameters.unitFullNameGenitive = "1 роти"; month.parameters.militaryUnit = "А0000";
    expect(paymentExportIssues(month)).toEqual([]);
    const report = buildPaymentReport(month, "duty");
    expect(report.parameters.unitFullNameGenitive).toBe("1 роти");
    expect(report.people[0].days).not.toBe(month.people[0].days);
    expect(paymentFileName(month, "duty")).toBe("Рапорт на ДВ 1 РУБпАК грудень 2026.xlsx");
    expect(paymentFileName(month, "tenK")).toBe("Рапорт 10к грудень 2026 1 РУБпАК.xlsx");
    month.parameters.unitShortName = "../bad/name:*";
    expect(paymentFileName(month, "duty")).not.toContain("/");
  });
  it("round-trips partially filled data but rejects any invalid record instead of clearing facts", () => {
    const state = createPaymentsWorkspace("2026-12", "Рота", data());
    const payload = JSON.stringify(state);
    expect(restorePaymentsWorkspace(JSON.parse(payload))).toEqual(state);
    expect(validatePaymentsDraftPayload(payload)).toBe(payload);
    const badStatus = JSON.parse(payload); badStatus.months["2026-12"].people[0].days["2026-12-01"] = "AUTOMATIC";
    const badDate = JSON.parse(payload); badDate.months["2026-12"].people[0].days["2026-12-32"] = "БР";
    const duplicate = JSON.parse(payload); duplicate.months["2026-12"].people[1].id = duplicate.months["2026-12"].people[0].id;
    for (const invalid of [null, {}, { ...state, version: 99 }, badStatus, badDate, duplicate]) expect(() => restorePaymentsWorkspace(invalid)).toThrow();
    expect(() => validatePaymentsDraftPayload("x".repeat(20 * 1024 * 1024 + 1))).toThrow("20 МБ");
  });
});
