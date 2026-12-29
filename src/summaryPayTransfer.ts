import { invoke } from "@tauri-apps/api/core";
import { paymentDays, paymentMonthLabel, validPaymentMonth, type PaymentDayChoice } from "./paymentsModel";
import { sanctionCovers } from "./summaryPayPeriods";
import { payPersonId, validPayChoice } from "./summaryPayStorage";
import type { PaySourceIndex } from "./summaryPayModel";
import type { PayRow, SummaryPayState } from "./summaryPayTypes";

const format = "summary-bcs-payments";
const maxBytes = 20 * 1024 * 1024;
type SharedPerson = {
  fullName: string; rank: string; position: string; unitName: string; editorId?: string;
  attached: boolean; calendar: (string | null)[]; days: Record<string, PaymentDayChoice>;
};
export interface SharedPayTable {
  format: typeof format;
  version: 1;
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

export function validateSharedTable(raw: unknown): asserts raw is SharedPayTable {
  if (!fields(raw, ["format", "version", "month", "people"]) || raw.format !== format || raw.version !== 1
    || typeof raw.month !== "string" || !validPaymentMonth(raw.month) || !Array.isArray(raw.people)
    || !raw.people.length || raw.people.length > 20000) invalid("Оберіть файл JSON із «Зведення БЧС → Виплати → Експорт таблиці».");
  const dates = paymentDays(raw.month);
  const ids = new Set<string>();
  for (const [i, person] of raw.people.entries()) {
    if (!fields(person, ["fullName", "rank", "position", "unitName", "editorId", "attached", "calendar", "days"])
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
  }
}

// Project the entire month, independent of search, unit, page and display mode.
// Only effective choices travel. Never send tax IDs, order text or source documents.
export function buildSharedTable(state: SummaryPayState, rows: PayRow[], index: PaySourceIndex): SharedPayTable {
  const { month } = state;
  const dates = paymentDays(month);
  if (!rows.length || rows.length !== index.people.size || index.month !== month) throw new Error("Відкрийте повну таблицю за потрібний місяць.");
  const people = rows.map((row): SharedPerson => {
    const history = index.people.get(row.id)!;
    const editor = history.ambiguousName ? undefined : history.editor;
    const last = history.dates.filter((date) => date <= dates[dates.length - 1]).at(-1);
    const days: SharedPerson["days"] = {};
    const calendar = row.cells.map((cell, i) => {
      if (cell.date !== dates[i]) throw new Error("Перевірте місяць обліку.");
      if (!cell.active) return null;
      if (sanctionCovers(row.sanction, cell.date)) days[cell.date] = "ПУСТО";
      else if (cell.choice) days[cell.date] = cell.choice;
      return cell.unit;
    });
    return {
      fullName: row.fullName, rank: row.rank, position: (last && history.bcs.get(last)?.position) || editor?.position || "",
      unitName: row.unit, ...(editor?.editorId && { editorId: editor.editorId }),
      attached: !!state.reportPeople?.[row.id]?.attachedMonths?.includes(month), calendar, days,
    };
  });
  const result: SharedPayTable = { format, version: 1, month, people };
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
