import template from "./pbdTemplate.json";

const field = template.paragraphs.indexOf("{{enemy_actions}}");
const introduction = template.paragraphs[field - 1];
const tableCaption = template.paragraphs[field + 1];
const noShelling = "Противник за поточну добу не здійснював обстріли.";
const normalize = (value: string) => value.trim().replace(/\s+/gu, " ").toLocaleLowerCase("uk-UA");
const cells = (value: string) => value.split("\t");
// The ordinal has already been validated. Only compare the five named columns.
const headerKey = (line: string) => cells(line).slice(1).map(normalize).join("\t").replace(/['ʼ]/gu, "’");
// The editor stores the column labels as a sequence of paragraphs, including
// multiple paragraphs per cell. Word flattens those paragraphs on import.
const shellingLabels = normalize(template.paragraphs.slice(field + 3, template.paragraphs.indexOf("{{shelling_rows}}")).join(" "));
const placeholder = (line: string) => cells(line).every((cell) => /^[-–—]?$/u.test(cell.trim()));
const paragraphs = (lines: string[]) => lines.join("\n").replace(/^\n+|\n+$/gu, "");
const noChange = /^[-–—]?\s*без змін[.;]?$/iu;

// Only the two contiguous rows emitted by buildPbdSectionFacts are a form.
// Keep an edited label, extra annotation or a partial form as verbatim prose.
const normalizeCounter = (line: string) => line.trim().replace(/\s+/gu, " ")
  .replace(/ [–—] (?=\d|—)/gu, " - ").replace(/;(?=\S)/gu, "; ");
const counts = /^ракетних ударів - (\d+|—);\nавіаційних ударів - (\d+|—) \(ВА - (\d+|—); ША - (\d+|—); АА - (\d+|—)\);(?=\n|$)/iu;

// Only strip the form's caption, including when Word kept the first
// sentence in that same paragraph. The remainder is the author's text.
function afterCaption(line: string, caption: string) {
  const colon = line.indexOf(":");
  if (colon !== -1 && normalize(line.slice(0, colon + 1)) === normalize(caption)) {
    return line.slice(colon + 1).trimStart();
  }
  if (normalize(line) === normalize(caption.slice(0, -1))) return "";
  return undefined;
}

export function mergeSummaryTable(values: readonly string[]): { text: string; warning?: string } {
  const inputs = values.filter((text) => text.trim()).map((text) => text.replace(/\r\n?/gu, "\n"));
  const fallback = (reason = "різна структура таблиць") => ({
    text: inputs.join("\n\n"),
    warning: `У пункті 3.2 ${reason}. Збережено вихідні рядки. Перевірте їх перед експортом.`,
  });
  const notes = new Map<string, string>();
  const metrics = new Map<string, string>();
  const fields = Array.from({ length: 5 }, () => new Set<string>());
  let firstForm = "";
  let defaultNote = "";
  const warnings: string[] = [];
  let differingMetrics = false;
  const tails: string[] = [];
  const rows: string[] = [];
  let header = "";
  let emptyRow = "";
  let hasIntro = false;
  let hasCaption = false;
  let missingTable = false;
  let noShellingReports = 0;
  let numbered = true;
  for (const input of inputs) {
    const before: string[] = [];
    const after: string[] = [];
    let inTable = false;
    let sourceCaption = false;
    let dashedRow = false;
    let explicitNone = false;
    let localIndex = 0;
    for (const line of input.split("\n")) {
      if (line.includes("\t") && !/^\t[^\t]+$/u.test(line)) {
        const columns = cells(line);
        if (columns.length !== 6 || after.length) return fallback();
        const ordinal = normalize(columns[0]).replace(/\s/gu, "");
        if (/^(?:№|#|№?[пз]\/п)$/u.test(ordinal)) {
          if (header && headerKey(header) !== headerKey(line)) return fallback();
          header ||= line;
          inTable = true;
        } else if (!inTable) {
          return fallback();
        } else if (placeholder(line)) {
          emptyRow ||= line;
          if (columns.every((cell) => /^[-–—]$/u.test(cell.trim()))) dashedRow = true;
        } else {
          // A manual identifier or a gap must never be silently renumbered.
          localIndex++;
          if (columns[0].trim() !== String(localIndex)) numbered = false;
          rows.push(line);
        }
        continue;
      }
      if (inTable) {
        if (after.length || line.trim()) after.push(line);
        continue;
      }
      const intro = afterCaption(line, introduction);
      const caption = afterCaption(line, tableCaption);
      if (intro !== undefined) {
        hasIntro = true;
        if (intro) before.push(intro);
      } else if (caption === "") {
        sourceCaption = true;
      } else if (normalize(line) === normalize(noShelling)) {
        explicitNone = true;
      } else before.push(line);
    }
    hasCaption ||= sourceCaption;
    missingTable ||= sourceCaption && !inTable;
    if (explicitNone && localIndex) return fallback("текст про відсутність обстрілів суперечить даним таблиці");
    if (explicitNone || (sourceCaption && !localIndex && dashedRow && normalize(headerKey(header)) === shellingLabels)) {
      noShellingReports++;
    }
    const lines = paragraphs(before).split("\n");
    const matched = counts.exec(lines.slice(0, 2).map(normalizeCounter).join("\n"));
    if (matched) {
      firstForm ||= matched[0];
      fields.forEach((field, i) => field.add(matched[i + 1]));
    }
    const body = paragraphs(matched ? lines.slice(2) : lines);
    if (body.trim()) {
      const key = body.split("\n").map(normalize).join("\n");
      if (noChange.test(key)) defaultNote ||= body;
      else if (!notes.has(key)) notes.set(key, body);
    }
    // Compare manual rows against structured rows too, without rewriting prose.
    for (const original of lines) {
      const line = normalize(normalizeCounter(original));
      const label = /^([^\d;:]+?)\s*[-–—]\s*(?:\d+|—)(?=[\s;.,]|$)/u.exec(line)?.[1];
      if (!label) continue;
      if (metrics.has(label) && metrics.get(label) !== line) differingMetrics = true;
      metrics.set(label, line);
    }
    const tail = paragraphs(after);
    if (tail.trim()) tails.push(tail);
  }
  // An identical fact can have more than one source. Never add the numbers.
  // Keep review notes out of the document. Original values stay visible in the UI.
  const conflicts: string[] = [];
  const captions = ["ракетних ударів", "авіаційних ударів", "ВА", "ША", "АА"];
  let nextField = 0;
  const summary = firstForm.replace(/\d+|—/gu, (value) => {
    const candidates = fields[nextField++];
    if (candidates.size === 1) return value;
    differingMetrics = true;
    conflicts.push(captions[nextField - 1] + " (" + [...candidates].join(" / ") + ")");
    return "—";
  });
  // Preserve duplicate data rows, source order, and all trailing empty cells.
  const data = numbered ? rows.map((row, i) => String(i + 1) + row.slice(row.indexOf("\t"))) : rows;
  // Only make the battalion-wide statement if every source explicitly agrees.
  // A missing section, blank cells or a header alone are not evidence.
  const confirmedNone = noShellingReports > 0 && noShellingReports === values.length && !data.length;
  const table = confirmedNone ? [noShelling] : [hasCaption ? tableCaption : "", header, data.length ? data.join("\n") : emptyRow];
  const text = [
    hasIntro ? introduction : "", summary, ...notes.values(), notes.size || summary ? "" : defaultNote,
    ...table, ...tails,
  ].filter(Boolean).join("\n");
  if (conflicts.length) warnings.push("Звірте розбіжності в полях " + conflicts.join(", ") + ". У тексті на їхньому місці залишено прочерк.");
  else if (differingMetrics) warnings.push("У пункті 3.2 різняться записи показників. Звірте їх з оригіналами.");
  if (fields.some((values) => values.size === 1 && values.has("—"))) {
    warnings.push("У пункті 3.2 є незаповнені числові поля. Для них залишено прочерк.");
  }
  if (!numbered) warnings.push("У таблиці 3.2 є нестандартні номери. Збережено вихідну нумерацію.");
  if (missingTable) warnings.push("У пункті 3.2 є підпис таблиці без самої таблиці. Перевірте текст.");
  if (noShellingReports && !confirmedNone && !data.length) {
    warnings.push("У пункті 3.2 не всі підрозділи вказали відомості про обстріли. Перевірте вихідні документи.");
  }
  return warnings.length ? { text, warning: warnings.join(" ") } : { text };
}
