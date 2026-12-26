import { safeFilePart } from "./bcsFileName";
import { displayCrewDate, validCrewDate } from "./crewRegister";
import type { CrewWorkbook } from "./crewBcsSummary";
import { mergeSummaryFilePaths } from "./summaryFiles";

export interface CrewBcsFile { path: string; fileName: string; date: string; workbook: CrewWorkbook }

function fileName(path: string) { return path.replaceAll("\\", "/").split("/").at(-1) ?? path; }

// The editor's current workbook has no report date in the cells. Do not
// substitute the download date or today's date when a file was renamed.
export function crewBcsFileDate(path: string) {
  const name = fileName(path);
  const match = /(?:^|\D)(?:(\d{2})\.(\d{2})\.(\d{4})|(\d{4}-\d{2}-\d{2}))(?:\s*\(\d+\))?\.xlsx$/iu.exec(name);
  if (!match) return "";
  const date = match[4] || [match[3], match[2], match[1]].join("-");
  if (!validCrewDate(date)) throw new Error("Некоректна дата у назві файла «" + name + "».");
  return date;
}

export async function addCrewFiles(current: CrewBcsFile[], paths: string[], load: (path: string) => Promise<CrewWorkbook>) {
  const all = mergeSummaryFilePaths(current.map((file) => file.path), paths);
  if (all.length === current.length) return current;
  let date = current.find((file) => file.date)?.date;
  const batch = all.slice(current.length).map((path) => {
    const name = fileName(path);
    if (!/\.xlsx$/iu.test(name) || name.startsWith("~$")) throw new Error("Оберіть файли БЧС екіпажів у форматі XLSX.");
    const parsed = crewBcsFileDate(path);
    if (parsed && date && parsed !== date) {
      throw new Error("У «" + name + "» дата " + displayCrewDate(parsed) + ". Додайте файли за " + displayCrewDate(date) + ".");
    }
    if (parsed) date = parsed;
    return { path, fileName: name, date: parsed };
  });
  const next = [...current];
  for (const file of batch) {
    try {
      next.push({ ...file, workbook: await load(file.path) });
    } catch (error) {
      throw new Error("«" + file.fileName + "» — " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return next;
}

export function crewSummaryName(unit: string, date: string) {
  const part = safeFilePart(unit, "");
  // Leave room for the longer Ukrainian prefix within the 255-byte filename limit.
  const prefix = "Зведений БЧС Екіпажі ";
  const suffix = displayCrewDate(date) + ".xlsx";
  const encoder = new TextEncoder();
  const room = 255 - encoder.encode(prefix + " " + suffix).length;
  const { read } = encoder.encodeInto(part, new Uint8Array(room));
  const label = part.slice(0, read).trimEnd();
  return prefix + (label ? label + " " : "") + suffix;
}

export function crewSummaryOutput(path: string, files: CrewBcsFile[]) {
  const output = /\.xlsx$/iu.test(path) ? path : path + ".xlsx";
  const key = (value: string) => value.replaceAll("\\", "/").normalize().toLowerCase();
  if (files.some((file) => key(file.path) === key(output))) {
    throw new Error("Збережіть зведення під іншим ім’ям, щоб зберегти вихідні файли.");
  }
  return output;
}
