import { displayCrewDate, validCrewDate } from "./crewRegister";
import { shiftReportDate } from "./documentDate";

// Only the dates in a recognized form caption are eligible for correction.
// The original report and dates in free text always remain untouched.
const day = String.raw`(\d{2}\.\s*\d{2}\.\s*\d{4})`;
const period = new RegExp(String.raw`(18:01\s+(?:год\.?\s+)?)` + day +
  String.raw`(\s+по\s+18:00\s+(?:год\.?\s+)?)` + day, "iu");

export function periodReview(id: string, input: string, date: string) {
  if ((id !== "6.1" && id !== "6.2") || !validCrewDate(date) || date === "2000-01-01") return;
  const caption = id === "6.1" ? /^\s*Загальні втрати особового складу за /iu : /^\s*Втрати ОВТ .+? за період /iu;
  const start = displayCrewDate(shiftReportDate(date, -1));
  const end = displayCrewDate(date);
  const periods = new Set<string>();
  const corrected = input.split("\n").map((line) => !caption.test(line) ? line :
    line.replace(period, (whole, first, from: string, second, to: string) => {
      const left = from.replace(/\s/gu, "");
      const right = to.replace(/\s/gu, "");
      if (left === start && right === end) return whole;
      periods.add(left + "–" + right);
      return first + start + second + end;
    })).join("\n");
  if (periods.size) return { original: [...periods].join(", "), expected: start + "–" + end, corrected };
}
