import { validCrewDate } from "./crewRegister";
import { pbdPeriodBounds, type PbdCrew, type PbdDuty, type PbdMember, type PbdTypedEvent } from "./pbdStructured";
import { isSharedCaption } from "./pbdSummarySections";
import { cleanPbdPayLine, pbdParticipationFacts, scanPbdParticipation } from "./summaryPayPbd";
import type { PayPbdFact } from "./summaryPayTypes";

export type OverviewBasis = PayPbdFact;

/** Zero-based index of the name in the original section 3.3, including blank lines. */
export function readPbdOverviewBasis(text: string, date: string): Map<number, OverviewBasis[]> {
  const result = new Map<number, OverviewBasis[]>();
  if (!validCrewDate(date)) return result;
  const source: number[] = [];
  const lines: string[] = [];
  text.split(/\r\n?|\n/u).forEach((raw, index) => {
    const line = cleanPbdPayLine(raw);
    if (line) { source.push(index); lines.push(line); }
  });
  scanPbdParticipation(date, lines, (index, fact) => {
    const row = source[index];
    const entries = result.get(row);
    if (entries) entries.push(fact);
    else result.set(row, [fact]);
  }, { isSummaryCaption: isSharedCaption });
  return result;
}

const taskLabels = {
  kspGuard: "Охорона КСП", kspCommand: "Управління боєм",
  recon: "Рекогностування", arrangement: "Облаштування",
};

/** Read the card directly. Its explicit BRO flag and individual intervals may
 * not be printed, particularly for command post assignments. */
export function structuredPbdBasis(
  date: string, item: PbdCrew | PbdDuty | PbdTypedEvent, member?: PbdMember,
): OverviewBasis[] {
  if (!validCrewDate(date)) return [];
  const bounds = pbdPeriodBounds(date);
  const from = bounds.startDate + "T" + bounds.startTime;
  const through = bounds.endDate + "T" + bounds.endTime;
  const stamp = (day: string, time: string) => {
    const at = day + "T" + time;
    return validCrewDate(day) && /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time) && at >= from && at <= through ? at : "";
  };
  const entry = "person" in item ? item : member;
  const fullName = entry?.person?.fullName.trim();
  if (!entry || !fullName || "included" in entry && entry.included === false) return [];
  let earliest = from;
  let latest = through;
  let duty: string | null;
  let flights: string[] = [];
  if ("flightState" in item) {
    duty = item.dutyTask === "propertyGuard" ? "Охорона майна" : null;
    if (item.flightState === "recorded") flights = item.flights.map((f) => stamp(f.date, f.time)).filter(Boolean);
  } else if ("person" in item) {
    duty = item.kind === "guard" ? taskLabels.kspGuard : taskLabels.kspCommand;
  } else {
    // Arrival/departure and manually replaced text are not evidence from a card.
    if (!item.included || item.overrideText !== null || item.kind === "arrival" || item.kind === "departure") return [];
    const at = stamp(item.date, item.time);
    if (!at) return [];
    if (item.phase === "start") earliest = at;
    else if (item.phase === "finish") latest = at;
    else if (item.phase !== "continue") return [];
    duty = taskLabels[item.kind];
    if (member?.role === "guard" && (item.kind === "recon" || item.kind === "arrangement")) {
      duty += ", охорона залучених до завдання";
    }
  }
  return entry.periods.flatMap((period) => {
    const start = stamp(period.startDate, period.startTime);
    const end = stamp(period.endDate, period.endTime);
    if (!start || !end || start > end || start < earliest || end > latest) return [];
    return pbdParticipationFacts(fullName, { start, end }, duty, item.inBro, flights);
  });
}
