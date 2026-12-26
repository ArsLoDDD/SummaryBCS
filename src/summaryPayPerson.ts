import { paymentDays, validPaymentMonth } from "./paymentsModel";

interface Sanction { order: string; unit: string; from?: string; through?: string }
export interface PayReportPerson {
  taxId?: string;
  sanctions?: Record<string, Sanction>;
  attachedMonths?: string[];
}

function record(value: unknown, allowed?: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (allowed && Object.keys(value).some((field) => !allowed.includes(field)))) {
    throw new Error("Перевірте реквізити військовослужбовця для рапорту.");
  }
}

function field(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length > 32767 || /[\p{Cc}\p{Cs}\p{Cf}\u2028\u2029\ufffe\uffff]/u.test(value)) {
    throw new Error(`Перевірте довжину та символи в полі «${label}».`);
  }
  return value.trim();
}

export function validateReportPerson(raw: unknown): PayReportPerson {
  record(raw, ["taxId", "sanctions", "attachedMonths"]);
  const taxId = raw.taxId === undefined ? "" : field(raw.taxId, "ІПН");
  const result: PayReportPerson = taxId ? { taxId } : {};
  if (raw.attachedMonths !== undefined) {
    const months = raw.attachedMonths;
    if (!Array.isArray(months) || new Set(months).size !== months.length
      || Array.from(months).some((month) => typeof month !== "string" || !validPaymentMonth(month))) {
      throw new Error("Перевірте місяці підпорядкування для розділу III.");
    }
    if (months.length) result.attachedMonths = [...months];
  }
  if (raw.sanctions !== undefined) {
    record(raw.sanctions);
    for (const [month, item] of Object.entries(raw.sanctions)) {
      if (!validPaymentMonth(month)) throw new Error("Перевірте місяць стягнення.");
      record(item, ["order", "unit", "from", "through"]);
      const order = field(item.order, "Наказ");
      const unit = field(item.unit, "Підрозділ");
      if (!order || !unit) throw new Error("Вкажіть наказ і підрозділ, який подає стягнення.");
      const { from, through } = item;
      const dates = paymentDays(month);
      if ((from !== undefined && (typeof from !== "string" || !dates.includes(from)))
        || (through !== undefined && (typeof through !== "string" || !dates.includes(through)))
        || (from && through && from > through)) {
        throw new Error("Вкажіть правильний період стягнення в межах місяця.");
      }
      const entry: Sanction = { order, unit };
      if (from !== undefined) entry.from = from;
      if (through !== undefined) entry.through = through;
      (result.sanctions ??= {})[month] = entry;
    }
  }
  return result;
}

// Keep the person's ID across months. Only an explicit monthly choice can
// add or remove a sanction. Neither operation changes the source day entries.
export function reportPersonForMonth(person: PayReportPerson | undefined, month: string, taxId: string,
  sanction?: Sanction, attached?: boolean): PayReportPerson {
  if (!validPaymentMonth(month)) throw new Error("Перевірте місяць рапорту.");
  const sanctions = { ...person?.sanctions };
  if (sanction !== undefined) sanctions[month] = sanction;
  else delete sanctions[month];
  const months = new Set(person?.attachedMonths);
  if (attached === true) months.add(month);
  if (attached === false) months.delete(month);
  return validateReportPerson({ taxId, sanctions, attachedMonths: [...months] });
}
