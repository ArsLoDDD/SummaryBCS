import type { Hit } from "./anonTypes";

// A flight list may name both the type and the aircraft without spelling out
// "БпЛА". Keep the timestamp, quotes, punctuation and camera description.
const flight = /(?<!\d)((?:[01]?\d|2[0-3])[:.][0-5]\d(?:\s*год\.?)?(?:\s*(?:\(\s*)?\d{1,2}[./-]\d{1,2}[./-]\d{2,4}(?:\s*\))?)?[\s,–—-]+)([^:;,\t\n«»"“”„\s][^:;,\t\n«»"“”„]{0,95}?)\s*:\s*[«“„"]([^«»“”„"\t\n]{1,150})[»“”"]/giu;
const otherLabel = /^(?:екіпаж|позиці[яї]|позивний|район|група|місце|примітка|доповідь|наказ|повідомлення|статус|завдання|текст|назва$|підрозділ|результат|тема|пункт|рішення|запис|відповідь|подія|за законом|закон|відповідно|згідно)(?!\p{L})/iu;
const marker = /(?<![\p{L}\p{N}])(?:[sсc]\s*[/\\.-]?\s*[nн]\.?|serial(?: +(?:no\.?|number))?|серійн(?:ий|ого)\s*(?:номер(?:а)?)?|серійник|заводськ(?:ий|ого)\s*(?:номер(?:а)?)?|сер\.|зав\.)(?!\p{L})[\s:#№=]*[«"“]?/giu;
const endOfRecord = new RegExp(";(?!\\s*" + marker.source + ")", "iu");
const serialValue = /(?:[A-ZА-ЯІЇЄҐ]{1,4} +(?=\d))?[\p{L}\d]+(?:[._\-‐‑–—/][\p{L}\d]+)*/uy;
const separator = /[»"”]?(?:\s*[,/]\s*|\s+(?:і|та)\s+)[«"“]?/iuy;
const missing = /^(?:відсутн\p{L}*|невідом\p{L}*|немає|не|без|б\/н|н\/д|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})$/iu;

// A table cell or the generic code recognizer may return a whole list
// as one identifier. Split only complete codes, never a prefix such as UA/42.
export function individualSerials(text: string, hit: Hit): Hit[] {
  const value = text.slice(hit.start, hit.end);
  if (!/[,;/]/u.test(value)) return [hit];
  const codes = value.split(/\s*[,;/]\s*/u);
  if (!codes.every((code) => code.length >= 4 && /\d/u.test(code)
    && !missing.test(code) && /^[\p{L}\d._\-‐‑–—]+$/u.test(code))) return [hit];
  let pos = 0;
  return codes.map((code) => {
    const at = value.indexOf(code, pos);
    pos = at + code.length;
    return { ...hit, start: hit.start + at, end: hit.start + pos };
  });
}

function serials(tail: string, offset: number, hits: Hit[], pendingValue: boolean) {
  // One s/n label can precede several distinct numbers. Do not consume
  // a following date, quantity or timestamp as another serial.
  function list(at: number) {
    for (let i = 0; at < tail.length; i++) {
      serialValue.lastIndex = at;
      const value = serialValue.exec(tail)?.[0];
      if (!value || missing.test(value) || !/\d/u.test(value) && !/^\p{Lu}{3,}$/u.test(value)) break;
      const stop = at + value.length;
      if (i && (/^\d{1,3}$/u.test(value) || tail[stop] === ":" || !/\d/u.test(value))) break;
      hits.push({ kind: "serial", start: offset + at, end: offset + stop, priority: 150 });
      separator.lastIndex = stop;
      if (!separator.test(tail)) break;
      at = separator.lastIndex;
    }
  }
  if (pendingValue) list(tail.length - tail.trimStart().length);
  let pending = false;
  for (const m of tail.matchAll(marker)) {
    const pos = m.index + m[0].length;
    pending = pos === tail.length;
    list(pos);
  }
  return pending;
}

// Word can store the camera description, s/n marker and value in separate
// paragraphs. Carry context only to the next fragment, never to another sheet.
export function flightMatcher() {
  let continuation = false, pendingValue = false;
  return (text: string): Hit[] => {
    const hits: Hit[] = [];
    if (!continuation && (!text.includes(":") || !/[«"“„]/u.test(text))) return hits;
    let previous = continuation ? 0 : -1;
    const collect = (end: number) => {
      if (previous < 0) return;
      const tail = text.slice(previous, end).split(endOfRecord, 1)[0];
      if (previous > 0 || pendingValue || /^\s*[,–—-]?\s*(?:[sсc]\s*[/\\.-]?\s*[nн]|seria|серійн|заводськ|сер\.|зав\.|[із]\s+.{0,90}камер)/iu.test(tail)) {
        pendingValue = serials(tail, previous, hits, pendingValue);
      } else pendingValue = false;
    };
    for (const match of text.matchAll(flight)) {
      collect(match.index);
      previous = -1;
      pendingValue = false;
      const type = match[2].trimEnd(), name = match[3].trim();
      if (!name || otherLabel.test(type) || !/\p{L}/u.test(type)) continue;
      const stop = match.index + match[0].length;
      if (!/\d[./-]\d{1,2}[./-]\d/u.test(match[1]) && !/БпЛА|БпАК|FPV|дрон|коптер/iu.test(type)
        && !/вильот|виліт|камер|[sсc]\s*[/\\.-]?\s*[nн]|serial|серійн/iu.test(text.slice(Math.max(0, match.index - 60), stop + 180))) continue;
      const atName = stop - 1 - match[3].trimEnd().length;
      const atType = match.index + match[1].length;
      hits.push({ kind: "aircraftType", start: atType, end: atType + type.length, priority: 150 });
      hits.push({ kind: "aircraft", start: atName, end: atName + name.length, priority: 150 });
      previous = stop;
    }
    collect(text.length);
    continuation = pendingValue || previous > 0 && !/[;.]\s*$/u.test(text);
    return hits;
  };
}
