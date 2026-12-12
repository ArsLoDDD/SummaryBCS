/** Repeating name headings can have different paragraphs under each name.
 * A blank line ends the run. Any unrelated numbered fields keep their own meaning. */
const heading = /^([ \t\u00a0]*(?:[-–—][ \t\u00a0]*)?)\{\{(ПІБ|Звання і ПІБ|Посада, звання і ПІБ) ([1-9]\d?|100)\}\}([ \t]*:[ \t]*)(?=\r?$)/gmu;
const numbered = /\{\{(?:ПІБ|Звання і ПІБ|Посада, звання і ПІБ) \d+\}\}/gu;
const separate = /\r?\n[ \t]*\r?\n/u;

function headers(pattern: string) {
  if (!pattern.includes("}}:") && !pattern.includes("}} :")) return [];
  const rows = [...pattern.matchAll(heading)];
  if (!rows.length || rows.some((row, i) => Number(row[3]) !== i + 1 || row[2] !== rows[0][2])) return [];
  if (separate.test(pattern.slice(rows[0].index, rows.at(-1)!.index))) return [];
  return rows;
}

export function isolateRecordFooter(pattern: string) {
  const rows = headers(pattern);
  if (rows.length < 2) return pattern;
  const last = rows.at(-1)!.index;
  const boundary = pattern.slice(last).search(separate);
  if (boundary < 0) return pattern;
  const end = last + boundary;
  const tail = pattern.slice(end);
  if ([...tail.matchAll(numbered)].length !== 1) return pattern;
  return pattern.slice(0, end) + tail.replace(numbered, "{{Інші особи}}");
}

export function personRecords(pattern: string) {
  const matches = headers(pattern);
  if (!matches.length || [...pattern.matchAll(numbered)].length !== matches.length) return null;
  const top = pattern.slice(0, matches[0].index);
  const start = matches.at(-1)!.index;
  const rest = pattern.slice(start);
  const boundary = rest.search(separate);
  const end = boundary < 0 ? pattern.length : start + boundary;
  const tail = pattern.slice(end);
  const records = matches.map((match, index) => {
    const part = pattern.slice(match.index + match[0].length, matches[index + 1]?.index ?? end);
    return { bullet: match[1], body: part.replace(/\r?\n$/u, "") };
  });
  return { top, records, tail, label: matches[0][2], newline: pattern.includes("\r\n") ? "\r\n" : "\n" };
}

type Row = { id: string };
/** Keep edited paragraphs with the original person. Use only an unused source
 * example for a new row. Extra people get a blank paragraph, never another person's edits. */
export function resizePersonRecords(pattern: string, previous: Row[], people: Row[], source?: string): string {
  const current = personRecords(pattern);
  if (!current) return pattern;
  const original = source ? personRecords(source) : null;
  const { records, top, tail, newline, label } = current;
  const examples = original?.records ?? (previous.length ? [] : records);
  const assigned = new Map(previous.map((row, i) => [row.id, i]));
  const kept = new Set(people.map((row) => assigned.get(row.id)));
  const options = previous.length ? examples.filter((_, i) => !kept.has(i)) : [];
  const visible = people.length ? people : [{ id: "" }];
  return top + visible.map((row, i) => {
    const oldIndex = assigned.get(row.id);
    const entry = (oldIndex !== undefined ? records[oldIndex] : !previous.length ? records[i] ?? examples[i] : undefined)
      ?? options.shift() ?? { bullet: records[0].bullet, body: "" };
    return entry.bullet + "{{" + label + " " + (i + 1) + "}}:" + entry.body;
  }).join(newline) + tail;
}


export function changePersonParagraph(pattern: string, index: number, text: string) {
  const parsed = personRecords(pattern);
  if (!parsed?.records[index]) return pattern;
  const { top, tail, label, newline, records } = parsed;
  const body = text ? newline + text.replace(/(?:\r?\n)+/gu, newline) : "";
  const candidate = top + records.map((record, i) =>
    record.bullet + "{{" + label + " " + (i + 1) + "}}:" + (i === index ? body : record.body)
  ).join(newline) + tail;
  if (personRecords(candidate)?.records.length !== records.length) throw new Error("Для нового абзацу достатньо одного переносу рядка.");
  return candidate;
}
