import type { Hit } from "./anonTypes";

// Use UTF-16 offsets throughout. In particular, a tab between two easting /
// northing cells must remain a tab, and a paragraph may start with an emoji.
const raw = String.raw;
const left = raw`(?<![\p{L}\p{N}_])`;
const right = raw`(?![\p{L}\p{N}_])`;
const pattern = (body: string) => new RegExp(left + "(?:" + body + ")" + right, "giu");
const join = raw`(?:\s*[,;/|–—-]\s*|\s+)`;
// An unlabelled range such as 10000–20000 can just be a quantity.
const pair = raw`(?:\s*[,;/|]\s*|\s+)`;
// Latin grid letters are sometimes entered using Cyrillic lookalikes.
// Exclude ordinary Cyrillic words such as "год" and "дск".
const letters = "[A-ZАВЕКМНОРСТУХІ]";
const gridRef = raw`\d{1,2}[\s-]*${letters}[\s-]*${letters}[\s-]*${letters}`;
const axis = raw`(?:[XYХУ]|LAT(?:ITUDE)?|LON(?:GITUDE)?|широта|довгота)`;
// The preposition «у» in phrases like «у 2026 році» is not a Y axis.
const singleAxis = raw`(?:[ХУ]\s*[:=]|(?:[XY]|LAT(?:ITUDE)?|LON(?:GITUDE)?|широта|довгота)\s*[:=]?)`;
const cartesian = raw`[+-]?\d{4,9}(?:[.,]\d{1,6})?`;
const degrees = raw`[+-]?\d{1,3}[.,]\d{3,12}`;
const dms = raw`\d{1,3}\s*[°º˚]\s*\d{1,2}(?:[.,]\d{1,8})?\s*['′’ʼ´](?:\s*\d{1,2}(?:[.,]\d{1,8})?\s*(?:''|[″"”]))?`;
const degreeValue = "(?:" + dms + "|" + degrees + "[°º˚]?)";
const coordinatePatterns = [
  // Fully qualified MGRS, with or without spaces. A detached square ID has
  // to be upper case so that a word like "на" does not join the coordinate.
  pattern(raw`${gridRef}[\s-]*(?:\d{2,5}${join}\d{2,5}|\d{4,10})`),
  new RegExp(left + raw`(?!ID|SN|СН)${letters}{2}\s*\d{5}${join}\d{5}` + right, "gu"),
  new RegExp(left + raw`\d{1,2}${letters}\s+${letters}{2}` + right, "gu"),
  pattern(raw`\d{1,2}\s*[A-ZА-ЯІЇЄҐ]\s+\d{6}${join}\d{7,8}`),
  pattern(raw`${axis}\s*[:=]?\s*${cartesian}${join}${axis}\s*[:=]?\s*${cartesian}`),
  pattern(raw`${cartesian}${join}${singleAxis}\s*${cartesian}`),
  pattern(raw`(?:${singleAxis}\s*)?\d{5,9}(?:[.,]\d{1,6})?${pair}\d{5,9}(?:[.,]\d{1,6})?`),
  pattern(raw`${singleAxis}\s*(?:${cartesian}|${degreeValue})`),
  pattern(raw`(?:[NS]\s*)?${degreeValue}(?:\s*[NS])?${pair}(?:[EW]\s*)?${degreeValue}(?:\s*[EW])?`),
  pattern(raw`(?:[NSEW]\s*${degreeValue}|${degreeValue}\s*[NSEW]|${dms})`),
  pattern(raw`[NSEW]\s*\d{1,3}\s+\d{1,2}\s+\d{1,2}(?:[.,]\d{1,8})?`),
];

