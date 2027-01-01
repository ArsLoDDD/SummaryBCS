import { describe, expect, it } from "vitest";
import { changePayDays, indexPaySources, newSummaryPay, payMonthRows, savePayCard, setPayProfile } from "./summaryPayModel";
import { defaultApprovals } from "./summaryPayText";
import { assignReportUnits, completeReportHeader, mainReportSections, makeSummaryReport, payReportPreview, reportHeader, reportPeriodLabels, reportSections, reportSetup,
  reportUnits, saveReportSetup, selectedPayReports, summaryReportName, type ReportSection } from "./summaryPayReport";
import { payPersonId, restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import type { PayBcsFile, SummaryPayState } from "./summaryPayTypes";

const month = "2024-02", day = (n: number) => month + "-" + String(n).padStart(2, "0");
const unit = "Група 1", other = "Група 2";
const name = "ЗРАЗОК Тест", id = payPersonId(name);
const bcs = (n: number, group = unit, location = "ШТАБ"): PayBcsFile => ({
  fileName: day(n) + ".xlsx", kind: "bcs", date: day(n), warnings: [],
  people: [{ fullName: name, rank: group === unit ? "звання А" : "звання Б", position: "Посада", unit: group, location }],
});
const base = (...files: PayBcsFile[]): SummaryPayState => ({ ...newSummaryPay(), month, files });
const restore = (state: SummaryPayState) => restoreSummaryPay(JSON.parse(serializeSummaryPay(state)));
const setup = { independent: [unit], headers: {} };
const header = { ...reportHeader(setup, unit), unitFullNameGenitive: "Групи 1", militaryUnit: "Тест" };
function view(state: SummaryPayState, selected = "", sections: readonly ReportSection[] = reportSections, delegated: string[] = []) {
  const index = indexPaySources(state.files, month);
  const rows = payMonthRows(state, index, day(29));
  return payReportPreview(state, rows, index, index.units, delegated, selected, sections);
}

describe("Рапорт на ДВ у Зведенні", () => {
  it("об'єднує 30 та БР 30, зберігає прогалини й розділяє 100 та 10", () => {
    let state = base(bcs(1), bcs(2, unit, "На позиції"), bcs(4), bcs(5, unit, "ВІДП"), bcs(6));
    state = changePayDays(state, id, day(6), day(6), "ПУСТО");
    state = changePayDays(state, id, day(7), day(8), "БР");
    state = changePayDays(state, id, day(29), day(29), "30Б");
    const preview = view(state);
    expect(preview.counts).toEqual({ "30": { people: 1, days: 3 }, "100": { people: 1, days: 2 },
      "10": { people: 1, days: 1 }, sanctions: { people: 0, days: 0 } });
    expect(reportPeriodLabels(preview.people[0]).map(({ dates }) => dates))
      .toEqual(["01.02.2024 – 02.02.2024", "04.02.2024", "07.02.2024 – 08.02.2024", "29.02.2024"]);
    const single = view(state, "", ["10"]);
    expect(single.people[0].days).toEqual({ [day(29)]: "30Б" });
    expect(makeSummaryReport(month, header, ["10"], single)).toMatchObject({
      month, kind: "summary", sections: ["10"], unitShortName: unit, militaryUnit: header.militaryUnit,
      parameters: { unitFullNameGenitive: "Групи 1" },
    });
    expect(summaryReportName(month, header, ["10"])).toContain("10 000");
    expect(() => makeSummaryReport(month, header, ["sanctions"], view(state, "", ["sanctions"]))).toThrow();
  });

  it("один день належить одному подавачу навіть після переходу та повернення", () => {
    const original = base(bcs(1), bcs(3, other), bcs(4, other), bcs(5));
    let state = changePayDays(original, id, day(1), day(5), "БР");
    expect(view(state).checks.some((issue) => issue.date === day(2))).toBe(true);
    expect(view(state).counts["100"].days).toBe(4);
    state = setPayProfile(state, id, { units: [{ unit, from: day(2), through: day(2) }] });
    const company = view(state, unit, reportSections, [unit]);
    const parent = view(state, "", reportSections, [unit]);
    expect(company.people[0].rank).toBe("звання А");
    expect(parent.people[0].rank).toBe("звання Б");
    expect(Object.keys(company.people[0].days)).toEqual([day(1), day(2), day(5)]);
    expect(Object.keys(parent.people[0].days)).toEqual([day(3), day(4)]);
    expect(parent.counts["100"].days + company.counts["100"].days).toBe(view(state).counts["100"].days);
    expect(view(state, "", reportSections, [unit, other]).people).toHaveLength(0);
  });

  it("стягнення підтверджується вручну, належить одному підрозділу й не змінює джерела", () => {
    const original = changePayDays(base(bcs(1), bcs(4, other, "СЗЧ")), id, day(1), day(4), "БР");
    const profile = { periods: [{ from: day(1), through: day(1) }, { from: day(4), through: day(4) }] };
    const state = restore(savePayCard(original, id, profile, { taxId: "00102",
      sanctions: { [month]: { order: "Наказ № 123", unit: other } } }));
    expect(view(state, unit, reportSections, [unit]).people).toHaveLength(0);
    const parent = view(state, "", reportSections, [unit]);
    expect(parent.people).toHaveLength(1);
    expect(parent.people[0]).toMatchObject({ taxId: "00102", discipline: "Наказ № 123", days: { [day(1)]: "ПУСТО", [day(4)]: "ПУСТО" } });
    expect(view(state, "", ["30", "100", "10"]).people).toHaveLength(0);
    expect(parent.counts["100"].days).toBe(0);
    expect(state.edits).toEqual(original.edits);
    const reset = savePayCard(state, id, profile, { taxId: "00102" });
    expect(view(reset).counts["100"].days).toBe(2);
    expect(view(reset).counts.sanctions.people).toBe(0);
    const next = { ...state, month: "2024-03" };
    expect(payMonthRows(next)[0].sanction).toBeUndefined();
    expect(view(base(bcs(1, unit, "СЗЧ"))).counts.sanctions.people).toBe(0);
  });

  it("не переносить підстави наступного місяця і читає старі чернетки", () => {
    const old = base(bcs(1));
    expect(restore(old)).toEqual(old);
    const data = { ...setup, headers: { ["unit:" + unit]: { ...header, signerRank: "звання А", basisSecond: "Тест" } } };
    const state = restore(saveReportSetup(old, data));
    expect(reportSetup(state, "")).toEqual(data);
    const next = reportSetup({ ...state, month: "2024-03" }, "");
    expect(reportHeader(next, unit)).toEqual({ ...header, signerRank: "звання А" });
    expect(reportHeader(data, unit).basisSecond).toBe("Тест");
    expect(reportSetup({ ...state, month: "2024-01" }, "").headers).toEqual({});
    const raw = JSON.parse(serializeSummaryPay(state));
    expect(() => restoreSummaryPay({ ...raw, reportMonths: { broken: data } })).toThrow();
    expect(() => restoreSummaryPay({ ...raw, reportPeople: { [id]: { sanctions: { [month]: { order: "" } } } } })).toThrow();
    expect(() => restoreSummaryPay({ ...raw, reportMonths: { [month]: { ...data, independent: [unit, unit] } } })).toThrow();
  });

  it("розділяє підпорядкування, кілька видів виплат і стягнення за частину місяця", () => {
    const raw = changePayDays(base(...Array.from({ length: 8 }, (_, k) => bcs(k + 1))), id, day(2), day(5), "БР");
    const marked = changePayDays(raw, id, day(8), day(8), "30Б");
    const state = restore(savePayCard(marked, id, {}, {
      attachedMonths: [month], taxId: "000012",
      sanctions: { [month]: { order: "Наказ", unit, from: day(4), through: day(6) } },
    }));
    const preview = view(state, "", mainReportSections);
    expect(preview.people).toHaveLength(1);
    expect(preview.people[0]).toMatchObject({ category: "attached", taxId: "000012", discipline: "Наказ" });
    expect(reportPeriodLabels(preview.people[0])).toEqual([
      { name: "30 000", dates: "01.02.2024" },
      { name: "100 000 · III", dates: "02.02.2024 – 03.02.2024" },
      { name: "Стягнення", dates: "04.02.2024 – 06.02.2024" },
      { name: "30 000", dates: "07.02.2024" },
    ]);
    expect(view(state, "", ["100"]).people[0].days).toEqual({ [day(2)]: "БР", [day(3)]: "БР" });
    expect(view(state, "", ["sanctions"]).people[0].days).toEqual({
      [day(4)]: "ПУСТО", [day(5)]: "ПУСТО", [day(6)]: "ПУСТО",
    });
    const ten = makeSummaryReport(month, { ...header, tenBasis: "Наказ для {{підрозділ}}" }, ["10"], view(state, "", ["10"]));
    expect(ten.parameters).toMatchObject({ basisSecond: "", basisThird: "", sectionThreeThird: "" });
    expect(ten.tenBasis).toBe("Наказ для Групи 1");
    const combined = makeSummaryReport(month, { ...header, tenBasis: "Інша підстава" }, reportSections, view(state));
    expect(combined.tenBasis).toBe("Інша підстава");
    expect(combined.parameters.basisSecond).toContain("Журнали");
    expect(ten.petition).toBe("");
    expect(ten.approvals).toEqual([]);
    expect(ten.people[0].days).toEqual({ [day(8)]: "30Б" });
    expect(state.edits).toEqual(marked.edits);
  });

  it("підставляє дані в обидва клопотання і п’ять погоджень, не змішує тексти різних сум", () => {
    const full = { ...header, areaText: "Один\n\n Два ", corpsUnitCode: "Вищий", corpsOrderReference: "№ 1",
      unitOrderReference: "№ 2", basisSecond: "Журнал {{частина}}", basisThird: "Перелік", tenBasis: "Тільки десять" };
    const custom = defaultApprovals.map((item, i) => ({ ...item, rank: "Ранг " + i, fullName: "ЗРАЗОК Особа" + i }));
    const saved = { independent: [unit], headers: { ["unit:" + unit]: full }, approvals: custom };
    const state = restore(saveReportSetup(changePayDays(base(bcs(1), bcs(2)), id, day(1), day(1), "БР"), saved));
    expect(reportSetup(state, "")).toEqual(saved);
    const data = makeSummaryReport(month, full, mainReportSections, view(state, unit, mainReportSections, [unit]), custom);
    expect(data.parameters).toMatchObject({ combatAreas: ["Один", "Два"], basisSecond: "Журнал Тест", basisThird: "Перелік" });
    expect(data.petition).toContain("за лютий 2024 року");
    expect(data.parameters.sectionThreeFirst).toContain("Вищий № 1");
    expect(data.parameters.sectionThreeFirst).toContain("Тест № 2");
    expect(data.parameters.sectionThreeThird).toContain("100 000");
    expect(data.approvals).toHaveLength(5);
    expect(data.approvals[0].text).toContain("частини Тест");
    expect(data.approvals[4].rank).toBe("Ранг 4");
    expect(JSON.stringify(data)).not.toMatch(/\{\{|Тільки десять/u);
    const one = makeSummaryReport(month, full, ["100"], view(state, unit, ["100"]));
    expect(one.parameters.basisThird).toBe("");
    expect(one.petition).toBe("");
    const next = reportSetup({ ...state, month: "2024-03" }, "");
    expect(next.approvals).toEqual(custom);
    const nextHeader = reportHeader(next, unit);
    expect(nextHeader.corpsUnitCode).toBe("Вищий");
    expect(nextHeader.areaText).toBeUndefined();
    expect(nextHeader.tenBasis).toBeUndefined();
    expect(nextHeader.basisSecond).not.toEqual(full.basisSecond);
  });

  it("перевіряє весь місяць, незалежно від сторінки й фільтра пошуку", () => {
    const files = Array.from({ length: 29 }, (_, k) => {
      const f = bcs(k + 1);
      f.people = Array.from({ length: 365 }, (_, i) => ({ ...f.people[0], fullName: "ПРИКЛАД Особа" + i,
        unit: (i + k) % 2 === 0 ? unit : other }));
      return f;
    });
    const state = restore(base(...files));
    const first = view(state, unit, reportSections, [unit]);
    const second = view(state, "", reportSections, [unit]);
    expect(first.people.length).toBe(365);
    expect(second.people.length).toBe(365);
    expect(first.counts["30"].days + second.counts["30"].days).toBe(365 * 29);
    const paid = new Set([...first.people, ...second.people].flatMap((line) =>
      Object.keys(line.days).map((date) => line.id + date)));
    expect(paid.size).toBe(365 * 29);
  });
});

describe("Спільні й окремі рапорти на ДВ", () => {
  const third = "Група 3";
  const excluded = "Група 4";
  const units = [unit, other, third, excluded];
  const scope = { combined: [unit, other], independent: [third] };
  function reports(state: SummaryPayState, selection = scope) {
    const index = indexPaySources(state.files, month);
    return selectedPayReports(state, payMonthRows(state, index, day(29)), index, units, selection, reportSections);
  }

  it("починає з явного вибору, зберігає старі налаштування і не додає нові підрозділи до вибраних", () => {
    const state = base(bcs(1));
    expect(reportUnits(units, reportSetup(state, ""))).toEqual({ combined: [], independent: [] });
    expect(reportUnits(units, reportSetup(state, other))).toEqual({ combined: [], independent: [other] });
    expect(reportUnits(units, setup)).toEqual({ combined: [other, third, excluded], independent: [unit] });
    const saved = restore(saveReportSetup(state, { ...scope, headers: {} }));
    expect(reportUnits([...units, "Додано"], reportSetup(saved, ""))).toEqual(scope);
    expect(reportUnits(units, reportSetup({ ...saved, month: "2024-03" }, ""))).toEqual(scope);
    const omitted = restore(saveReportSetup(saved, { ...setup, combined: [] }));
    expect(reportSetup(omitted, "")).toMatchObject({ combined: [], independent: [unit] });
    expect(() => restore(saveReportSetup(state, { ...setup, combined: [unit] }))).toThrow();
    expect(() => restore(saveReportSetup(state, { ...setup, combined: [other, other] }))).toThrow();
  });

  it("кожний підрозділ входить щонайбільше в один рапорт, включно зі спільним на один підрозділ", () => {
    const state = base(bcs(1), bcs(2, other), bcs(3, third), bcs(4, excluded));
    expect(assignReportUnits(units, scope, "combined")).toEqual({ combined: units, independent: [] });
    expect(assignReportUnits(units, scope, "independent")).toEqual({ combined: [], independent: units });
    expect(reports(state, assignReportUnits(units, scope, "omit"))).toHaveLength(0);
    const single = assignReportUnits(units, scope, "independent", other);
    expect(single).toEqual({ combined: [unit], independent: [other, third] });
    const selected = reports(state, assignReportUnits(units, single, "omit", third));
    expect(selected.map((r) => r.preview.units)).toEqual([[unit], [other]]);
    expect(selected.map((r) => r.preview.people[0].days)).toEqual([{ [day(1)]: "30" }, { [day(2)]: "30" }]);
  });

  it("ділить дні однієї людини між рапортами, зберігає окремий підпис і враховує стягнення лише раз", () => {
    const source = base(bcs(1), bcs(2, other), bcs(3, third), bcs(4, excluded), bcs(5), bcs(6, third), bcs(7, other));
    const state = savePayCard(source, id, {}, { sanctions: { [month]: { unit: third, order: "Зразок", from: day(5), through: day(6) } } });
    const [common, separate] = reports(state);
    expect(common.preview.units).toEqual([unit, other]);
    expect(common.preview.people).toHaveLength(1);
    expect(common.preview.people[0].days).toEqual({ [day(1)]: "30", [day(2)]: "30", [day(7)]: "30" });
    expect(common.preview.counts.sanctions.people).toBe(0);
    expect(separate.preview.units).toEqual([third]);
    expect(separate.preview.people[0]).toMatchObject({ discipline: "Зразок",
      days: { [day(3)]: "30", [day(5)]: "ПУСТО", [day(6)]: "ПУСТО" } });
    expect(separate.preview.counts.sanctions.people).toBe(1);
    const config = { ...scope, headers: { battalion: header, ["unit:" + third]: { ...header, unitShortName: third, signerFullName: "Підписант" } } };
    expect(completeReportHeader(reportHeader(config, ""))).toBe(true);
    expect(completeReportHeader(reportHeader(config, third))).toBe(true);
    expect(completeReportHeader(reportHeader(config, excluded))).toBe(false);
    const files = [common, separate].map((item) => makeSummaryReport(month, reportHeader(config, item.unit), reportSections, item.preview));
    expect(files.map((f) => f.signerFullName)).toEqual(["", "Підписант"]);
    const dates = files.flatMap((f) => Object.keys(f.people[0].days));
    expect(dates).toHaveLength(new Set(dates).size);
    expect(dates).not.toContain(day(4));
  });
});
