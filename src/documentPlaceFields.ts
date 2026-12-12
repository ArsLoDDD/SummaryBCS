/** Only list examples in a place caption are variable-length. The same
 * numbered examples elsewhere in the sheet can be unrelated text fields. */
const places = /((?:населених\s+пунктів|районі|районах|н\.[ \t]*п\.)(?:\s*:\s*|\s+))(?:\{\{\s*(?:Значення\s+1|Населені пункти)\s*\}\}|ТЕСТ[ _]?1)(?:\s*[,;]\s*(?:\{\{\s*Значення\s+[1-9]\d*\s*\}\}|ТЕСТ[ _]?[1-9]\d*))+(?![\p{L}\p{N}_])/giu;
const numbered = /(?<![\p{L}\p{N}_])(?:\{\{(?:Населений пункт|НП) [1-9]\d*\}\}|(?:ТЕСТ[ _]?)?НП[ _]?[1-9]\d*)(?:\s*[,;]\s*(?:\{\{(?:Населений пункт|НП) [1-9]\d*\}\}|(?:ТЕСТ[ _]?)?НП[ _]?[1-9]\d*))+(?![\p{L}\p{N}_])/giu;

export function localityListPattern(pattern: string): string {
  return pattern.replace(places, "$1{{Населені пункти}}").replace(numbered, "{{Населені пункти}}");
}

export const DEFAULT_LOCALITY_COUNT = 4;

export function localityNames(text = ""): string[] {
  return text.split(/[,;\r\n]+/u).map((name) => name.trim()).filter(Boolean);
}

/** Completed lists retain the original string format. Only an unfinished
 * list needs an explicit size so that empty slots keep their indexes. */
export function localityRows(value?: string, count?: number): string[] {
  if (count === undefined) return value?.split(/\r\n?|\n|[,;][ \t]*/u).filter((row) => row.trim()) ?? [];
  const rows = value?.split("\n") ?? [];
  return Array.from({ length: count }, (_, index) => rows[index] ?? "");
}

export function localityFields(rows: string[]) {
  const incomplete = rows.some((name) => !name.trim());
  return { localities: rows.join("\n"), localityCount: incomplete ? rows.length : undefined };
}

// Only the all-zero parenthesized examples immediately attached to a field
// in the spreadsheet are replaceable. Never parse a directory value.
const emptyExample = /(\{\{\s*(?:Позиція|Назва позиції|Екіпаж)\s*\}\})([ \t\u00a0]*[»”"]?[ \t\u00a0]*)(\(\{\{Координати\}\}\)[ \t\u00a0]*)?\(3[67]U[ \t\u00a0]+[A-Z]{2}[ \t\u00a0]+(?:00000[ \t\u00a0]+00000|000[ \t\u00a0]+000)\)/giu;
export function positionExamplePattern(pattern: string): string {
  const repeated = (pattern.match(/\{\{Екіпаж\}\}/gu)?.length ?? 0) > 1;
  return pattern.replace(emptyExample, (match, field: string, space: string) => {
    if (/екіпаж/iu.test(field) && !repeated) return match;
    return "{{Позиція}}" + space + "({{Координати}})";
  });
}
