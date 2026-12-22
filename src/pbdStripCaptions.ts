// A sub-heading always travels with the strip it belongs to. Older reports
// sometimes printed the strip and the BRO as two consecutive paragraphs.
const compact = (value: string) => value.replace(/[\u00ad\u200b\ufeff]/gu, "").trim().replace(/\s+/gu, " ");
const withoutColon = (value: string) => compact(value).replace(/\s*:$/u, "");
const shortUnit = /^\d+\s*б\.?$/iu;
const brigade = /^\d+(?:[-‑]?(?:а|я|ої))?\s*(?:\p{L}*бр(?:ТрО)?|бригада)(?=$|[ .])/iu;
const attachedBrigade = (unit: string) => {
  const candidate = /^\d+\s*(?:б|бтгр|батальйон)\.?\s+(.+)$/iu.exec(unit)?.[1];
  return candidate && brigade.test(candidate) ? candidate : "";
};

export interface StripCaption { title: string; strip: string; unit: string; legacy?: boolean }
export function stripTitle(strip: string, unit = "", parenthetical = false): StripCaption {
  strip = withoutColon(strip);
  unit = withoutColon(unit).replace(/^БРО\s+/iu, "");
  if (!strip) strip = attachedBrigade(unit);
  if (strip && parenthetical && shortUnit.test(unit)) unit = unit.replace(/^(\d+)\s*б\.?$/iu, "$1 б");
  const title = !unit || (strip && parenthetical)
    ? "У межах смуги оборони " + strip + (unit ? " (БРО " + unit + ")" : "") + ":"
    : "У межах БРО " + unit + (strip ? " смуги оборони " + strip : "") + ":";
  return { title, strip, unit };
}

export function crewStripTitle(sector: string, bro?: string, responsible?: string) {
  const label = withoutColon(sector) + ":";
  const named = stripCaption(label) ?? stripCaption("У межах смуги оборони " + label);
  if (!bro) return named?.title ?? stripTitle(sector).title;
  // An explicit responsibility unit outranks the brigade named within the
  // BRO. An arbitrary sector nickname is not a brigade designation.
  const strip = responsible?.trim() || (named && brigade.test(named.strip) ? named.strip : "");
  const unit = withoutColon(bro).replace(/^БРО\s+/iu, "");
  return stripTitle(strip, unit, shortUnit.test(unit)).title;
}

export function stripCaption(line: string, precedingStrip = ""): StripCaption | undefined {
  const text = compact(line);
  if (text.length > 600) return;
  const bro = /^(?:[УВ] межах )?БРО (.+?) смуги оборони (.+?)\s*:$/iu.exec(text);
  if (bro) return stripTitle(bro[2], bro[1]);
  const regular = /^(?:[УВ] межах смуги(?: оборони)? |Смуга(?: оборони)?\s*(?:[:–—-]\s*| ))(.+?)\s*:$/iu.exec(text)
    ?? /^Смуга(?: оборони)?\s*[:–—-]\s*(.+)$/iu.exec(text)
    ?? /^Смуга(?: оборони)? (№?\s*\d+|[«“"][^»”"]+[»”"]|\p{L})$/iu.exec(text);
  if (regular) {
    const nested = /^(.+?)\s*\(\s*БРО (.+?)\s*\)$/iu.exec(regular[1]);
    return nested ? stripTitle(nested[1], nested[2], true) : stripTitle(regular[1]);
  }
  const standalone = /^[УВ] межах БРО (.+?)\s*:$/iu.exec(text);
  if (standalone) return stripTitle("", standalone[1]);
  const legacy = /^БРО (.+?)\s*:$/iu.exec(text);
  if (legacy) return { ...stripTitle(precedingStrip, legacy[1], shortUnit.test(legacy[1])), legacy: true };
}

export const isPbdStripCaption = (text: string) => !!stripCaption(text);
export const normalizePbdPosition = (text: string) =>
  text.replace(/(?<![\p{L}\p{M}ʼ’'-])із(?=[ \t\u00a0]+стартової[ \t\u00a0]+позиції(?!\p{L}))/giu,
    (prefix) => prefix[0] === "І" ? "Зі" : "зі");

// Track original line numbers so joining old split captions cannot shift
// manual formatting on the records that follow them.
export function operationRows(text: string) {
  const rows: { index: number; text: string }[] = [];
  let parent = "";
  let pending = -1;
  for (const [index, line] of text.split(/\r\n?|\n/u).entries()) {
    const caption = stripCaption(line, parent);
    if (caption) {
      if (pending >= 0 && caption.legacy) rows.length = pending;
      if (!caption.legacy) parent = caption.unit ? "" : caption.strip;
      pending = caption.unit ? -1 : rows.length;
      rows.push({ index, text: caption.title });
    } else {
      if (line.trim()) pending = -1;
      rows.push({ index, text: normalizePbdPosition(line) });
    }
  }
  return rows;
}

export function normalizePbdOperations(text: string) {
  return operationRows(text).map((row) => row.text).join("\n");
}
