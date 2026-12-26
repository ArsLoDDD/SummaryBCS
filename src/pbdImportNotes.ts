import type { PbdDay } from "./pbdModel";
import { pbdPeriodBounds } from "./pbdStructured";

const compact = (text = "") => text.replace(/[\u00ad\u200b\ufeff]/gu, "").replace(/\s+/gu, " ").trim();
const key = (text = "") => compact(text).toLocaleLowerCase("uk-UA");
const display = (date: string) => date.split("-").reverse().join(".");

// Word files may append the battalion to the company name in 6.2. Never
// treat a different company's caption or a different day as this day's data.
export function equipmentCaption(line: string, unit: string, date: string) {
  const match = /^втрати овт (.+?) за період (?:з )?18:01 (?:год\.? )?(\d\d\.\d\d\.\d{4}) (?:по|до) 18:00 (?:год\.? )?(\d\d\.\d\d\.\d{4})\s*[:.]?$/u.exec(key(line));
  if (!match || !key(unit) || !(match[1] + " ").startsWith(key(unit) + " ")) return false;
  return match[2] === display(pbdPeriodBounds(date).startDate) && match[3] === display(date);
}

// Older imports appended a copy of the address and the 6.2 heading to
// paragraph 9. Recover only verified duplicates and keep the original excerpt
// with the draft, outside the rendered fields. Never strip arbitrary brackets.
function separateNotes(text: string, unit: string, date: string, recipient = "", details = "") {
  if (!text?.includes("[")) return;
  const lines = text.split(/\r\n?|\n/u);
  const notes: string[] = [];
  const kept: string[] = [];
  let caption = "";
  let recoveredDetail = "";
  function nextLine(i: number) {
    while (i < lines.length && !lines[i].trim()) i++;
    return i;
  }
  for (let i = 0; i < lines.length; i++) {
    const tag = compact(lines[i]);
    if (tag !== "[Заголовок]" && tag !== "[6.2]") {
      kept.push(lines[i]);
      continue;
    }
    const j = nextLine(i + 1);
    const next = lines[j];
    if (tag === "[Заголовок]") {
      const address = /^Командиру (.+) \(через групу (?:бойового управління|планування) штабу\)$/iu.exec(compact(next))?.[1];
      if (address && (!recipient || key(recipient) === key(address))) {
        recipient ||= address;
        notes.push(lines[i], next);
        i = j;
        continue;
      }
    } else if (next && equipmentCaption(next, unit, date)) {
      notes.push(lines[i], next);
      i = j;
      const k = nextLine(j + 1);
      const detail = lines[k];
      if (detail && (/^[-–—]?\s*відсутн[іє][.!;]?$/iu.test(detail.trim()) || key(detail) === key(details))) {
        caption = next;
        recoveredDetail = detail;
        notes.push(detail);
        i = k;
      }
      continue;
    }
    kept.push(lines[i]);
  }
  if (!notes.length) return;
  return { text: kept.join("\n").trimEnd(), notes: notes.join("\n"), recipient, caption, recoveredDetail };
}

export function recoverPbdImportNotes(day: PbdDay) {
  if (!day.importedWord) return;
  const { values } = day;
  const found = separateNotes(values.other_issues, values.unit_short_name, day.date, values.recipient, values.equipment_losses_details);
  if (!found) return;
  day.importNotes = found.notes;
  if (found.recipient) values.recipient ||= found.recipient;
  if (found.recoveredDetail) values.equipment_losses_details ||= found.recoveredDetail;
  if (found.text) values.other_issues = found.text;
  else delete values.other_issues;
}

// Summary imports and saved sources have no recipient field. Never copy the
// original address to the battalion draft or change manual edits to section 9.
export function recoverSummaryImportNotes({ sections, unit, date }: {
  sections: Record<string, string>; unit: string; date: string;
}) {
  if (!sections["9"]?.includes("[")) return;
  const rows = (sections["6.2"] ?? "").split(/\r\n?|\n/u);
  const index = rows.findIndex((line) => equipmentCaption(line, unit, date));
  const details = index < 0 ? "" : rows.slice(index + 1).join("\n").trim();
  const found = separateNotes(sections["9"], unit, date, "", details);
  if (!found) return;
  sections["9"] = found.text;
  if (found.recoveredDetail && (!details || /^не заповнено\.?$/iu.test(details))) {
    const prefix = index < 0 ? [...rows, found.caption] : rows.slice(0, index + 1);
    sections["6.2"] = [...prefix, found.recoveredDetail].join("\n").trim();
  }
}
