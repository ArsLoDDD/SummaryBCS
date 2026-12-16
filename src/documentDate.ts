import { validCrewDate } from "./crewRegister";

const kyivCalendar = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" });

export function journalDate(now = new Date()): string {
  return kyivCalendar.format(now);
}

export function shiftReportDate(date: string, direction: -1 | 1): string {
  if (!validCrewDate(date)) throw new Error("Вкажіть коректну дату від 2000 до 2200 року.");
  const shifted = new Date(`${date}T12:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + direction);
  const next = shifted.toISOString().slice(0, 10);
  if (!validCrewDate(next)) throw new Error("Оберіть дату від 2000 до 2200 року.");
  return next;
}
