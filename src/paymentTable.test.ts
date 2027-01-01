import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { normalizeEditorData } from "./bcsEditorData";
import { createBlock, emptyPerson, personKey } from "./structure";
import {
  blankPaymentParameters, buildPaymentReport, createPaymentsWorkspace, effectivePaymentStatus, openPaymentsMonth,
  paymentDays, restorePaymentsWorkspace, serializePaymentsWorkspace, setPaymentDays, syncPaymentPeople, updatePaymentMonth,
  type PaymentDayChoice, type PaymentMonth, type PaymentPerson,
} from "./paymentsModel";
import { buildPaymentTable, exportPaymentTable, paymentTableFileName, readPaymentTable, validatePaymentTable, type PaymentTable } from "./paymentTable";
import { applyPaymentTable, dayKey, importCounts, initialPaymentSelection, planPaymentImport } from "./paymentTableMerge";
import PaymentsWorkspace from "./PaymentsWorkspace";

vi.mock("@tauri-apps/api/core", async (original) => ({ ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn() }));
const month = "2028-02";
const [d1, d2, d3, d4, d5] = paymentDays(month);
const person = (fullName = "МАКЕТ Олена", id = "local"): PaymentPerson => ({
  fullName, id, sourceKey: "block:1", sourceName: fullName.toLocaleUpperCase("uk"), rank: "Тест", position: "Посада", unitName: "Група",
  category: "regular", taxId: "private-test-value", discipline: "", includedInReport: true, days: {},
});
const local = (...people: PaymentPerson[]): PaymentMonth => ({ month, parameters: blankPaymentParameters("Підрозділ А"), people });
const table = (...people: PaymentPerson[]) => buildPaymentTable(local(...people));
const preview = (target: PaymentMonth, input: PaymentTable) => {
  const plan = planPaymentImport(target, input);
  const selection = initialPaymentSelection(plan);
  return { plan, selection, apply: () => applyPaymentTable(plan, selection) };
};

