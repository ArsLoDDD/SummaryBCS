import { validCrewDate } from "./crewRegister";
import { createPbdEvent, createPbdShelling, pbdDisplayDate, pbdPeriod, PBD_SECTIONS, PBD_TEXT_LIMIT,
  validatePbdDraftPayload, type PbdDay, type PbdIssueTarget } from "./pbdModel";
import { parseCompanyPbd, pbdSignatureRow, type ImportedPbdText } from "./pbdSummaryParse";
import { equipmentCaption, recoverPbdImportNotes } from "./pbdImportNotes";
import { readPbdFormFields } from "./pbdSummaryTotals";
import template from "./pbdTemplate.json";
import { normalizePbdOperations } from "./pbdStripCaptions";

export interface EditorPbdImport { day: PbdDay; fileName: string; warnings: string[]; targets: Map<string, PbdIssueTarget> }
type ImportWarning = (message: string, target: PbdIssueTarget) => void;
type Values = PbdDay["values"];
const compact = (s: string) => s.replace(/[\u00ad\u200b\ufeff]/gu, "").replace(/\s+/gu, " ").trim();
const clean = (s = "") => /^не заповнено\.?$/iu.test(compact(s)) ? "" : s.trim();
const join = (parts: string[]) => parts.filter((s) => s.trim()).join("\n");
const iso = (s: string) => s.split(".").reverse().join("-");
const same = (a: string, b: string) => compact(a).toLocaleLowerCase("uk-UA") === compact(b).toLocaleLowerCase("uk-UA");
const directFields: Record<string, string> = {
  "3.4": "commissions", "3.5": "fortification", "4": "dzvin", "5": "next_tasks",
  "7": "ammunition_expenses", "9": "other_issues",
};

function headerFields(header: string[], values: Values) {
  const extra: string[] = [];
  const line = compact(header.join(" "));
  const start = /ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ /iu.exec(line)!;
  const before = line.slice(0, start.index).replace(/^Для службового користування\s*/iu, "")
    .replace(/^Прим\.\s*№\s*1(?:\s|$)/iu, "").replace(/^Форма\s*№?\s*5\.18(?:\s|$)/iu, "").trim();
  const address = /^Командиру (.+)$/iu.exec(before);
  if (address) {
    const recipient = address[1].replace(/\s*\(через групу (планування|бойового управління) штабу\)$/iu, "");
    values.recipient = clean(recipient);
  } else if (before) extra.push(before);

  const title = line.slice(start.index).replace(/\s*Карта 1:100 000\.?$/iu, "");
  const commander = / командира /iu.exec(title);
  const stamp = /,? 18:00(?: год\.?)? (\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2})(?: р(?:оку)?)?\.?$/iu.exec(title);
  if (!commander || !stamp) return [...extra, title];
  values.report_number = clean(title.slice(start[0].length, commander.index));
  const titleBody = title.slice(commander.index + commander[0].length, stamp.index);
  const ksp = /,? КСП /iu.exec(titleBody);
  const full = titleBody.slice(0, ksp?.index).trim();
  if (same(full.slice(0, values.unit_short_name.length), values.unit_short_name)) {
    values.military_unit_short_name = clean(full.slice(values.unit_short_name.length));
  } else extra.push(title);
  if (ksp) {
    const details = titleBody.slice(ksp.index + ksp[0].length);
    const location = /^(?:[«“"](.+?)[»”"]\s*)?[–—-]\s*(?:н\.\s*п\.\s*)?(.+?)\.?$/iu.exec(details);
    if (location) {
      values.ksp_name = clean(location[1]);
      values.ksp_locality = clean(location[2]);
    } else extra.push("КСП " + details);
  }
  return extra;
}

