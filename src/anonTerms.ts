import type { Hit } from "./anonTypes";
import { safeWords } from "./anonVocabulary";
import { isAmount } from "./anonExpenses";

type Kind = "unit" | "position" | "crew" | "aircraft" | "place" | "call";
type Add = (kind: Kind, start: number, value: string, priority: number) => void;

// Restrict separators to spaces within one cell. All positions are UTF-16
// offsets in the input, including NBSP, typographic dashes and repeated words.
const gap = "[\\x20\\u00a0\\u202f]";
const left = "(?<![\\p{L}\\p{N}])";
const right = "(?![\\p{L}\\p{N}])";
function pattern(source: string, flags = "giu") {
  return new RegExp(source.replaceAll(" ", gap + "+"), flags);
}
const numeral = "\\d{1,4}(?:[-‑–]?(?:й|ї|і|го|му|ій|та|ої|ий|ого|ому|а|я|ша|шої|іх|тій|ті))?";
const unitNumber = "(?:№" + gap + "*)?" + numeral + gap + "*";
const ordinal = "(?:перш|друг|трет|четверт|п[’ʼ']ят|шост|сьом|восьм|дев[’ʼ']ят|десят)";
const identifiesUnit = pattern("^(?:№|\\d|" + ordinal + ")", "iu");
const adjective = "(?:" + ordinal + "|окрем|зведен|механізован|мотопіхотн|піхотн|штурмов|десантно[-‑]штурмов|артилерійськ|аеромобільн|танков|стрілецьк|єгерськ|гірсько[-‑]штурмов|розвідувальн|зенітн|ракетн|авіаційн|інженерн|інженерно[-‑]саперн|ударн|навчальн|спеціальн|резервн|оперативн|медичн)\\p{L}{0,4}";
const echelon = "(?:рот(?:а|и|у|і|ою|ам|ах)?|взвод(?:у|ом|і|ів|ам|и)?|батальйон(?:у|ом|і|ів|ам|и)?|полк(?:у|ом|ів|ах)?|полці|бригад(?:а|и|у|і|ою|ах)|дивізіон(?:у|ом|і)?|корпус(?:у|ом|і)?|заг[іо]н(?:у|ом|і)?|груп(?:а|и|у|і|ою)|відділення|ланк[аиу])";
const suffix = "(?:ударних|розвідувальних|безпілотних|наземних|роботизованих|авіаційних|апаратів|авіакомплексів|літальних|комплексів|систем|територіальної|оборони|спеціального|призначення|морської|піхоти|охорони|зв[ʼ’']язку|технічного|матеріального|психологічної|радіоелектронної|боротьби|безпілотної|авіації|територіального|забезпечення|підтримки|управління|розвідки|сил|ТрО|БпАК|БпС|БпЛА|ЗСУ|НГУ)";
const unitDescription = "(?:" + adjective + " ){0,5}" + echelon + "(?: " + suffix + "){0,7}";
const longUnit = pattern(left + "(?:" + unitNumber + ")?" + unitDescription + right);
const unnamedUnit = pattern("^" + unitDescription + "$", "iu");
const short = "(?:обр|о?(?:[шмпагтрдесзкв]{1,6}бр|[шмпагтрдесзкв]{1,6}б|[шмпагтрдесзкв]{1,6}п)|[бвпрзоу]{1,5}(?:бп?а?к|бпс|бпла)|[бп]бп?с|РУБАК|РОБАК|ОББпС|ББпАК|ББпС|ОПБпС|ОП|ОБрТрО|ОББр|ОББпАК|мпб|мб|тб|мр|АЕМБр|ОАБр|ТрО|АК|ОТУ|ОСУВ|БТГр)";
const shortUnit = pattern(left + unitNumber + "(?!(?:КСП|ПУ|СП|КП)" + right + ")" + short + "(?: (?:ТрО|БпС|НГУ|ЗСУ|МП))?" + right);
const standAloneUnit = pattern(left + "(?:РУБАК|РБпАК|БУБАК|ББпАК|ББпС|ОББпС|ПБпС|ОПБпС|ОМПБр|ОМБр|ОШБр|ОБр ТрО|ОБр)" + right);
const unitCode = pattern(left + "(?:[АAВBТTМPРКCСKХX][-‑]?\\d{4,5})" + right);
const briefGap = gap + "{0,12}";
const numbered = pattern(left + "(?:військов(?:а|ої|ій|у|ою) частин(?:а|и|і|у|ою)|в" + briefGap + "/" + briefGap + "ч\\.?|вч|в\\.ч\\.)" + briefGap + "(?:№" + briefGap + ")?([\\p{L}]{0,2}" + briefGap + "[-‑]?\\d{3,6})" + right);
const series = pattern(left + "((?:" + numeral + gap + "*(?:,|та|і)" + gap + "*){1,12})(?=" + numeral + " (?:" + echelon + "|" + short + ")" + right + ")");
const designation = pattern(left + "(?:(?:" + echelon + "|підрозділ(?:у|ом|і|ів|ам|и)?) №" + gap + "*"
  + "|(?:підрозділ|рота|взвод|батальйон|полк|бригада|загін|група|відділення) )\\d{1,4}" + right);