const id = raw`(?:(?!(?:від|за|на|з|до|по|у|в|о|БР|ПБД|ЖБД|АРМ) +)\p{L}{1,4} +(?=\d))?[\p{L}\d]+(?:(?:[._-]| */ *)[\p{L}\d]+)*(?: *- *дск| +дск)?`;
const numberSign = raw`(?:№+|#|N[º°]|No\.?|Номер(?:ом|а|у)?(?!\p{L}))`;
const label = (prefix: string, value = id) => pattern(
  raw`(?:${prefix})(?!\p{L})(?:\s*[:=-])?(?:\s*${numberSign}(?:\s*[:=])?)?\s*[«"“]?(${value})`,
);
const workstation = label(raw`(?:[AА][PРR][MМ]|автоматизован(?:е робоче місце|ому робочому місці))(?:\s+(?:інв\.?|друку))?`);
const drone = raw`(?:БпЛА|БпАК|БпЛС|БВС|UAV|дрон(?:а|у|ом|ів|и)?|коптер(?:а|у|ом|ів|и)?|DJI|Mavic|Мавік|Matrice|Autel)`;
const droneContext = new RegExp(left + drone + right, "iu");
const serial = label(raw`(?:(?:серійн|заводськ|бортов)(?:ий|ого|им)(?: +номер(?:ом|а)? +(?:${drone}|борту))?|сер\.|зав\.|[CСS]\s*[/.-]?\s*[NН]\.?|serial(?:\s+(?:number|no\.?))?|номер\s+(?:борту|${drone})|(?:борт|${drone})(?=\s*№))`);
const coordinateLabel = label(raw`(?:MGRS|UTM|GPS|координат[аи]?|коорд\.?|КСП\s*\()`,
  raw`(?:${degrees}|[+-]?\d{4,12}(?:[.,]\d+)?(?:${join}[+-]?\d{4,9}(?:[.,]\d+)?)?)`);

// A bare № also introduces laws, forms, copies and file references. Only
// accept it after a recognized document title, optionally with issuer/date.
const report = raw`(?:(?:бойов(?:е|ого|им)|підсумков(?:е|ого|им))\s+донесенням?|журнал(?:у|ом)?\s+бойових\s+дій)`;
const fullReport = new RegExp("^" + report + right, "iu");
const title = raw`(?:БР|ПБД|ЖБД|розпоряджен(?:ням?|ь)|наказ(?:у|ом|и|ів)?|директив[аиіу]|${report})`;
const directNumber = label(title);
const markedNumber = new RegExp(raw`(?:№+|#|${left}${numberSign})(?:\s*[:=])?\s*[«"“]?(${id})` + right, "giu");
const titleContext = new RegExp(left + title + right
  + raw`(?:\s+(?:КР|КБ|командир|командувач|начальник|штаб|в/ч|військов|\(|\d+\s+(?:РУБАК|рот|бат)|від|за)[^,;№\t\n]{0,250})?\s*[:=-]?\s*$`, "iu");
