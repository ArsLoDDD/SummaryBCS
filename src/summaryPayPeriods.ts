import { displayCrewDate, validCrewDate } from "./crewRegister";
import { isPaymentDayMarker, PAYMENT_OPTIONS, type PaymentDayChoice } from "./paymentsModel";
import type { PayPeriod, PayProfile, PayUnitPeriod } from "./summaryPayTypes";

function checkFields(value: unknown, allowed: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new Error("Некоректні дані періодів обліку.");
  }
}

function unitName(value: string, required: boolean) {
  if (typeof value !== "string" || /[\p{Cc}\p{Cs}\u2028\u2029\ufffe\uffff]/u.test(value)) {
    throw new Error("Перевірте назву підрозділу.");
  }
  const name = value.trim().replace(/\s+/gu, " ");
  if (required && !name) throw new Error("Вкажіть підрозділ для кожного періоду.");
  return name;
}

function period(value: PayPeriod, unit: boolean): PayPeriod {
  checkFields(value, unit ? ["from", "through", "unit"] : ["from", "through"]);
  const { from, through } = value;
  if (typeof from !== "string" || !validCrewDate(from)) throw new Error("Вкажіть правильну дату початку періоду.");
  if (through === undefined || through === "") return { from };
  if (typeof through !== "string" || !validCrewDate(through) || through < from) {
    throw new Error("Вкажіть дату завершення, що збігається з початком періоду або пізніша за нього.");
  }
  return { from, through };
}

function ordered<T extends PayPeriod>(rows: T[], label: string): T[] {
  rows.sort((a, b) => a.from.localeCompare(b.from));
  for (let index = 1; index < rows.length; index++) {
    const end = rows[index - 1].through;
    if (!end || end >= rows[index].from) {
      throw new Error(`Періоди ${label} перетинаються ${displayCrewDate(rows[index].from)}. Кінцева дата входить у період.`);
    }
  }
  return rows;
}

// Staffing controls whether the day is editable. Reporting responsibility is
// independent and may change several times during one staffing period.
export function validatePayProfile(profile: PayProfile): PayProfile {
  checkFields(profile, ["periods", "units"]);
  const result: PayProfile = {};
  if (profile.periods !== undefined) {
    if (!Array.isArray(profile.periods)) throw new Error("Перевірте періоди перебування у штаті.");
    result.periods = ordered(Array.from(profile.periods, (entry) => period(entry, false)), "перебування у штаті");
  }
  if (profile.units !== undefined) {
    if (!Array.isArray(profile.units)) throw new Error("Перевірте періоди обліку в підрозділах.");
    result.units = ordered(Array.from(profile.units, (entry): PayUnitPeriod =>
      ({ ...period(entry, true), unit: unitName(entry.unit, true) })), "обліку в підрозділах");
  }
  return result;
}

function covers(range: PayPeriod, date: string) {
  return range.from <= date && (!range.through || date <= range.through);
}

export function sanctionCovers(sanction: { from?: string; through?: string } | undefined, date: string) {
  return !!sanction && (!sanction.from || date >= sanction.from) && (!sanction.through || date <= sanction.through);
}

export function payInService(profile: PayProfile | undefined, defaultStart: string, date: string): boolean {
  if (!validCrewDate(date)) return false;
  if (profile?.periods?.length) return profile.periods.some((entry) => covers(entry, date));
  return defaultStart === "" || (validCrewDate(defaultStart) && date >= defaultStart);
}

export function payUnitOnDate(profile: PayProfile | undefined, date: string): string | undefined {
  if (!profile?.units?.length || !validCrewDate(date)) return undefined;
  return profile.units.find((entry) => covers(entry, date))?.unit;
}

interface PayDay { date: string; unit: string; choice: PaymentDayChoice }
interface PaySpan { from: string; through: string; unit: string; choice: PaymentDayChoice }

/** RaportGen's inclusive calendar runs, split also on a new unit or day code.
 * The caller supplies resolved days for one person. Never bridge missing days. */
export function buildPayPeriods(days: readonly PayDay[]): PaySpan[] {
  const spans: PaySpan[] = [];
  for (const { date, unit, choice } of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    if (!validCrewDate(date)) throw new Error("Некоректна дата в обліку виплат.");
    if (!isPaymentDayMarker(choice) && !PAYMENT_OPTIONS.some(({ value }) => choice === value)) {
      throw new Error("Невідома позначка дня в обліку виплат.");
    }
    const name = unitName(unit, false);
    const previous = spans.at(-1);
    if (previous) {
      const same = previous.unit === name && previous.choice === choice;
      if (date === previous.through) {
        if (same) continue;
        throw new Error(`На ${displayCrewDate(date)} вказано різні підрозділи або позначки. Уточніть цей день.`);
      }
      // ISO date-only strings are UTC midnights, even across daylight saving transitions.
      if (same && Date.parse(date) - Date.parse(previous.through) === 86_400_000) {
        previous.through = date;
        continue;
      }
    }
    spans.push({ from: date, through: date, unit: name, choice });
  }
  return spans;
}
