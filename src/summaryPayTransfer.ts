import { invoke } from "@tauri-apps/api/core";
import { paymentDays, paymentMonthLabel, validPaymentMonth, type PaymentDayChoice } from "./paymentsModel";
import { payInService, payUnitOnDate, sanctionCovers, validatePayProfile } from "./summaryPayPeriods";
import { validateReportPerson } from "./summaryPayPerson";
import { payPersonId, validPayChoice } from "./summaryPayStorage";
import { payMonthRows, type PaySourceIndex } from "./summaryPayModel";
import type { PayPeriod, PayProfile, PayRow, SummaryPayState } from "./summaryPayTypes";

const format = "summary-bcs-payments";
const maxBytes = 20 * 1024 * 1024;
export type SharedPerson = {
  fullName: string; rank: string; position: string; unitName: string; editorId?: string;
  attached: boolean; calendar: (string | null)[]; days: Record<string, PaymentDayChoice>;
  card?: {
    profile: PayProfile;
    taxId?: string;
    sanction?: NonNullable<PayRow["sanction"]>;
    /** Only manually changed dates. A null fallback restores a blank cell. */
    manual?: Record<string, PaymentDayChoice | null>;
  };
};
export interface SharedPayTable {
  format: typeof format;
  version: 1 | 2;
  month: string;
  people: SharedPerson[];
}

function invalid(detail: string): never {
  throw new Error("Не вдалося прочитати зведену таблицю виплат. " + detail);
}
function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every((k) => keys.includes(k));
}
const text = (v: unknown): v is string => typeof v === "string" && v.length <= 32767 &&
  !/[\uFFFE\uFFFF\p{Cs}\p{Cc}]/u.test(v.replace(/[\r\n\t]/gu, ""));

function intersects(period: PayPeriod, dates: string[]) {
  return period.from <= dates[dates.length - 1] && (!period.through || period.through >= dates[0]);
}

function monthPeriods<T extends PayPeriod>(values: T[] | undefined, dates: string[]) {
  return (values ?? []).filter((p) => intersects(p, dates)).map((p) => ({ ...p }));
}

function validateCard(card: unknown, month: string, dates: string[], calendar: (string | null)[],
  days: Record<string, unknown>, row: number) {
  const message = "Перевірте дані картки в рядку " + row + ".";
  if (!fields(card, ["profile", "taxId", "sanction", "manual"])) invalid(message);
  const profile = validatePayProfile(card.profile as PayProfile);
  const { periods, units } = profile;
  if (!periods || periods.some((p) => !intersects(p, dates))
    || units?.some((p) => !intersects(p, dates) || !text(p.unit))) invalid(message);
  for (const [i, date] of dates.entries()) {
    const active = periods.length > 0 && payInService(profile, "", date);
    const unit = payUnitOnDate(profile, date);
    if (active !== (calendar[i] !== null) || (active && unit && unit !== calendar[i])) {
      invalid("Періоди картки не збігаються з календарем за " + date + " у рядку " + row + ".");
    }
  }
  validateReportPerson({ taxId: card.taxId, sanctions: card.sanction === undefined ? undefined : { [month]: card.sanction } });
  if (card.manual !== undefined && (!fields(card.manual, Object.keys(days))
    || Object.values(card.manual).some((value) => value !== null && !validPayChoice(value)))) invalid(message);
}

export function validateSharedTable(raw: unknown): asserts raw is SharedPayTable {
  if (!fields(raw, ["format", "version", "month", "people"]) || raw.format !== format || (raw.version !== 1 && raw.version !== 2)
    || typeof raw.month !== "string" || !validPaymentMonth(raw.month) || !Array.isArray(raw.people)
    || !raw.people.length || raw.people.length > 20000) invalid("Оберіть файл JSON із «Зведення БЧС → Виплати → Експорт таблиці».");
  const dates = paymentDays(raw.month);
  const ids = new Set<string>();
  const keys = ["fullName", "rank", "position", "unitName", "editorId", "attached", "calendar", "days"];
  if (raw.version === 2) keys.push("card");
  for (const [i, person] of raw.people.entries()) {
    if (!fields(person, keys)
      || !text(person.fullName) || !person.fullName.trim() || payPersonId(person.fullName).length > 32767
      || !text(person.rank) || !text(person.position) || !text(person.unitName)
      || typeof person.attached !== "boolean" || !Array.isArray(person.calendar) || person.calendar.length !== dates.length
      || person.calendar.some((v) => v !== null && !text(v)) || !fields(person.days, dates)) {
      invalid("Перевірте реквізити та дати в рядку " + (i + 1) + ".");
    }
    if (person.editorId !== undefined) {
      if (!text(person.editorId) || !person.editorId.trim() || person.editorId.length > 200 || ids.has(person.editorId)) {
        invalid("Некоректний або повторний ідентифікатор у рядку " + (i + 1) + ".");
      }
      ids.add(person.editorId);
    }
    for (const [day, choice] of Object.entries(person.days)) {
      if (!validPayChoice(choice) || person.calendar[Number(day.slice(-2)) - 1] === null) invalid("Перевірте позначку за " + day + " у рядку " + (i + 1) + ".");
    }
    if (raw.version === 2) validateCard(person.card, raw.month, dates, person.calendar, person.days, i + 1);
  }
}

