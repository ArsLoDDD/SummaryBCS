/** Normalize the explicit example annotation only on import. Completed
 * documents are never passed through this routine. */
const unitExample = /[ \t\u00a0]*\([ \t\u00a0]*5\s*рубак(?:\s*\(\s*якщо\s+прикомандир(?:овані|увані)\s+з\s+іншого\s+підрозділу\s*\))?\s*\)/giu;
const rowName = "\\{\\{(Звання і ПІБ|Посада, звання і ПІБ|ПІБ)(?: [1-9]\\d?)?\\}\\}";
const prefix = "^[ \\t\\u00a0]*(?:[-–—][ \\t\\u00a0]*)?";
const clock = "(?:[01]?\\d|2[0-3]):[0-5]\\d";
const date = "\\d{1,2}\\.\\d{1,2}\\.(?:\\d{4}|\\d{2})";
const stamp = clock + "(?:\\s*год\\.?)?(?:\\s+" + date + "(?:\\s*(?:р\\.|року))?)?";
const interval = "з\\s+" + stamp + "\\s+(?:до|по)\\s+" + stamp;
const intervalRow = new RegExp(prefix + rowName + "\\s*[–—-]?\\s*" + interval + "\\s*([.,;]?)\\s*$", "iu");
const intervalBeforeName = new RegExp("^([ \\t\\u00a0–—-]*[\\p{L} ]{0,14}?)" + interval
  + "(?:\\s*;\\s*" + interval + ")*\\s*[–—-]\\s*" + rowName + "\\s*([.,;]?)\\s*$", "iu");
const plainRow = new RegExp(prefix + rowName + "[ \\t\\u00a0]*([.,;]?)[ \\t\\u00a0]*$", "iu");
const inlineIntervals = new RegExp(rowName + "\\s+" + interval + "(?:\\s*,\\s*" + rowName + "\\s+" + interval + ")+", "giu");

export function withoutExampleUnit(text: string) {
  return text.replace(unitExample, "");
}

function rosterLabel(label: string, hours: boolean) {
  if (label === "ПІБ") return hours ? "{{Чергування за ПІБ}}" : "{{Список ПІБ}}";
  if (label === "Посада, звання і ПІБ") return hours ? "{{Чергування з посадами}}" : "{{Список із посадами}}";
  return hours ? "{{Чергування}}" : "{{Список осіб}}";
}

/** Only a run of interchangeable rows can be expanded. Leave distinct notes,
 * headings and other authored details attached to their original fields. */
export function rosterPattern(text: string): string {
  const clean = withoutExampleUnit(text);
  if (!clean.includes("{{")) return clean;
  const source = clean.replace(inlineIntervals, (_block, label: string) => rosterLabel(label, true));
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/u);
  const result: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const reverse = intervalBeforeName.exec(lines[i]);
    if (reverse) {
      let last = reverse, end = i;
      while (end + 1 < lines.length) {
        const next = intervalBeforeName.exec(lines[end + 1]);
        if (!next || next[1] !== reverse[1] || next[2] !== reverse[2]) break;
        last = next;
        end++;
      }
      if (end > i) {
        result.push(reverse[1] + rosterLabel(reverse[2], true) + last[3]);
        i = end;
        continue;
      }
    }
    const timed = intervalRow.exec(lines[i]);
    const first = timed ?? plainRow.exec(lines[i]);
    if (!first) { result.push(lines[i]); continue; }
    const expression = timed ? intervalRow : plainRow;
    let last = first, j = i;
    while (j + 1 < lines.length) {
      const next = expression.exec(lines[j + 1]);
      if (!next || next[1] !== first[1]) break;
      last = next;
      j++;
    }
    if (j === i) { result.push(lines[i]); continue; }
    const indent = lines[i].match(/^[ \t]*/u)?.[0] ?? "";
    result.push(indent + rosterLabel(first[1], !!timed) + last[2]);
    i = j;
  }
  return result.join(newline);
}
