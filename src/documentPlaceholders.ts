import { localityListPattern, positionExamplePattern } from "./documentPlaceFields";
import { independentPersonPattern } from "./documentTextFields";
import { isolateRecordFooter } from "./personRecords";
import { rosterPattern, withoutExampleUnit } from "./rosterPattern";
import { defaultSampleDates } from "./sampleCalendar";

/** Convert explicit sample labels in Excel, without guessing from real names or addresses. */
const labels: Record<string, string> = {
  тестекіпаж: "Екіпаж", коротканазваекіпажу: "Екіпаж", назваекіпажу: "Екіпаж",
  тестсмуга: "Смуга", назвасмуги: "Смуга",
  тестпозиція: "Позиція", тестрозиція: "Позиція", назвапозиції: "Позиція",
  тесткори: "Координати", тесткоординати: "Координати", тестmgrs: "Координати",
  тестнп: "Населений пункт", тестнаселенийпункт: "Населений пункт", тестрайон: "Район",
  тествідділ: "Підрозділ", тестпідрозділ: "Підрозділ", коротканазвапідрозділу: "Підрозділ", коротканазвароти: "Підрозділ",
  назваксп: "Назва КСП", тестксп: "Назва КСП", тестпосада: "Посада", тестзвання: "Звання", тестпіб: "ПІБ",
  теставто: "Автомобіль", тестномера: "Номер авто", тестномер: "Номер авто",
  тест1: "Значення 1", тест2: "Значення 2", тест3: "Значення 3", тест4: "Значення 4",
};
const sample = /(?<![\p{L}\p{N}_])(?:тест[ _]?(?:екіпаж|смуга|[пр]озиція|кори|координати|mgrs|н[._ ]?п|населений[ _]пункт|район|відділ|підрозділ|ксп|посада|звання|піб|авто|номера?|[1-4])|коротка_назва_(?:екіпажу|підрозділу|роти)|назва_?(?:позиції|екіпажу|смуги|ксп))(?![\p{L}\p{N}_])/giu;
const rank = "(?:(?:ст|мол|гол)\\.[ \\t\\u00a0]*|(?:старш(?:ий|ого|ому)|молодш(?:ий|ого|ому)|головн(?:ий|ого|ому))[ \\t\\u00a0]+)?(?:(?:штаб|майстер)[‑–-])?(?:солдат|сержант|лейтенант|капітан|прапорщик|майор|полковник|підполковник|матрос|мічман|курсант|рядовий|старшина)(?:ові|еві|у|а)?";
const job = "(?:тест[ _]?посада|посада(?:[ _]тест)?|діловод|редактор|секретар|фахівець|бухгалтер|начальник відділу|помічник|водій)";
const gap = "[ \\t\\u00a0]";
const name = "тест" + gap + "+тест" + gap + "+тестч?";
const person = new RegExp("(?<![\\p{L}\\p{N}_])(?:(" + job + ")" + gap + "*[,–—-]?" + gap + "+)?(?:(" + rank + "|тест[ _]?звання)" + gap + "*)?" + name + "(?![\\p{L}\\p{N}_])", "giu");
const afterName = new RegExp("^" + gap + "*[,–—-]" + gap + "*(" + job + ")(?![\\p{L}\\p{N}_])", "iu");
const marker = (key: string) => "{{" + key + "}}";