const nonOrder = /(?:статт|закон|постанов|положенн|форм[аиі]|примірник|прим\.|справ[аиі]|додат|таблиц|пункт|інструкці|міністерств|МОУ|КМУ)/iu;
const dateOrSection = /^(?:\d{4}[./-]\d{1,2}[./-]\d{1,2}(?:T\d{2})?|\d{1,2}[./-]\d{1,2}[./-]\d{4}р?|\d+(?:\.\d+)+)$/iu;
const explicitNumber = new RegExp(numberSign, "iu");
const precedingNumber = new RegExp(numberSign + raw`\s*$`, "iu");
const quantity = /^\s*(?:%|год(?:ин[аиу]?)?|хв|осіб|особ[иа]|шт(?:ук[аи]?)?|тис|грн|кг|км|м|од|вильот\p{L}*|день|дн\p{L}*|рок\p{L}*|РУБАК|рот[аи]|батальйон\p{L}*|взвод\p{L}*)(?!\p{L})/iu;
const month = /^\s+(?:січня|лютого|березня|квітня|травня|червня|липня|серпня|вересня|жовтня|листопада|грудня)(?!\p{L})/iu;
const unrelated = /(?:№|#|тел(?:ефон)?\.?|ІПН|ЄДРПОУ|РНОКПП|паспорт|ID|[CСS]\/?[NН]|номер[аи]?|вартість|кількіст[ьі]|сума)\s*[:=]?\s*$/iu;

const ignored = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu;
export function findCodes(text: string): Hit[] {
  if (!/\d/u.test(text)) return [];
  const removed: number[] = [];
  const line = text.replace(ignored, (_, offset) => { removed.push(offset - removed.length); return ""; })
    .replace(/[‐‑‒–—−]/gu, "-").replace(/[\u00a0\u202f]/gu, " ");
  const candidates: Hit[] = [];
  function match(regex: RegExp, kind: Hit["kind"], priority: number) {
    let lastOrderEnd = -1;
    for (const m of line.matchAll(regex)) {
      const value = m[1] ?? m[0];
      const end = m.index! + m[0].length;
      const start = end - value.length;
      const before = line.slice(Math.max(0, m.index! - 320), m.index);
      const after = line.slice(end, end + 25);
      if (kind !== "arm" && /(?:[/\\]|(?:https?|file):\/\/\S*)$/iu.test(before)) continue;
      if (kind === "coordinates") {
        if (unrelated.test(before) || /^\d{4}$/u.test(value) || quantity.test(after)) continue;
      } else {
        if (!/\d/u.test(value) || dateOrSection.test(value) || /^:\d{2}/u.test(after)) continue;
        if (/^\p{L}+\s/u.test(value) && !/^[\p{Lu}]+\s/u.test(value)) continue;
        if (kind === "serial" && !droneContext.test(before.split(/[\n\t]|\.\s/u).at(-1)! + m[0])) continue;
        if (regex === markedNumber) {
          const context = before.match(titleContext)?.[0];
          const continuation = lastOrderEnd >= 0 && m.index! - lastOrderEnd <= 16
            && /^\s*(?:,|і|та)\s*$/iu.test(line.slice(lastOrderEnd, m.index));
          if (!continuation && (!context || nonOrder.test(context))) continue;
          lastOrderEnd = end;
        } else if (!explicitNumber.test(m[0]) && !precedingNumber.test(before)) {
          // Abbreviations also occur in status columns and counts such as «БР 30».
          if (quantity.test(after) || month.test(after) || /^(?:19|20)\d\dр?$/iu.test(value)) continue;
          if (kind === "order" && (nonOrder.test(value) ||
            (/^(?:\d{1,2}|100)$/u.test(value) && !fullReport.test(m[0])))) continue;
        }
      }
      candidates.push({ start, end, kind, priority });
    }
  }
  match(workstation, "arm", 115);
  match(serial, "serial", 115);
  match(markedNumber, "order", 110);
  match(directNumber, "order", 110);
  for (const re of coordinatePatterns) match(re, "coordinates", 120);
  match(coordinateLabel, "coordinates", 120);
  // A five-digit order or workstation ID in the preceding cell can
  // consume the first half of a complete coordinate in a regex match.
  if (/[\t\n]/u.test(line)) {
    for (const part of line.matchAll(/[^\t\n]+/gu)) {
      if (!part.index || !/\d{4,}.*\d{4,}/u.test(part[0])
          || unrelated.test(line.slice(Math.max(0, part.index - 50), part.index))) continue;
      for (const hit of findCodes(part[0])) {
        if (hit.kind === "coordinates")
          candidates.push({ ...hit, start: part.index + hit.start, end: part.index + hit.end });
      }
    }
  }
  // Merge overlapping matches, e.g. a full MGRS and its two numeric parts.
  const hits: Hit[] = [];
  for (const next of candidates.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = hits.at(-1);
    if (!last || next.start >= last.end) hits.push(next);
    else if (next.end > last.end || (next.start === last.start && next.end === last.end)) {
      last.end = Math.max(last.end, next.end);
      if (next.priority! > last.priority!) {
        last.kind = next.kind;
        last.priority = next.priority;
      }
    }
  }
  let i = 0;
  for (const hit of hits) {
    while (removed[i] <= hit.start) i++;
    hit.start += i;
    while (removed[i] < hit.end) i++;
    hit.end += i;
  }
  return hits;
}

export function maskCoordinates(value: string): string {
  return value.replace(ignored, "").replace(/\p{Nd}/gu, "0")
    .replace(/\p{L}[\p{L}\p{M}]*/gu, (word, at, text) => {
      if ((/^(?:MGRS|UTM|lat(?:itude)?|lon(?:gitude)?|широта|довгота)$/iu.test(word)
        && (at === 0 || !/\d/u.test(text[at - 1])))
        || (/^[XYХУ]$/iu.test(word) && /^\s*[:=]/u.test(text.slice(at + 1)))) return word;
      return "X".repeat([...word].length);
    });
}