// Retain the legacy, additive format for transfers of payment marks alone.
export function marksOnlyTable(table: SharedPayTable): SharedPayTable {
  if (table.version === 1) return table;
  const dates = paymentDays(table.month);
  const people = table.people.map(({ card, ...person }) => {
    const days = { ...person.days };
    dates.forEach((date, i) => {
      if (person.calendar[i] !== null && sanctionCovers(card?.sanction, date)) days[date] = "ПУСТО";
    });
    return { ...person, days };
  });
  return { ...table, version: 1, people };
}

// Project the entire month, independent of search, unit, page and display mode.
// Transfer only the card for this month, never source documents or report setup.
export function buildSharedTable(state: SummaryPayState, rows: PayRow[], index: PaySourceIndex, version: 1 | 2 = 2): SharedPayTable {
  const { month } = state;
  const dates = paymentDays(month);
  const removed = state.removedRows?.[month];
  const expected = removed ? new Set(payMonthRows(state, index).map((row) => row.id)) : index.people;
  if (!rows.length || rows.length !== expected.size || index.month !== month || new Set(rows.map((r) => r.id)).size !== rows.length
    || rows.some((r) => !expected.has(r.id) || r.cells.some((cell) => cell.active && removed?.[r.id]?.includes(cell.unit)))) {
    throw new Error("Відкрийте повну таблицю за потрібний місяць.");
  }
  const people = rows.map((row): SharedPerson => {
    const history = index.people.get(row.id)!;
    const editor = history.ambiguousName ? undefined : history.editor;
    const last = history.dates.filter((date) => date <= dates[dates.length - 1]).at(-1);
    const days: SharedPerson["days"] = {};
    const manual: Record<string, PaymentDayChoice | null> = {};
    const calendar = row.cells.map((cell, i) => {
      if (cell.date !== dates[i]) throw new Error("Перевірте місяць обліку.");
      if (!cell.active) return null;
      if (cell.choice) days[cell.date] = cell.choice;
      if (cell.manual) manual[cell.date] = cell.tableBlank ? null : cell.imported ?? cell.automatic ?? null;
      return cell.unit;
    });
    const periods = monthPeriods(row.servicePeriods, dates);
    const units = monthPeriods(row.unitPeriods, dates);
    const report = state.reportPeople?.[row.id];
    const card = {
      profile: { periods, ...(units.length && { units }) },
      ...(report?.taxId && { taxId: report.taxId }),
      ...(row.sanction && { sanction: { ...row.sanction } }),
      ...(Object.keys(manual).length && { manual }),
    };
    return {
      fullName: row.fullName, rank: row.rank,
      position: editor?.profile ? editor.position : (last && history.bcs.get(last)?.position) || editor?.position || "",
      unitName: row.unit, ...(editor?.editorId && { editorId: editor.editorId }),
      attached: !!report?.attachedMonths?.includes(month), calendar, days, card,
    };
  });
  const full: SharedPayTable = { format, version: 2, month, people };
  const result = version === 1 ? marksOnlyTable(full) : full;
  validateSharedTable(result);
  return result;
}

export function parseSharedTable(payload: string): SharedPayTable {
  if (typeof payload !== "string" || new TextEncoder().encode(payload).length > maxBytes) invalid("Перевірте розмір файла.");
  let raw: unknown;
  try { raw = JSON.parse(payload); } catch { invalid("Пошкоджено файл JSON."); }
  validateSharedTable(raw);
  return raw;
}

export const sharedTableName = (month: string) => "Зведені виплати " + paymentMonthLabel(month) + ".json";

export function writeSharedTable(table: SharedPayTable, path: string) {
  const payload = JSON.stringify(table);
  if (new TextEncoder().encode(payload).length > maxBytes) throw new Error("Таблиця виплат перевищує 20 МБ.");
  return invoke<string>("payments_write_summary", { path: /\.json$/iu.test(path) ? path : path + ".json", payload });
}
