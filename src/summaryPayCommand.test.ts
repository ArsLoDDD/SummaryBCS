import { describe, expect, it } from "vitest";
import { chooseSigner, commandGroups, upsertSigner } from "./summaryPayCommand";
import { indexPaySources, newSummaryPay, payMonthRows, restoreSummaryPay, savePayCard, serializeSummaryPay } from "./summaryPayModel";
import { makeSummaryReport, reportHeader, reportKey, reportSections, reportSetup, saveReportSetup, selectedPayReports } from "./summaryPayReport";
import { payPersonId } from "./summaryPayStorage";
import type { PayBcsFile, PayReportSetup, PaySigner, SummaryPayState } from "./summaryPayTypes";

const month = "2026-12";
const date = (day: number) => month + "-0" + day;
const person = (unit: string, fullName: string, position = "Діловод") => ({ fullName, position, rank: "Звання", unit, location: "ШТАБ" });
const file = (day: number, ...people: PayBcsFile["people"]): PayBcsFile => ({
  kind: "bcs", fileName: "test.xlsx", date: date(day), people, warnings: [],
});
const state = (...files: PayBcsFile[]): SummaryPayState => ({ ...newSummaryPay(), files, month });
const signer = (unit: string, fullName: string, position: string, acting = false): PaySigner => ({
  id: unit + "-" + fullName, personId: payPersonId(fullName), unit, fullName, position, rank: "Звання",
  kind: acting ? "acting" : "commander",
});
const battalion = signer("", "ТЕСТ Батальйон", "Командир батальйону");
const company = signer("1 рота", "ТЕСТ Рота", "Командир 1 роти");
const acting = signer("1 рота", "ТЕСТ Тво", "ТВО командира 1 роти", true);
const blank = (units: string[]): PayReportSetup => ({ independent: units, combined: [], command: {}, headers: {} });
function reports(source: SummaryPayState, setup: PayReportSetup) {
  const index = indexPaySources(source.files, month);
  const rows = payMonthRows(source, index, date(8));
  return selectedPayReports(source, rows, index, index.units, setup, reportSections);
}
const restore = (source: SummaryPayState) => restoreSummaryPay(JSON.parse(serializeSummaryPay(source)));

