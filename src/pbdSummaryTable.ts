import template from "./pbdTemplate.json";

const field = template.paragraphs.indexOf("{{enemy_actions}}");
const introduction = template.paragraphs[field - 1];
const tableCaption = template.paragraphs[field + 1];
const normalize = (value: string) => value.trim().replace(/\s+/gu, " ").toLocaleLowerCase("uk-UA");
const cells = (value: string) => value.split("\t");
const headerKey = (line: string) => cells(line).map(normalize).join("\t");
const placeholder = (line: string) => cells(line).every((cell) => /^[-–—]?$/u.test(cell.trim()));
const paragraphs = (lines: string[]) => lines.join("\n").replace(/^\n+|\n+$/gu, "");
const noChange = /^[-–—]?\s*без змін[.;]?$/iu;

// Only the two contiguous rows emitted by buildPbdSectionFacts are a form.
// Keep an edited label, extra annotation or a partial form as verbatim prose.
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
  const fallback = () => ({
    text: inputs.join("\n\n"),
    warning: "У пункті 3.2 різна структура таблиць. Збережено вихідні рядки. Перевірте їх перед експортом.",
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
  let numbered = true;
  for (const input of inputs) {
    const before: string[] = [];
    const after: string[] = [];
    let inTable = false;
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
        hasCaption = true;
      } else before.push(line);
    }
    let body = paragraphs(before);
    const matched = counts.exec(body.replace(/[\u00a0\u202f]/gu, " "));
    if (matched) {
      firstForm ||= matched[0];
      fields.forEach((field, i) => field.add(matched[i + 1]));
      body = body.slice(matched[0].length).replace(/^\n+/u, "");
    }
    if (body.trim()) {
      const key = body.split("\n").map(normalize).join("\n");
      if (noChange.test(key)) defaultNote ||= body;
      else if (!notes.has(key)) notes.set(key, body);
      // Non-standard numeric statements stay intact for manual review.
      for (const line of key.split("\n")) {
        const label = /^([^\d;:]+?)\s*[-–—]\s*(?:\d+|—)(?=[\s;.,]|$)/u.exec(line)?.[1];
        if (!label) continue;
        if (metrics.has(label) && metrics.get(label) !== line) differingMetrics = true;
        metrics.set(label, line);
      }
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
  const text = [
    hasIntro ? introduction : "", summary, ...notes.values(), notes.size || summary ? "" : defaultNote,
    hasCaption ? tableCaption : "",
    header, data.length ? data.join("\n") : emptyRow, ...tails,
  ].filter(Boolean).join("\n");
  if (conflicts.length) warnings.push("Звірте розбіжності в полях " + conflicts.join(", ") + ". У тексті на їхньому місці залишено прочерк.");
  else if (differingMetrics) warnings.push("У пункті 3.2 різняться записи показників. Звірте їх з оригіналами.");
  if (!numbered) warnings.push("У таблиці 3.2 є нестандартні номери. Збережено вихідну нумерацію.");
  if (hasCaption && !header) warnings.push("У пункті 3.2 є підпис таблиці без самої таблиці. Перевірте текст.");
  return warnings.length ? { text, warning: warnings.join(" ") } : { text };
}