function footerFields(footer: string[], day: PbdDay) {
  const { values, date } = day;
  const extra: string[] = [];
  const lines = footer.map((line) => line.trim()).filter(Boolean);
  const split = lines.findIndex((line) => /^(Надруковано один примірник|Прим\.|Виконав і надрукував|АРМ №)/iu.test(line));
  const signature = lines.slice(0, split < 0 ? lines.length : split);
  if (signature.at(-1) === "\\") signature.pop();
  const isDate = (text: string) => iso(text.replace(/\s*р(?:оку)?\.?$/iu, "").replace(/\.$/u, "")) === date;
  if (isDate(signature.at(-1) ?? "")) signature.pop();
  const row = signature.pop() ?? "";
  const { rank, name } = pbdSignatureRow(row);
  // A Word signature may contain two given names followed by an uppercase surname.
  const person = /^(\p{Lu}[\p{L}’ʼ'.-]+ \p{Lu}[\p{Ll}’ʼ'.-]+) (\p{Lu}[\p{Lu}’ʼ'.\d-]+)$/u.exec(name)
    ?? /^(не заповнено|\S+) (.+)$/iu.exec(name);
  if (rank && person) {
    values.signer_rank = clean(rank);
    values.signer_given_name = clean(person[1]);
    values.signer_surname = clean(person[2]);
    values.signer_position = clean(signature.join("\n"));
  } else extra.push(...signature, row);

  const signed = (values.signer_given_name || "не заповнено") + " " + (values.signer_surname || "не заповнено");
  for (const line of lines.slice(split < 0 ? lines.length : split)) {
    const normalized = compact(line);
    const arm = /^АРМ\s*№\s*(.+)$/iu.exec(normalized);
    if (arm) values.arm_number = /^_+$/u.test(arm[1]) ? "" : clean(arm[1]);
    else if (!isDate(normalized) && !/^Надруковано один примірник\.?$/iu.test(normalized)
      && !/^Прим\.\s*№\s*_+\s*[–—-]\s*до справи №\s*_+$/iu.test(normalized)
      && !same(normalized.replace(/^Виконав і надрукував:\s*/iu, "Виконав і надрукував "), "Виконав і надрукував " + signed)
      && !template.paragraphs.some((caption) => caption.startsWith("Пункт 1.1 ") && same(caption, normalized))) extra.push(line);
  }
  return extra;
}

function situation(text: string, values: Values) {
  const groups: Record<string, string[]> = { force_composition: [], completeness: [], management: [], positions: [] };
  let current = "force_composition";
  for (const line of text.split("\n")) {
    const title = compact(line).replace(/[.:]$/u, "");
    if (same(title, "Склад та бойовий порядок")) current = "force_composition";
    else if (same(title, "Укомплектованість")) current = "completeness";
    else if (same(title, "Управління підрозділами здійснюється")) current = "management";
    else if (same(title, "Положення підрозділів")) current = "positions";
    else groups[current].push(line);
  }
  for (const key of ["force_composition", "completeness", "positions"]) values[key] = clean(groups[key].join("\n"));
  const management = groups.management.join("\n").trim();
  const match = /^КСП (.+?) [–—-] (.+?) населеного пункту (.+?)\.$/iu.exec(compact(management));
  if (match && same(match[1], values.unit_short_name) && (!values.ksp_locality || same(match[3], values.ksp_locality))) {
    values.ksp_outskirts = clean(match[2]);
    values.ksp_locality = clean(match[3]);
  } else if (management) {
    values.positions = join(["Управління підрозділами здійснюється:", management, values.positions]);
    return false;
  }
  return true;
}

function shellings(text: string, day: PbdDay) {
  const note: string[] = [];
  const header = template.paragraphs.slice(template.paragraphs.indexOf("п/п"), template.paragraphs.indexOf("{{shelling_rows}}")).join("\n");
  // Native paragraphs contain one tab-delimited line per table row. A plain
  // text copy of the same form lists the column headings on separate lines.
  const rows = text.includes(header) ? text.replace(header, "").replace(/(?:\n-){5}\s*$/u, "") : text;
  let review = false;
  let table = false;
  for (const line of rows.split("\n")) {
    if (/^Противником нанесено:?\s*$/iu.test(line.trim())) continue;
    if (/^Противник здійснив обстріли:?\s*$/iu.test(line.trim())) { table = true; continue; }
    const cells = line.split("\t");
    if (cells.length === 6 && /^(?:№|#|№?[пз]\/п)$/iu.test(compact(cells[0]).replace(/ /gu, ""))) { table = true; continue; }
    if (table && cells.length === 6) {
      if (cells.every((cell) => /^[-–—]?$/u.test(cell.trim()))) continue;
      if (/^\d+\.?$/u.test(cells[0].trim())) {
        if (Number(cells[0]) !== day.shellings.length + 1) review = true;
        const [, time, shellingType, target, direction, response] = cells.map((cell) => cell.trim() === "-" ? "" : cell.trim());
        day.shellings.push({ ...createPbdShelling(), time, shellingType, target, direction, response });
        continue;
      }
    }
    if (table && line.trim()) review = true;
    note.push(line);
  }
  day.values.enemy_actions = clean(note.join("\n"));
  return review;
}

function events(text: string, day: PbdDay) {
  if (!text || text === "Події ще не внесено.") return "";
  const leftovers: string[] = [];
  const stamp = /^-?(?:(\d\d:\d\d) год )?(\d\d\.\d\d\.\d{4}) року(?:\s+|$)/u;
  for (const block of text.split(/\n(?=-?(?:\d\d:\d\d год )?\d\d\.\d\d\.\d{4} року(?:\s|$))/u)) {
    const match = stamp.exec(block);
    const body = block.slice(match?.[0].length ?? 0).trim();
    if (match && body && validCrewDate(iso(match[2]))) {
      day.events.push({ ...createPbdEvent(iso(match[2])), time: match[1] ?? "", text: body });
    } else leftovers.push(block);
  }
  return join(leftovers);
}

function operations(text: string, day: PbdDay, warn: ImportWarning) {
  const { values } = day;
  const { startDate } = pbdPeriod(day.date);
  const period = "18:01 год " + pbdDisplayDate(startDate) + " по 18:00 год " + pbdDisplayDate(day.date);
  const records = text.split("\n");
  const heading = "Розвідка противника та виконання спланованих завдань ";
  const count = records.findIndex((line) => compact(line).startsWith(heading));
  const groups: Record<string, string[]> = { assault_actions: [], flight_operations: [], command_duties: [], guard_duties: [], events: [] };
  let current = count < 0 ? "flight_operations" : "assault_actions";
  let review = false;
  for (const [i, line] of records.entries()) {
    const title = compact(line);
    if (i === count) {
      current = "flight_operations";
      const start = heading + values.unit_short_name;
      const marker = " за період з " + period + " ";
      const end = title.indexOf(marker, start.length);
      if (title.startsWith(start) && end >= start.length) {
        values.battalion_short_name = clean(title.slice(start.length, end));
        values.flight_count = clean(title.slice(end + marker.length));
        continue;
      }
      review = true;
    }
    const place = /^На КСП (.+?) в районі (.+?) \((.+)\) залучені:$/iu.exec(title);
    if (place && same(place[1], values.unit_short_name) && (!values.ksp_locality || same(place[2], values.ksp_locality))) {
      values.ksp_locality = clean(place[2]);
      values.ksp_mgrs = clean(place[3]);
      continue;
    }
    if (same(title, "Позмінне управління боєм здійснюють:")) current = "command_duties";
    else if (same(title, "Позмінна охорона та оборона КСП у складі:")) current = "guard_duties";
    else if (same(title, "В період з " + period + " було проведено:")) current = "events";
    else groups[current].push(line);
  }
  for (const key of ["assault_actions", "flight_operations", "command_duties", "guard_duties"]) {
    values[key] = clean(groups[key].join("\n"));
  }
  const rest = events(groups.events.join("\n").trim(), day);
  const after = !review && count >= 0 && rest && values.flight_operations
    ? normalizePbdOperations(values.flight_operations).split("\n").length : 0;
  if (rest) values.flight_operations = join([values.flight_operations, rest]);
  const linked = day.events.find((item) => item.text.includes("Залучений особовий склад:"));
  if (linked) {
    warn("Учасників подій залишено в тексті. Зв’язки з картками особового складу з Word не відновлюються.", { field: "period_events", eventId: linked.id });
  }
  if (review || rest || count < 0 && text.trim()) warn("Пункт 3.3 відрізняється від шаблону. Перевірте текст і періоди в полі «Польоти».", { field: "flight_operations", row: after });
}

export function parseEditorPbd(input: ImportedPbdText): EditorPbdImport {
  const { source, header, footer, problemParts } = parseCompanyPbd(input, "editor");
  const { sections, unit, date, warnings, fileName } = source;
  const targets = new Map<string, PbdIssueTarget>();
  const warn: ImportWarning = (message, target) => { warnings.push(message); targets.set(message, target); };
  const values: Values = { unit_short_name: unit };
  const day: PbdDay = { date, values, events: [], shellings: [], importedWord: true };
  const additional: string[] = [];
  function keep(label: string, text: string) {
    if (text.trim()) additional.push(label + "\n" + text.trim());
  }
  keep("Заголовок", join(headerFields(header, values)));
  keep("Підпис або вихідні дані", join(footerFields(footer, day)));
  if (!values.military_unit_short_name) warn("Перевірте короткі назви підрозділу й військової частини у параметрах.", { field: "military_unit_short_name" });
  if (!values.signer_position || !values.signer_rank || !values.signer_given_name || !values.signer_surname) {
    warn("Підпис розпізнано не повністю. Заповніть параметри підписанта.", { field: "signer_rank" });
  }

  for (const [id, key] of Object.entries(directFields)) values[key] = clean(sections[id]);
  values.problems = join(problemParts.map(clean));
  if (problemParts.length > 1) warn("Тексти підпунктів 8.1 та 8.2 включено в «Проблемні питання».", { field: "problems" });
  const composition = sections["2.1"] ?? "";
  values.composition_changes = clean(composition.startsWith("-") ? composition.slice(1).replace(/\.$/u, "") : composition);
  if (!situation(sections["2.2"] ?? "", values)) warn("Управління з п. 2.2 перенесено в «Положення підрозділів».", { field: "positions" });
  if (shellings(sections["3.2"] ?? "", day)) warn("Звірте порядок рядків таблиці 3.2 і додатковий текст у полі «Дії противника».", { field: "enemy_actions" });
  operations(sections["3.3"] ?? "", day, warn);

  for (const id of ["1", "6.1", "6.2"] as const) {
    if (!sections[id]) continue;
    let sourceText = sections[id];
    if (id === "6.2") {
      const rows = sourceText.split("\n");
      const index = rows.findIndex((row) => equipmentCaption(row, unit, date));
      if (index >= 0) {
        sourceText = rows.slice(0, index).join("\n");
        values.equipment_losses_details = clean(rows.slice(index + 1).join("\n"));
      }
    }
    const form = readPbdFormFields(id, sourceText, date);
    Object.assign(values, form.values);
    keep(id, form.extra);
    if (!form.complete) {
      const fields = PBD_SECTIONS.find((section) => section.title.startsWith(id + "."))!.fields;
      const field = fields.find((item) => item.numeric && !form.values[item.key]) ?? fields[0];
      warn("Перевірте числові поля розділу " + id + ". Відсутні значення залишено порожніми.", { field: field.key });
    }
  }
  for (const id of ["2", "3", "3.1", "6", "10"]) {
    if (id === "3.1" && same(sections[id] ?? "", "Згідно розвідувальних даних.")) continue;
    keep(id, sections[id] ?? "");
  }
  recoverPbdImportNotes(day);
  if (additional.length) {
    day.importNotes = join([day.importNotes ?? "", ...additional]);
    warnings.push("Текст поза шаблоном збережено у «Фрагментах для перевірки після імпорту». До ПБД він не потрапить автоматично. Перевірте розділи " +
      additional.map((block) => block.split("\n", 1)[0]).join(", ") + ".");
  }
  if (day.importNotes && day.importNotes.length > PBD_TEXT_LIMIT) {
    throw new Error("Обсяг тексту поза шаблоном ПБД перевищує 32 767 символів. Перевірте розділи у Word.");
  }
  for (const [key, value] of Object.entries(values)) {
    if (!value) delete values[key];
    else if (value.length > PBD_TEXT_LIMIT) throw new Error("Текст одного з полів ПБД перевищує 32 767 символів. Скоротіть відповідний розділ у Word.");
  }
  validatePbdDraftPayload(JSON.stringify({ version: 1, selectedDate: date, days: { [date]: day } }));
  return { day, warnings, targets, fileName };
}