const honorific = /^(?:[ \u00a0\u202f]+(?:імені|ім\.|ІМЕНІ|ІМ\.)[ \u00a0\u202f]+)(?:(?:[а-яґєії]+|[А-ЯІЄЇҐ]\.)[ \u00a0\u202f]+){0,3}\p{Lu}[\p{L}’'ʼ-]+(?:[ \u00a0\u202f]+\p{Lu}[\p{L}’'ʼ-]+){0,2}/u;
const stopHonorific = /[ \u00a0\u202f]+(?:КСП|ПУ|БРО|КП|АРМ|ЗСУ|РВЗ|БЧС|БР|ПБД)(?!\p{L})/iu;

function units(text: string, add: Add) {
  for (const match of text.matchAll(longUnit)) {
    const value = match[0];
    const tail = text.slice(match.index + value.length, match.index + value.length + 130);
    const named = honorific.exec(tail)?.[0].split(stopHonorific)[0];
    // A function (взвод охорони, група управління) is not an identifier.
    // Preserve it unless it has an ordinal, designation or honorary name.
    if (!named && !identifiesUnit.test(value)) continue;
    if (/^\d+\s+(?:взводи|батальйони|полки)(?!\p{L})/iu.test(value)) continue;
    if (/^\d+\s+(?:групи|бригади)(?!\p{L})/iu.test(value)) {
      const before = text.slice(Math.max(0, match.index - 20), match.index);
      if (/^\s+по\s+\d/iu.test(tail) || /(?:задіяно|залучено|створено|наявні|усього|всього)\s+$/iu.test(before)) continue;
    }
    add("unit", match.index, value + (named ?? ""), 82);
  }
  for (const re of [shortUnit, standAloneUnit, unitCode, designation]) {
    for (const match of text.matchAll(re)) {
      if (re === designation && !match[0].includes("№")) {
        // A quantity or a date immediately after a role is not its number.
        const tail = text.slice(match.index + match[0].length, match.index + match[0].length + 20);
        if (/^(?:[.:/]\d|\s+\p{L})/u.test(tail)
          || /\d(?:[-‑]?\p{L}{1,3})?\s+$/u.test(text.slice(Math.max(0, match.index - 10), match.index))) continue;
      }
      add("unit", match.index, match[0], re === standAloneUnit ? 60 : 78);
    }
  }
  for (const match of text.matchAll(series)) {
    for (const ordinal of match[1].matchAll(/\d+(?:[-‑]?\p{L}{1,3})?/gu)) add("unit", match.index + ordinal.index, ordinal[0], 74);
  }
  for (const match of text.matchAll(numbered)) add("unit", match.index + match[0].length - match[1].length, match[1], 86);
}