describe("Рапорти за підпорядкуванням", () => {
  it("зводить групи штабу й ПУ, віддає командирів та цілий підрозділ без підписанта комбату", () => {
    const staff = ["Група персоналу", "Група розвідки", "Група звʼязку", "Група планування", "Група логістики"];
    const chief = signer("Штаб", "ТЕСТ Штаб", "Начальник штабу");
    const control = signer("Пункт управління", "ТЕСТ Пункт", "Командир пункту управління");
    const input = file(1, ...staff.map((unit) => person(unit, "ТЕСТ " + unit)), person("Штаб", chief.fullName, chief.position),
      person("ПУ", control.fullName, control.position), person("ПУ / Зміна 1", "ТЕСТ Зміна"), person("ПУ", "ТЕСТ Інший"),
      person("1 рота", company.fullName, company.position), person("1 рота", "ТЕСТ Екіпаж", "Командир екіпажу"),
      person("ВТЗ", "ТЕСТ Взвод"), person("Медпункт", "ТЕСТ Пропуск"));
    const units = [...new Set(input.people.map((entry) => entry.unit))].filter((unit) => unit !== "Медпункт");
    let setup = blank(units);
    for (const who of [battalion, chief, control, company]) setup = upsertSigner(setup, who);
    const result = reports(state(input), setup);
    const people = (unit: string) => result.find((r) => r.unit === unit)!.preview.people.map((item) => item.fullName).sort();
    expect(result).toHaveLength(4);
    expect(people("")).toEqual([chief.fullName, control.fullName, company.fullName, "ТЕСТ Взвод"].sort());
    expect(people("Штаб")).toEqual(staff.map((name) => "ТЕСТ " + name).sort());
    expect(people("Пункт управління")).toEqual(["ТЕСТ Зміна", "ТЕСТ Інший"].sort());
    expect(people("1 рота")).toEqual(["ТЕСТ Екіпаж"]);
    const all = result.flatMap((item) => item.preview.people.map((p) => p.id));
    expect(new Set(all).size).toBe(input.people.length - 1);
    expect(all).toHaveLength(new Set(all).size);
    for (const { unit, preview } of result) {
      const header = { ...reportHeader(setup, unit), unitShortName: unit || "Бат", militaryUnit: "А", unitFullNameGenitive: "Зразка" };
      const output = makeSummaryReport(month, header, ["30"], preview);
      expect(output.signerFullName).toBe(setup.command?.[reportKey(unit)].fullName);
      expect(output.people.every((p) => p.fullName !== output.signerFullName)).toBe(true);
    }
  });

  it("подає за ТВО лише у своїй роті, зберігає дні іншої роти й один запис стягнення", () => {
    const other = signer("2 рота", "ТЕСТ Інша", "Командир 2 роти");
    const one = () => person("1 рота", acting.fullName, acting.position);
    const two = person("2 рота", acting.fullName);
    const source = savePayCard(state(file(1, two), file(2, one(), person("1 рота", "ТЕСТ Другий")), file(3, one())),
      acting.personId!, {}, { sanctions: { [month]: { unit: "1 рота", order: "Наказ", from: date(3), through: date(3) } } });
    let setup = blank(["1 рота", "2 рота"]);
    for (const who of [battalion, company, acting, other]) setup = upsertSigner(setup, who);
    const result = reports(source, setup);
    const days = (unit: string) => result.find((r) => r.unit === unit)!.preview.people.find((p) => p.id === acting.personId)?.days;
    expect(days("")).toEqual({ [date(2)]: "30", [date(3)]: "ПУСТО" });
    expect(days("1 рота")).toBeUndefined();
    expect(days("2 рота")).toEqual({ [date(1)]: "30" });
    expect(result.flatMap((item) => item.preview.people.filter((p) => p.discipline))).toHaveLength(1);
    expect(reportHeader(setup, "1 рота").signerPosition).toBe(acting.position);
    const fallback = reports(source, chooseSigner(setup, "1 рота"));
    expect(fallback.find((r) => !r.unit)!.preview.people).toHaveLength(2);
    expect(fallback.some((r) => r.unit === "1 рота")).toBe(false);
  });

  it("при заміщенні подає за обох від батальйону, при вакансії лише за ТВО", () => {
    const input = state(file(1, person("1 рота", company.fullName), person("1 рота", acting.fullName),
      person("1 рота", "ТЕСТ Екіпаж", "Командир екіпажу")));
    const setup = [battalion, company, acting].reduce<PayReportSetup>(upsertSigner, blank(["1 рота"]));
    const saved = restore(saveReportSetup(input, setup));
    const [common, own] = reports(saved, reportSetup(saved, ""));
    expect(common.preview.people.map((item) => item.fullName).sort()).toEqual([company.fullName, acting.fullName].sort());
    expect(own.preview.people.map((item) => item.fullName)).toEqual(["ТЕСТ Екіпаж"]);
    const vacant = { ...setup, command: { battalion, [reportKey("1 рота")]: acting } };
    expect(reports(saved, vacant)[0].preview.people.map((item) => item.fullName)).toEqual([acting.fullName]);
  });

  it("зберігає довідник, місячний вибір і попередній підпис після редагування, не продовжує ТВО автоматично", () => {
    const setup = [company, acting, battalion].reduce<PayReportSetup>(upsertSigner, blank(["1 рота"]));
    const saved = restore(saveReportSetup(state(), setup));
    expect(reportSetup(saved, "")).toEqual(setup);
    const next = { ...saved, month: "2027-01" };
    const draft = reportSetup(next, "");
    expect(draft.signers).toEqual([company, acting, battalion]);
    expect(draft.command).toEqual({ battalion });
    const newer = restore(saveReportSetup(next, upsertSigner(draft, { ...acting, rank: "Інше звання" })));
    expect(reportHeader(reportSetup(newer, ""), "1 рота").signerRank).toBe("Інше звання");
    expect(reportHeader(reportSetup({ ...newer, month }, ""), "1 рота").signerRank).toBe(acting.rank);
    expect(newer.reportSigners).toHaveLength(3);
    expect(() => restore({ ...saved, reportSigners: [acting, acting] })).toThrow();
    expect(() => restore(saveReportSetup(state(), { ...setup, command: { battalion: company } }))).toThrow();
  });

  it("пропонує посади з БЧС, але без вибору не призначає і не створює окремий рапорт", () => {
    const source = state(file(1, person("Управління батальйону", "ТЕСТ Нач", "Начальник штабу"),
      person("Група персоналу", "ТЕСТ Учасник"), person("1 рота", acting.fullName, acting.position)));
    const index = indexPaySources(source.files, month);
    const groups = commandGroups(index.units, payMonthRows(source, index), index);
    expect(groups.find((group) => group.key === "Штаб")?.candidates.some((item) => item.kind === "commander")).toBe(true);
    expect(groups.find((group) => group.key === "1 рота")?.candidates[0].kind).toBe("acting");
    const setup = blank(index.units);
    expect(reports(source, setup).map((item) => item.unit)).toEqual([""]);
    const manual = upsertSigner(setup, { ...acting, personId: undefined });
    expect(reports(source, manual)[0].preview.people).toHaveLength(3);
  });
});
