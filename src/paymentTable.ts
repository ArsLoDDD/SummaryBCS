import { invoke } from "@tauri-apps/api/core";
import {
  effectivePaymentStatus, hasManualPaymentDay, isPaymentDayMarker, paymentBcsStatusLabel, paymentDays, paymentMonthLabel,
  PAYMENT_OPTIONS, validPaymentMonth, type PaymentCategory, type PaymentDayChoice, type PaymentMonth, type PaymentPerson,
} from "./paymentsModel";

// This is a monthly snapshot of the grid, never a full Editor backup. In
// particular, no service history, tax IDs, source keys or PBD text cross over.
export interface PaymentTablePerson {
  id: string;
  fullName: string;
  rank: string;
  position: string;
  unitName: string;
  category: PaymentCategory;
  includedInReport: boolean;
  discipline: PaymentPerson["discipline"];
  days: Record<string, PaymentDayChoice>;
}
export interface PaymentTable { month: string; unitName: string; people: PaymentTablePerson[] }

export function paymentCellChoice(person: PaymentPerson, date: string): PaymentDayChoice | undefined {
  if (person.discipline) return "ПУСТО";
  if (person.dayMarkers?.[date]) return person.dayMarkers[date];
  const automatic = person.automaticDays?.[date];
  const marker = !hasManualPaymentDay(person, date) && automatic?.source === "bcs" ? paymentBcsStatusLabel(automatic.bcsLocation) : "";
  return isPaymentDayMarker(marker) ? marker : effectivePaymentStatus(person, date);
}

// A person's unitName is the name of a roster block (often a crew).
// The workbook heading is the reporting company for the entire sheet.
function reportingUnit(month: PaymentMonth, rosterUnit: string) {
  return month.parameters.unitShortName.trim() || rosterUnit.trim();
}

export function paymentTableFileName(month: PaymentMonth, rosterUnit = "") {
  const unit = reportingUnit(month, rosterUnit).replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").slice(0, 100).trim();
  return ["Виплати", unit, paymentMonthLabel(month.month)].filter(Boolean).join(" ") + ".xlsx";
}

export function buildPaymentTable(month: PaymentMonth, rosterUnit = ""): PaymentTable {
  const dates = paymentDays(month.month);
  const people = month.people.map((person): PaymentTablePerson => {
    const { id, fullName, rank, position, unitName, category, includedInReport, discipline } = person;
    const days: PaymentTablePerson["days"] = {};
    // The separate monthly decision masks, but never erases, individual days.
    const row: PaymentPerson = discipline ? { ...person, discipline: "" } : person;
    for (const date of dates) {
      const choice = paymentCellChoice(row, date);
      if (choice) days[date] = choice;
    }
    return { id, fullName, rank, position, unitName, category, includedInReport, discipline, days };
  });
  return { month: month.month, unitName: reportingUnit(month, rosterUnit), people };
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && !!v && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.length <= 32767 && !/[\p{Cs}\uFFFE\uFFFF\p{Cc}]/u.test(v.replace(/[\r\n\t]/gu, ""));
export function validatePaymentTable(value: unknown): asserts value is PaymentTable {
  if (!record(value) || typeof value.month !== "string" || !validPaymentMonth(value.month) || !text(value.unitName)
    || !Array.isArray(value.people) || !value.people.length || value.people.length > 5000) {
    throw new Error("Потрібна місячна таблиця XLSX з розділу «Виплати» Редактора.");
  }
  const seen = new Set<string>();
  const dates = new Set(paymentDays(value.month));
  for (const row of value.people) {
    if (!record(row) || !text(row.id) || !row.id.trim() || row.id.length > 200 || seen.has(row.id)
      || !text(row.fullName) || !row.fullName.trim() || !text(row.rank) || !text(row.position) || !text(row.unitName)
      || typeof row.category !== "string" || !["regular", "temporary", "operational", "attached"].includes(row.category)
      || typeof row.includedInReport !== "boolean" || typeof row.discipline !== "string" || !["", "АЛКО", "СЗЧ"].includes(row.discipline)
      || !record(row.days)) {
      throw new Error("Перевірте реквізити та повтори ідентифікаторів у таблиці виплат. Дані залишено без змін.");
    }
    seen.add(row.id);
    for (const [day, choice] of Object.entries(row.days)) {
      if (!dates.has(day) || (!isPaymentDayMarker(choice) && !PAYMENT_OPTIONS.some(({ value }) => choice === value))) {
        throw new Error("У таблиці виплат є неправильна дата або невідома позначка. Дані залишено без змін.");
      }
    }
  }
}

export async function readPaymentTable(path: string): Promise<PaymentTable> {
  if (!/\.xlsx$/iu.test(path) || path.split(/[\\/]/u).at(-1)?.startsWith("~$")) {
    throw new Error("Оберіть таблицю виплат Excel у форматі XLSX.");
  }
  const table = await invoke<unknown>("payments_import_table", { path });
  validatePaymentTable(table);
  return table;
}

export function exportPaymentTable(table: PaymentTable, path: string) {
  validatePaymentTable(table);
  const outputPath = /\.xlsx$/iu.test(path) ? path : path + ".xlsx";
  return invoke<string>("payments_export_table", { table, outputPath });
}