const positionLabel = "(?:позиці(?:я|ї|ю|єю|ях|й|ям|ями)|поз\\.|місц(?:е|і|я) старту|точ(?:к[аиу]|ці) старту|пункт(?:у|і|ом)? управління|стартов(?:а|ій|ої|у)|КСП|ПУ|КП|СП|ВОП|РОП|ВП|ПСП|ВСП|СОП|КНП|ПВД|ППД)";
const crewLabel = "екіпаж(?:ем|у|ів|і|ам|ами|ах|а)?";
const aircraftLabel = "(?:БпЛА|БпАК|БпВС|БАС|безпілотник(?:а|ів|и|ом|у)?|дрон(?:у|ом|а|ів|и)?|квадрокоптер(?:а|ом|и|ів)?|БЛА)";
const unitLabel = "(?:підрозділ(?:у|ом|и|ів|ами)?|військової частини|смуг(?:а|и|у|ою|ах)|смузі|БРО|" + echelon + ")";
const tag = "(?:" + gap + "+(?:старту|запуску|зльоту|посадки|управління|типу|моделі|марки|з назвою|за назвою|відповідальності|оборони)){0,2}" + gap + "*[:№]?" + gap + "*";
const labelled = pattern(left + "(" + [positionLabel, crewLabel, aircraftLabel, unitLabel, "позивн(?:ий|им|ого|і)"].join("|") + ")" + right + tag);
const isCrew = pattern("^" + crewLabel + "$", "iu");
const isPosition = pattern("^" + positionLabel + "$", "iu");
const isAircraft = pattern("^" + aircraftLabel + "$", "iu");
const isUnit = pattern("^" + unitLabel + "$", "iu");
const unitCue = /^(?:підрозділ|смуг[аиу]|смузі|бро|військової частини)$/iu;

function labelKind(label: string): Kind {
  if (isCrew.test(label)) return "crew";
  if (isPosition.test(label)) return "position";
  if (isAircraft.test(label)) return "aircraft";
  if (isUnit.test(label)) return "unit";
  return "call";
}