function samplesInText(text: string) {
  const persons = [...text.matchAll(person)];
  let cursor = 0, result = "";
  for (const [index, record] of persons.entries()) {
    const end = record.index + record[0].length;
    const next = persons[index + 1];
    const trailing = afterName.exec(text.slice(end, Math.min(next?.index ?? text.length, end + 80)));
    const key = record[1] || trailing ? "Посада, звання і ПІБ" : record[2] ? "Звання і ПІБ" : "ПІБ";
    result += text.slice(cursor, record.index) + marker(key);
    cursor = end + (trailing?.[0].length ?? 0);
  }
  result += text.slice(cursor);
  // Some cells contain no space between a rank and a numbered sample value.
  result = result.replace(/(сержант|солдат)(?=тест[1-4]\b)/giu, "$1 ");
  result = result.replace(sample, (token) => {
    const label = labels[token.toLowerCase().replace(/[.\s_]+/gu, "")];
    return label ? marker(label) : token;
  });
  if (!persons.length) return result;
  // Only compress a homogeneous list. Individual notes, tabs in columns, dates or
  // time ranges on any line require separate, ordered slots instead.
  const identity = /\{\{(Звання і ПІБ|Посада, звання і ПІБ|ПІБ)\}\}/gu;
  if (persons.length > 1) {
    const matches = [...result.matchAll(identity)];
    const first = matches[0];
    const last = matches.at(-1)!;
    const separators = matches.slice(1).map((match, index) =>
      result.slice(matches[index].index + matches[index][0].length, match.index));
    if (matches.every((match) => match[1] === first[1])) {
      const list = separators.every((sep) => /^[ \t]*[;,]?[ \t]*\r?\n[ \t]*[–—-]?[ \t]*$/u.test(sep));
      const inline = separators.every((sep) => /^\s*,[ \t]+$/u.test(sep));
      if (list || inline) {
        const label = list ? first[1] === "ПІБ" ? "Список ПІБ" : first[1] === "Звання і ПІБ" ? "Список осіб" : "Список із посадами" : first[1];
        return result.slice(0, first.index) + marker(label) + result.slice(last.index + last[0].length);
      }
    }
    let i = 0;
    return result.replace(identity, (_, key: string) => marker(key + " " + (++i)));
  }
  return result;
}

export function spreadsheetPattern(text: string): string {
  return independentPersonPattern(positionExamplePattern(compilePattern(localityListPattern(text))));
}

function compilePattern(text: string): string {
  // Existing named slots in a saved template are authored fields. The roster
  // conversion applies to Excel examples, not to separate manual insertions.
  const hasSampleUnit = /\(\s*5\s*руба/iu.test(text);
  if (/(?:тест|\{\{|\(\s*5\s*руба)/iu.test(text)) text = withoutExampleUnit(text);
  if (!/тест|назва/iu.test(text)) return isolateRecordFooter(hasSampleUnit ? rosterPattern(text) : text);
  // Protect existing markers while numbering sample names across the entire cell.
  const saved: string[] = [];
  const masked = text.replace(/\{\{[^{}\r\n]{1,128}\}\}|\0/gu, (part) => {
    saved.push(part);
    return "\0";
  });
  // An unfamiliar uppercase label is a manual field. Retain its wording and
  // keep distinct labels separate, even if some fields have already been saved.
  const captions = new Map<string, number>();
  const available = new Set([1, 2, 3, 4]);
  for (const token of saved) {
    const found = /^\{\{Назва ([1-4])(?: · ([А-ЯІЇЄҐ0-9 ]+))?\}\}$/u.exec(token);
    if (found) {
      available.delete(Number(found[1]));
      if (found[2]) captions.set(found[2], Number(found[1]));
    }
  }
  const compiled = samplesInText(masked).replace(/(?<![\p{L}\p{N}_])НАЗВА_([А-ЯІЇЄҐ][А-ЯІЇЄҐ0-9_]{1,59})(?![\p{L}\p{N}_])/gu, (token, label: string) => {
    const caption = label.replace(/_+/gu, " ").trim();
    const number = captions.get(caption) ?? available.values().next().value;
    if (!number) return token;
    available.delete(number);
    captions.set(caption, number);
    return marker("Назва " + number + " · " + caption);
  });
  let i = 0;
  const unmask = (value: string) => value.replace(/\0/gu, () => saved[i++]);
  return isolateRecordFooter(hasSampleUnit ? rosterPattern(unmask(compiled)) : unmask(rosterPattern(compiled)));
}


/** Initialize dates only for a new template. Existing documents and historical
 * entries without variable fields keep the dates explicitly recorded by the author. */
export function newSpreadsheetPattern(text: string, today?: string) {
  const pattern = spreadsheetPattern(text);
  return pattern.includes("{{") ? defaultSampleDates(pattern, today) : pattern;
}
