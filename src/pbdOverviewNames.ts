import { findPeople } from "./anonPeople";
import labels from "./shared/bcs-ranks.json";

type Person = { fullName: string; rank: string };

// Build from the BCS vocabulary so the editor and imports accept the same
// compound ranks and abbreviations. Preserve the case used in the report.
function rankPattern(label: string) {
  return label.replace(/\p{L}+\.?/gu, (word) => {
    if (word.endsWith(".")) return word.slice(0, -1) + "\\.";
    if (word.endsWith("ий")) return word.slice(0, -2) + "(?:ий|ого|ому|им)";
    if (word === "майстер") return "майст(?:ер|р(?:а|у|ом|ові))";
    if (word === "старшина") return "старшин(?:а|и|і|у|ою)";
    return /[тснрлк]$/u.test(word) && word.length > 1 ? word + "(?:а|у|ом|ові)?" : word;
  }).replace(/-/gu, "[-‐‑–— ]").replace(/\. /gu, ". ?");
}
const rankLabels = Object.values(labels).flat().sort((a, b) => b.length - a.length).map(rankPattern);
const ranks = new RegExp(
  "(?<![\\p{L}\\d])(?:" + rankLabels.join("|") + ")" +
  "(?: (?:медичної служби|капеланської служби|юстиції))?(?: запасу| у відставці)?(?!\\p{L})", "giu",
);

const nonPersonPrefix = /(?:^|[^\p{L}])(?:н\.? ?п\.?|с\.|м\.|населен\p{L}* пункт\p{L}*|район\p{L}*|сел[оа]|міст[оа]|КСП|КП|позиці[їяю]|екіпаж\p{L}*|БпЛА|БпАК|позивний|маршрут\p{L}*)[ :–—-]*$/iu;
const positionPrefix = /(?:оператор|пілот|командир|начальник)\p{L}* (?:КСП|КП|БпЛА|БпАК)[ :–—-]*$/iu;
const nonPersonWord = /(?:^| )(?:КСП|БпЛА|БпАК|БРО|РУБАК|ПІДР|ПОЗИЦІЯ|ЕКІПАЖ|НАЗВА|НП|ЛІТАК|ВИЛЬОТІВ|ТЕСТОГРАД|FPV|DJI|MAVIC)(?:$|[ -])/iu;
const familyEnding = /(?:енк[оау]|[чщнт][уою]к|[оеє]в|ін|ський|ська|цький|цька|ишин|коваль|мельник|бондар)(?:-\d+)?$/iu;

function readPart(text: string, rank: string, inList: boolean, people: Person[]) {
  text = text.replace(/^(?:[-:—–*•●\s]|\d+[.)])+/u, "").trim();
  if (!text) return;
  // The anonymizer intentionally ignores column labels such as "Ім’я".
  // Some anonymized reports use that exact word as a given name.
  const normalized = text.replace(/ Ім[’'ʼ]я(?=$|[^\p{L}])/gu, " Іван");
  const firstWord = normalized.split(" ", 1)[0].replace(/[.:]$/u, "");
  // In free prose an unlabelled surname can just as easily name a place.
  const listName = inList && (familyEnding.test(firstWord) || /^(?:ТЕСТ|ЗРАЗОК|МАКЕТ|ПРИКЛАД)(?:-\d+)?$/u.test(firstWord));
  // Pass one standard rank as a cue to the name recognizer, even when
  // the original uses an inflection or abbreviation it does not know.
  const prefix = rank || listName ? "солдат " : "";
  const hits = findPeople(prefix + normalized);
  if (rank && !hits.some((hit) => hit.start === prefix.length)) {
    // A single surname followed immediately by narrative text.
    const first = /^\p{Lu}[\p{L}’'ʼ‐‑-]+(?=\s+\p{Ll})/u.exec(text)?.[0];
    if (first && findPeople(prefix + first).some((hit) => hit.form === "surname") && !nonPersonWord.test(first)) {
      people.push({ fullName: first, rank });
    }
  }
  for (const hit of hits) {
    const start = hit.start - prefix.length;
    const end = hit.end - prefix.length;
    const before = text.slice(Math.max(0, start - 48), start);
    if (start < 0 || (nonPersonPrefix.test(before) && !positionPrefix.test(before))) continue;
    const currentRank = start === 0 ? rank : "";
    let fullName = text.slice(start, end);
    if (nonPersonWord.test(fullName)) continue;
    if (!currentRank && /^(?:Н\. ?П\. |[ІIVXМС]\. ?\p{Lu}\p{Ll}+$)/u.test(fullName) && !familyEnding.test(fullName)) continue;
    if (hit.form === "surname" && !currentRank && !(inList && !start && familyEnding.test(fullName))) continue;
    if (hit.form === "signature" && !currentRank && !inList &&
      !fullName.split(" ").some((part) => /^\p{Lu}{2}/u.test(part) || familyEnding.test(part))) continue;
    if (fullName === "ТЕСТ Тест" && /^ Тест(?!\p{L})/u.test(text.slice(end))) fullName += " Тест";
    people.push({ fullName, rank: currentRank });
  }
}

export function overviewNames(line: string, inList = false): Person[] {
  const people: Person[] = [];
  const text = line.replace(/[\u00ad\u200b-\u200d\ufeff]/gu, "").replace(/[«»“”„]/gu, '"')
    .replace(/"[^"\r\n]*"/gu, "…").replace(/[^\S\n\r]+/gu, " ").trim();
  for (const part of text.split(/[,;\n\r•●]| (?:та|і|й) /u)) {
    let rank = "", offset = 0;
    for (const match of part.matchAll(ranks)) {
      readPart(part.slice(offset, match.index), rank, inList, people);
      rank = match[0].trim();
      offset = match.index + match[0].length;
    }
    const tail = part.slice(offset);
    if (inList && !rank) {
      for (const entry of tail.split(/(?: +[-—–]|:|КСП …) *(?=\p{Lu})/u)) readPart(entry, "", true, people);
    } else readPart(tail, rank, inList, people);
  }
  return people;
}