// Additional context words not covered by the shared template vocabulary.
const genericWords = new Set([
  "БПВС ОС НГУ ЗБЗ ПБЗ КП СП НП ТО ДСК АК АКТ ВЗ РВЗ С/Н S/N БПС ТРО",
  "ЦЬОГО ОБОРОНИ БРИГАДИ РАЙОНУ ОФІЦЕР МЕТА ВИД ТИМЧАСОВО НІ НАЗВОЮ ПРИБУВ ХТО ТАБЛИЦЯ НАД ЦЕ ПОЗИВНИЙ ВІЙСЬКОВИЙ ПІСЛЯ УВАГА",
  "ПРИЗНАЧИТИ ОТРИМАТИ ВСТАНОВИТИ РОЗПОЧАТИ НАЛЕЖИТЬ ПЕРЕВІРИТИ УТОЧНИТИ ДОДАТИ ВКЛЮЧИТИ НАДАТИ ПОДАТИ ДОПОВІСТИ ОРГАНІЗУВАТИ",
  "ВКАЗАТИ ПІДГОТУВАТИ МІСЦЯ РОБІТ КОНТРОЛЮ СКЛАСТИ ВЕСТИ ОПРАЦЮВАТИ ПІДГОТОВКА ЗМІНА НЕМАЄ ВІДСУТНЄ ТИПА ПРИКРИТТЯ",
  "ЗАХИСТУ ПРОДОВЖИТИ ЗАЛИШИТИ ВОГНЮ ПІДТРИМКИ ТИПОМ ПЕРШИЙ СИСТЕМ ОБОРОНУ ЗАПУСКУ БАГАТОРАЗОВОГО ЯК ВИКОНАТИ",
].join(" ").split(" "));
const genericPrefix = /^(?:ЗАДАЧ|СТАТТ|ЗАВДАНЬ|РОЗПОРЯДЖ|РОЗТАШУВАН|МІСЦЕЗНАХОДЖ|ВІДПОВІДАЛ|БЕЗПІЛОТН|ЛІТАКОВ|ВЗВОД|ОХОРОН|ЗАБЕЗПЕЧ|ПРОВЕДЕН|ДИСЛОКАЦ|ОБ[’ʼ']ЄКТИВНОГ|ПЛАНУВАН|ОБЛАСТ|НАСЕЛЕН|БАТАЛЬЙОН|ВІЙСЬКОВОСЛУЖБОВ|ПОЛОЖЕН|ЗАВДАНН|ПРИСТУП|ПІДРОЗДІЛ|ЗАСТУП|УПРАВЛІН|ВИКОНАН|ОСОБОВ|НАКАЗ|ПОЗИЦІ|ЕКІПАЖ|СЕРІЙН|РОЗВІДК|ЧЕРГУВАН|ЗДІЙСН)/iu;
function generic(word: string) {
  const upper = word.toUpperCase();
  return safeWords.has(upper) || genericWords.has(upper) || genericPrefix.test(word);
}
const blankValue = /^(?:без змін|задач[аі]|типу?|не (?:вказано|вибрано|визначено|зазначено|заповнено)|немає|відсутн(?:я|є|і|ій)|порожньо)\.?$/iu;
const predicate = /(?:ує|ає|ують|ають|ється|ються|[аои]л[аои](?:ся|сь))$/iu;
const outskirts = /^(?:(?:північн|південн|східн|західн)[\p{L}‑-]*\s+)?околи[цч]/iu;
const plainWord = /[\p{L}\p{N}][\p{L}\p{N}\p{M}_.’'ʼ‑–/-]{0,80}/uy;
const wordSpace = /[ \u00a0\u202f]+/uy;
const proper = /^\p{Lu}/u;
const placeMarker = "(?:н\\.?" + gap + "*п\\.?|населен(?:ого|их|ий|ому|им|ими|і|а|ої) пункт(?:у|і|ів|и|ом|ами|ах|а)?|смт\\.?|с[-‑]щ[аеі]|сел(?:о|а|і|ища|ищі|ище|ищ)|міст(?:о|а|і|ах)|[см]\\.)";
const afterLabel = "(?:(?<=\\.)|" + right + ")";
const locality = pattern(left + "(?:" + placeMarker + "|(?:[ву] )?район(?:і|у|ах|и|а)?|поблизу|околиці|неподалік(?: від)?|північніше|південніше|східніше|західніше|КСП" + gap + "*[—–-]|р[-‑]н(?:у|і|ах)?)" + afterLabel + gap + "*[.:]?" + gap + "*");
const repeatMarker = new RegExp("^(?:" + placeMarker.replaceAll(" ", gap + "+") + ")" + afterLabel + gap + "*", "iu");
const localityOfCommand = /(?<!\p{L})КСП[ \u00a0\u202f]+[^\t\r\n,;()]{1,90}?[ \u00a0\u202f]+[–—-][ \u00a0\u202f]+/giu;
const placeSubregion = /(?<!\p{L})(\p{Lu}[\p{L}ʼ’'‑-]{2,80})[ \u00a0\u202f]+(?:област(?:і|ю)|обл\.|району|р-ну|громади)(?!\p{L})/gu;
const separation = /[ \u00a0\u202f]*(?:,|;|[–—-]|і(?!\p{L})|й(?!\p{L})|та(?!\p{L})|або(?!\p{L}))[ \u00a0\u202f]*/iuy;
const quoted = /[«“„"‹]([^«»“„”"‹›\r\n\t]{1,160})[»”"“›]/gu;
const firstQuote = /^(?:[«“„"‹])([^«»“„”"‹›\r\n\t]{1,160})[»”"“›]/u;

// A short, bounded sequence of capitalized words or a model number. Never
// cross a row break, a time, a serial marker or a following unit number.
function plainName(text: string, start: number, kind: Kind, lower = false): string {
  let cursor = start;
  let end = start;
  for (let i = 0; i < 5; i++) {
    plainWord.lastIndex = cursor;
    const word = plainWord.exec(text)?.[0].replace(/\.+$/u, "");
    if (word && kind === "place" && i && /^[АБВГДЕ]$/u.test(word) && !/^[.]/u.test(text[cursor + 1] ?? "")) {
      const tail = text.slice(cursor + 1, cursor + 40);
      if (!tail || /^[,;:)]|^ +(?:екіпаж|у складі|в складі|в смузі|на позиці)/iu.test(tail)) end = cursor + 1;
      break;
    }
    if (!word || generic(word) || word.length > 60 || (i === 0 && word.length < 2)) break;
    if (kind === "place" && (/^\d/u.test(word) && !i || word.includes("/") || predicate.test(word))) break;
    if (/^\d+$/u.test(word)) {
      if (!i || word.length > 3 || /^[:./]/u.test(text[cursor + word.length] ?? "")) break;
      const next = text.slice(cursor + word.length, cursor + word.length + 35);
      if (isAmount.test(next)) break;
      if (/^\s+(?:[\p{Lu}]{2,}|рот[аиу]|взвод|батальйон|полк|бригад)/u.test(next)) break;
    } else if (!proper.test(word) && !/^\d+[\p{L}-]/u.test(word)) {
      if (i || !lower || word.length < 3 || /^(?:населен|міст|сел|наказ|смуг|відпо|року|яко|район)/iu.test(word)) break;
    }
    if (/^\d{1,2}[A-Z]$/u.test(word) && /^\s+[A-Z]{2}\s+\d/iu.test(text.slice(cursor + word.length, cursor + word.length + 20))) break;
    end = cursor + word.length;
    wordSpace.lastIndex = end;
    if (!wordSpace.exec(text)) break;
    cursor = wordSpace.lastIndex;
  }
  return text.slice(start, end);
}

function places(text: string, add: Add) {
  for (const match of text.matchAll(placeSubregion)) {
    if (!generic(match[1])) add("place", match.index, match[1], 68);
  }
  for (const match of [...text.matchAll(locality), ...text.matchAll(localityOfCommand)]) {
    let cursor = match.index + match[0].length;
    // Capitalized one-letter locality markers can also be initials in a
    // signature. Let an overlapping personal-name match take precedence.
    const priority = /^[МС]\./u.test(match[0]) ? 72 : 85;
    for (let i = 0; i < 96; i++) {
      const prefix = repeatMarker.exec(text.slice(cursor, cursor + 55))?.[0];
      if (prefix) cursor += prefix.length;
      const quote = firstQuote.exec(text.slice(cursor, cursor + 165));
      if (outskirts.test(text.slice(cursor, cursor + 48))) break;
      const abbreviation = /^(?:н\.?\s*п|[см]\.|смт|с[-‑]щ)/iu.test(prefix ?? match[0]);
      const value = quote?.[1] ?? plainName(text, cursor, "place", abbreviation);
      if (!value) break;
      add("place", cursor + (quote ? 1 : 0), value, i === 0 ? priority : 57);
      separation.lastIndex = cursor + (quote?.[0] ?? value).length;
      if (!separation.exec(text)) break;
      cursor = separation.lastIndex;
    }
  }
}

// In generated 3.3 each model after the first is separated by a
// semicolon. The word БпЛА belongs to the whole parenthesised list.
function aircraftLists(text: string, add: Add) {
  for (const block of text.matchAll(/\([ \u00a0\u202f]*Бп(?:ЛА|АК)[ \u00a0\u202f]+([^)\r\n\t]{1,2500})\)/giu)) {
    let offset = block.index + block[0].length - block[1].length - 1;
    for (const part of block[1].split(";")) {
      const beforeSerial = part.split(/(?:,|№|#|(?:серійн|бортов|заводськ)\p{L}+|[sс]\/[nн])/iu, 1)[0];
      const value = beforeSerial.trim();
      if (value && value.length <= 120 && plainName(value, 0, "aircraft") === value) {
        add("aircraft", offset + beforeSerial.indexOf(value), value, 86);
      }
      offset += part.length + 1;
    }
  }
}

const crewUnit = pattern("^(?:БпЛА )?" + unitNumber + "(?:" + short + "|" + echelon + ") ", "iu");
const pair = /(?:^|[^\p{L}])позиці(?:ю|я|ї|єю)\s+(?:старту\s+)?(?:БпАК|БпЛА)\s+[«“„"][^«»“”„"\r\n]{1,100}[»”“"]\s*[-–—]\s*$/iu;
const fromPosition = /(?:^|[^\p{L}])позиці(?:ю|я|ї|єю)\s+(?:старту\s+)?(?:БпАК|БпЛА)\s*$/iu;
const aircraftModel = pattern(left + "(?:(?:DJI )?(?:Mavic|Matrice|Мав[іи]к|Матр[іи]с)(?:[-\\x20]?\\d{1,3}[A-Za-zА-Яа-я]{0,3})?(?: (?:Pro|Enterprise|Thermal|Classic|Zoom|Dual|RTK|T|Т|Multispectral)){0,3}|(?:Autel )?Evo(?: (?:II|Max|Pro|4T|Dual|Enterprise|Plus|V[23]|Lite)){0,5}|DJI (?:Air|Mini|Avata|Phantom)(?: \\d+)?(?: Pro)?|Лелека[-\\x20]?100|Leleka[-\\x20]?100|PD[-\\x20]?2|FP[-\\x20]?[12]|RAM[-\\x20]?(?:II|2)|SHARK(?:[-\\x20]?[MDМД])?|Фурія|Вампір|Vampire)" + right);

function labels(text: string, add: Add) {
  for (const match of text.matchAll(labelled)) {
    const kind = labelKind(match[1]);
    let start = match.index + match[0].length;
    if (kind === "crew") start += crewUnit.exec(text.slice(start, start + 80))?.[0].length ?? 0;
    const quote = firstQuote.exec(text.slice(start, start + 165));
    if (quote) {
      const before = text.slice(Math.max(0, start - 140), start);
      const target = kind === "aircraft" && fromPosition.test(before) && !/^[ \u00a0\u202f]*[-–—][ \u00a0\u202f]*[«“„"]/u.test(text.slice(start + quote[0].length)) ? "position" : kind;
      add(target, start + 1, quote[1], 85);
      // In a list the label is often only present before the first name.
      let end = start + quote[0].length;
      for (;;) {
        separation.lastIndex = end;
        const separator = separation.exec(text)?.[0];
        if (!separator || /[;–—-]/u.test(separator)) break;
        const next = firstQuote.exec(text.slice(separation.lastIndex, separation.lastIndex + 165));
        if (!next) break;
        add(target, separation.lastIndex + 1, next[1], 83);
        end = separation.lastIndex + next[0].length;
      }
    } else {
      const explicitNumber = match[0].includes("№") ? /^\d{1,8}(?![\p{L}\p{N}])/u.exec(text.slice(start, start + 10))?.[0] : "";
      // After generic roles like «відділення» or «групи» one normally
      // encounters the duties or the function of the group, not a name.
      if (kind === "unit" && !explicitNumber && !unitCue.test(match[1]) && !/[:№]|назвою/iu.test(match[0])
        && !/(?:назва|найменування)\s+$/iu.test(text.slice(Math.max(0, match.index - 25), match.index))) continue;
      const value = explicitNumber || plainName(text, start, kind);
      if (value) add(kind, start, value, kind === "aircraft" ? 84 : 73);
    }
  }
  for (const match of text.matchAll(quoted)) {
    const before = text.slice(Math.max(0, match.index - 150), match.index);
    // The second item in «model» – «position» has no label of its own.
    // Quotation marks alone can enclose a heading, law or task description.
    if (pair.test(before)) add("position", match.index + 1, match[1], 84);
  }
  aircraftLists(text, add);
  for (const match of text.matchAll(aircraftModel)) add("aircraft", match.index, match[0], 84);
}

export function findTerms(input: string): Hit[] {
  if (!/\p{L}/u.test(input)) return [];
  // Strip formatting controls for matching, then map offsets back to the
  // source so a soft hyphen in a name is removed with the whole name.
  const removed: number[] = [];
  const text = input.replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu, (_, offset) => {
    removed.push(offset - removed.length);
    return "";
  });
  const result = new Map<string, Hit>();
  const add: Add = (kind, offset, value, priority) => {
    const start = offset + value.length - value.trimStart().length;
    const end = start + value.trim().length;
    if (start === end) return;
    const candidate = value.trim();
    if (/\{\{[^}]+\}\}/u.test(value) || blankValue.test(candidate)) return;
    if (kind === "unit" && !identifiesUnit.test(candidate) && unnamedUnit.test(candidate)) return;
    const key = start + ":" + end;
    if ((result.get(key)?.priority ?? 0) < priority) result.set(key, { kind, start, end, priority });
  };
  units(text, add);
  labels(text, add);
  // A printed act allows a free-form unit instead of an official abbreviation.
  const owner = /^Підрозділ\s+—\s+([^\n\t;]{1,160})$/iu.exec(text);
  if (owner) add("unit", owner[0].length - owner[1].length, owner[1], 95);
  places(text, add);
  const ordered = [...result.values()].sort((a, b) => a.start - b.start || b.end - a.end);
  // Do not seed global aliases from a trailing fragment ("РУБАК" in "1 РУБАК").
  let end = 0;
  const hits = ordered.filter((hit) => {
    if (hit.end <= end) return false;
    end = hit.end;
    return true;
  });
  if (removed.length) {
    let from = 0, to = 0;
    for (const hit of hits) {
      while (removed[from] <= hit.start) from++;
      while (removed[to] < hit.end) to++;
      hit.start += from;
      hit.end += to;
    }
  }
  return hits;
}