describe("обмін таблицями виплат", () => {
  it("has separate import and export controls without requiring a report signatory", () => {
    const markup = renderToStaticMarkup(createElement(PaymentsWorkspace, { source: null, onOpenData: () => undefined }));
    expect(markup).toContain("Експорт таблиці");
    expect(markup).toContain("Імпорт виплат");
    expect(paymentTableFileName(local())).toBe("Виплати Підрозділ А лютий 2028.xlsx");
  });

  it("uses the roster’s company for the workbook when report parameters are blank and keeps the crew label separate", () => {
    const sheet = local({ ...person(), unitName: "Екіпаж «Альфа»" });
    sheet.parameters.unitShortName = "   ";
    expect(buildPaymentTable(sheet, " 2 РУБАК ")).toMatchObject({
      unitName: "2 РУБАК", people: [{ unitName: "Екіпаж «Альфа»" }],
    });
    expect(paymentTableFileName(sheet, " 2 РУБАК ")).toBe("Виплати 2 РУБАК лютий 2028.xlsx");
    expect(buildPaymentTable(sheet).unitName).toBe("");
    sheet.parameters.unitShortName = "1 рота";
    expect(buildPaymentTable(sheet, "2 РУБАК").unitName).toBe("1 рота");
  });

  it("exports every day code, including a leap day and an explicit zero, without leaking card metadata", () => {
    const choices: PaymentDayChoice[] = ["БР", "БР30", "30Б", "30", "ПУСТО", "ВІДП", "ВІДР", "ЛІК", "НАВЧ", "ПТЗ"];
    const dates = [...paymentDays(month).slice(0, 9), month + "-29"];
    const original = person();
    original.paymentAliases = [{ fullName: "Попереднє ім’я", sourceKey: "old" }];
    original.automaticDays = { [month + "-15"]: { status: "ПУСТО", bcsLocation: "ПТЗ", details: "hidden", source: "bcs", sourceIds: ["source"] } };
    let record = local(original);
    choices.forEach((choice, i) => { record = setPaymentDays(record, original.id, [dates[i]], choice); });
    const transfer = buildPaymentTable(record);
    const data = transfer.people[0];
    expect(JSON.stringify(data)).not.toMatch(/private-test-value|Попереднє ім’я|hidden|sourceKey|paymentAliases|taxId/u);
    expect(data.days[month + "-15"]).toBe("ПТЗ");
    expect(data.days[month + "-16"]).toBeUndefined();
    dates.forEach((date, i) => expect(data.days[date]).toBe(choices[i]));
    const result = preview(local(), transfer).apply();
    expect(buildPaymentTable(result)).toEqual(transfer);
    expect(preview(result, transfer).apply()).toBe(result);
    expect(buildPaymentReport(result, "duty").people[0].days[d5]).toBe("ПУСТО");
  });

  it("fills empty dates, requires explicit replacement, preserves decisions, automatic sources and the local card", () => {
    const a = person("КУШНІР Мар’яна");
    a.days = { [d1]: "БР", [d4]: "ПУСТО" };
    a.dayMarkers = { [d2]: "ЛІК" };
    a.automaticDays = { [d3]: { status: "30", details: "Авто", source: "bcs", sourceIds: ["A"] } };
    const other = person("  кушнір  Мар'яна ", "incoming");
    other.days = { [d1]: "30", [d2]: "БР30", [d3]: "БР", [d5]: "30Б" };
    other.rank = "Інше";
    const target = local(a);
    const transfer = table(other);
    const before = structuredClone({ target, transfer });
    const { plan, selection, apply } = preview(target, transfer);
    expect(plan.rows[0].differences.map((d) => d.manual)).toEqual([true, true, false]);
    expect(importCounts(plan, selection)).toEqual({ people: 1, added: 0, days: 1, overwritten: 0 });
    const merged = apply();
    expect(merged.people).toHaveLength(1);
    expect(merged.people[0]).toMatchObject({ ...a, days: { ...a.days, [d5]: "30Б" } });
    expect(merged.people[0].days[d3]).toBeUndefined();
    selection.replace.add(dayKey(other.id, d2));
    selection.replace.add(dayKey(other.id, d3));
    const changed = apply().people[0];
    expect(changed.dayMarkers?.[d2]).toBeUndefined();
    expect(changed.days).toEqual({ [d1]: "БР", [d2]: "БР30", [d3]: "БР", [d4]: "ПУСТО", [d5]: "30Б" });
    expect(changed.automaticDays).toEqual(a.automaticDays);
    expect(effectivePaymentStatus(setPaymentDays(local(changed), changed.id, [d3], "").people[0], d3)).toBe("30");
    expect({ target, transfer }).toEqual(before);
  });

  it("can turn a rate into a marker, skips unchecked rows and prevents ambiguous name matches", () => {
    const existing = { ...person(), days: { [d2]: "БР" as const } };
    const p = person("МАКЕТ Олена", "incoming");
    p.dayMarkers = { [d2]: "ВІДП" };
    const other = person("МАКЕТ Ліна", "second");
    const { apply, selection } = preview(local(existing), table(p, other));
    selection.rows.delete(other.id);
    selection.replace.add(dayKey(p.id, d2));
    const result = apply();
    expect(result.people).toHaveLength(1);
    expect(result.people[0].days[d2]).toBeUndefined();
    expect(result.people[0].dayMarkers?.[d2]).toBe("ВІДП");
    const duplicate = { ...p, id: "duplicate" };
    const target = local(p, duplicate);
    expect(preview(target, table(existing)).apply()).toBe(target);
    expect(preview(local(), table(p, duplicate)).apply().people).toHaveLength(0);
    const old = { ...existing, paymentAliases: [{ fullName: other.fullName, sourceKey: "old" }] };
    expect(preview(local(old), table(p, other)).plan.rows.every((row) => !!row.blocked)).toBe(true);
  });

  it("reconciles changes of name and repeated imports without overwriting the local roster", () => {
    const p = person("СТАРА Олена", "remote");
    p.days = { [d1]: "БР" };
    const result = preview(local(), table(p)).apply();
    const renamed = { ...p, fullName: "НОВА Олена", days: { [d2]: "БР30" as const } };
    const changes = preview(result, table(renamed));
    expect(changes.plan.rows[0].confirmName).toBe(true);
    expect(changes.apply()).toBe(result);
    changes.selection.rows.add(p.id);
    const confirmed = changes.apply();
    expect(confirmed.people).toHaveLength(1);
    expect(confirmed.people[0]).toMatchObject({ fullName: renamed.fullName, days: { [d1]: "БР", [d2]: "БР30" } });
    expect(preview(confirmed, table(p)).apply()).toBe(confirmed);
    const roster = local({ ...person(renamed.fullName), paymentAliases: [{ sourceKey: "live", fullName: p.fullName }] });
    const corrected = preview(roster, table(p)).apply();
    expect(corrected.people).toHaveLength(1);
    expect(corrected.people[0].fullName).toBe(renamed.fullName);
    expect(corrected.people[0].paymentTableIds).toEqual([p.id]);
    expect(preview(corrected, table(renamed)).apply().people).toHaveLength(1);
  });

  it("reuses an imported card when the same person with a typographic apostrophe is added to Data", () => {
    const input = person("МАКЕТ Мар’яна", "remote");
    input.days[d2] = "БР";
    const block = createBlock("companyManagement");
    const data = normalizeEditorData([block], { [personKey(block.id, 0)]: { ...emptyPerson(block.id), fullName: input.fullName } });
    const synced = syncPaymentPeople(preview(local(), table(input)).apply(), data);
    expect(synced.people).toHaveLength(1);
    expect(synced.people[0]).toMatchObject({ id: input.id, days: input.days, fullName: input.fullName });
  });

  it("keeps imported data after reload and a refresh from the local roster without touching another month", () => {
    const block = createBlock("companyManagement");
    const data = normalizeEditorData([block], { [personKey(block.id, 0)]: { ...emptyPerson(block.id), fullName: "МАКЕТ Олена" } });
    const original = createPaymentsWorkspace("2028-01", "Тест", data);
    const next = openPaymentsMonth(original, month, "Тест", data);
    const p = person("МАКЕТ Олена", "remote");
    p.days[d1] = "БР30";
    const entry = preview(next.months[month], table(p)).apply();
    const saved = updatePaymentMonth(next, () => entry);
    const restored = restorePaymentsWorkspace(JSON.parse(serializePaymentsWorkspace(saved)));
    expect(restored.months["2028-01"]).toEqual(original.months["2028-01"]);
    const updated = syncPaymentPeople(restored.months[month], data);
    expect(updated.people[0].paymentTableIds).toEqual(["remote"]);
    expect(preview(updated, table(p)).apply()).toBe(updated);
    expect(updated.people[0].days[d1]).toBe("БР30");
    expect(() => planPaymentImport(original.months["2028-01"], table(p))).toThrow(/Місяць/u);
  });

  it("never creates a payable entry from an excluded or sanctioned person or changes a monthly decision", () => {
    const a = person();
    a.days[d1] = "БР";
    a.discipline = "СЗЧ";
    const b = person("Тест Б", "b"); b.includedInReport = false;
    const transfer = table(a, b);
    expect(transfer.people[0].days[d1]).toBe("БР");
    expect(preview(local(), transfer).apply().people).toHaveLength(0);
    const target = local(a);
    expect(preview(target, table({ ...a, discipline: "" })).apply()).toBe(target);
  });

  it("rejects malformed or out-of-month data before merging and uses dedicated native commands", async () => {
    const a = person();
    const valid = table(a);
    for (const invalid of [null, {}, { ...valid, month: "2028-02-01" }, table(a, a),
      { ...valid, people: [{ ...a, days: { [month + "-30"]: "БР" } }] },
      { ...valid, people: [{ ...a, days: { [d1]: "??" } }] }]) expect(() => validatePaymentTable(invalid)).toThrow();
    await expect(readPaymentTable("/~$file.xlsx")).rejects.toThrow();
    await expect(readPaymentTable("file.csv")).rejects.toThrow();
    vi.mocked(invoke).mockResolvedValueOnce(valid).mockResolvedValueOnce("tests.xlsx");
    expect(await readPaymentTable("input.xlsx")).toEqual(valid);
    expect(invoke).toHaveBeenCalledWith("payments_import_table", { path: "input.xlsx" });
    expect(await exportPaymentTable(valid, "tests")).toBe("tests.xlsx");
    expect(invoke).toHaveBeenCalledWith("payments_export_table", { table: valid, outputPath: "tests.xlsx" });
  });
});
