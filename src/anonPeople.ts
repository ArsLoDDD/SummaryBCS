import type { Hit } from "./anonTypes";
import ranks from "./shared/bcs-ranks.json";

type Part = "surname" | "given" | "patronymic";
type Name = { surname: string; given?: string; patronymic?: string };
type Token = {
  start: number; end: number; raw: string; key: string;
  upper: boolean; capital: boolean; initial: boolean;
  given: boolean; patronymic: boolean; family: boolean; blocked: boolean;
};
type Match = { words: Token[]; roles: Part[]; form: Hit["form"] };

const normalize = (s: string) => s.normalize("NFC").replace(/[’‘ʼ`´]/gu, "'")
  .replace(/[‐‑‒–—―−]/gu, "-").replace(/[\u00ad\u200b-\u200d\ufeff]/gu, "").toUpperCase();
const words = (s: string) => normalize(s).trim().split(/\s+/u);

// A given name is a hint for determining the order in a signature. It is not
// required when a rank, patronymic, initials or layout identify the person.
const names = new Set<string>();
for (const name of words(`
  Адам Адріан Аліна Алла Альона Анастасія Ангеліна Андрій Анна Антон Антоніна Арсен Арсеній Артем Артур
  Богдан Богдана Борис Вадим Валентин Валентина Валерій Валерія Василь Віра Віктор Вікторія Віталій Віталіна
  В'ячеслав Влад Владислав Владислава Володимир Всеволод Гаврило Галина Геннадій Георгій Гліб Григорій
  Данило Данил Данііл Даніель Дарина Дар'я Денис Дмитро Дмитрій Дмитрий Євген Євгеній Євгенія Єгор Єлизавета
  Жанна Зоя Іван Іванна Ігор Ілля Ірина Інна Інеса Катерина Кирило Костянтин Крістіна Леонід Леся Лідія Лілія Лук'ян
  Любов Людмила Максим Марина Марія Мар'яна Марта Марко Микита Микола Михайло Надія Назар Наталія Наталя
  Ніна Оксана Олег Олексій Олександр Олександра Олена Ольга Орест Павло Петро Поліна Роман Ростислав
  Руслан Руслана Світлана Святослав Семен Сергій Сидір Софія Станіслав Степан Тарас Тетяна Тимофій Федір Христина
  Юлія Юрій Яна Ярина Ярослав Ярослава Олександер Александр Алексей Андрей Иван Михаил Николай Сергей Владимир
  Ігоря Ігорю Ігорем Ігореві Лева Федора Федору Федором Любові Петра
  Анатолій Борислав Веніамін Владлен Володислав Гордій Давид Дарій Захар Зорян Іларіон
  Лев Левко Лука Мирон Мирослав Назарій Остап Пилип Радомир Сава Самуїл Святополк Юхим Юліан Яків Ярема
  Агата Влада Ганна Дарія Діана Емілія Злата Ірма Лариса Маргарита Мар'ян Мирослава Олеся Орися Соломія Стефанія
`)) {
  names.add(name);
  const stem = name.slice(0, -1);
  for (const suffix of name.endsWith("А") ? ["И", "І", "У", "ОЮ"] : name.endsWith("Я") ? ["І", "Ї", "Ю", "ЄЮ"]
    : /[ЙЬ]$/u.test(name) ? ["Я", "Ю", "ЄМ", "ЕМ", "ЄВІ"] : ["А", "У", "ОМ", "ОВІ"]) {
    names.add((/[АЯЙЬО]$/u.test(name) ? stem : name) + suffix);
  }
}
const excluded = new Set(words(`
  DJI AUTEL ДРОН МОДЕЛЬ БЕЗПІЛОТНИК БРО ВІДП ВІДР ВЛК ЛІК ПТЗ СЕКТОР РВЗ СТАТУС ВІДПУСТКА ШПИТАЛЬ ВІДРЯДЖЕННЯ
  ВИКОНАВ ВИКОНАЛА ВИКОНАВЕЦЬ ВИК ОПРАЦЮВАВ РОЗРОБИВ НАДРУКУВАВ НАДРУКУВАЛА ДРУК ДРУКУВАВ ДРУКУВАЛА
  ПІДПИСАВ ПІДПИС ПІДПИСАНТ ЕЦП КЕП ПІБ ПРІЗВИЩЕ ІМ'Я ПО БАТЬКОВІ ПРІЗВИЩА ОСОБА ОСОБИ ЗВАННЯ ПОСАДА
  ПРІЗВИЩЕ ВІЙСЬКОВЕ ВІЙСЬКОВОГО ВІЙСЬКОВОЇ ВІЙСЬКОВОСЛУЖБОВЦІ ВІЙСЬКОВОСЛУЖБОВЕЦЬ ВІЙСЬКОВОСЛУЖБОВЦЯ
  КОМАНДИР КОМАНДИРА КОМАНДИРУ КОМАНДИРОМ КОМАНДИРАМ НАЧАЛЬНИК НАЧАЛЬНИКА НАЧАЛЬНИКУ ЗАСТУПНИК ЗАСТУПНИКА
  КОМАНДУВАЧ КОМАНДУВАЧА НАЧ ШТАБ ШТАБУ ШТАБОМ ГРУПА ГРУПИ ГРУПІ РОТА РОТИ РОТІ ВЗВОД ВЗВОДУ БАТАЛЬЙОН
  БАТАЛЬЙОНУ БРИГАДИ БРИГАДА ПОЛК ПОЛКУ ВІДДІЛЕННЯ ВІДДІЛУ ЧАСТИНА ЧАСТИНИ ЧАСТИНІ УПРАВЛІННЯ
  ПІДРОЗДІЛ ПІДРОЗДІЛУ ПІДРОЗДІЛІВ ПЕРСОНАЛУ АДМІНІСТРАТИВНОЇ БЕЗПЕКИ ЗАБЕЗПЕЧЕННЯ СЛУЖБИ СЛУЖБА МЕДИЧНОЇ КАПЕЛАНСЬКОЇ ЗАПАСУ ВІДСТАВЦІ РОЗВІДКИ ЗВ'ЯЗКУ ПЕРЕКЛАДАЧ ТЕХНІК ВОДІЙ
  ДІЛОВОД СТРІЛЕЦЬ БОЄЦЬ МЕДИК ІНСТРУКТОР ІНЖЕНЕР ОПЕРАТОР ПІЛОТ ІНСПЕКТОР ОФІЦЕР ПОМІЧНИК ЧЕРГОВИЙ
  СТАРШИЙ СТАРШОГО МОЛОДШИЙ МОЛОДШОГО ГОЛОВНИЙ ГОЛОВНОГО СТ МОЛ МЛ ВО ТВО ТВП ТИМЧАСОВО ОЗНАЙОМЛЕНИЙ
  АРМ РМ ПК НОМЕР ПРИМ ПРИМІРНИК ДСК ТЕЛ ТЕЛЕФОН МОБ КОНТАКТ ФАКС АДРЕСА ПОШТА КАРТА ДАТА РОКУ ГОД ХВ
  ДЛЯ ТА ІЗ ДО НА ЗА ПІД ПІСЛЯ ПЕРЕД АБО ЧЕРЕЗ ПІДСТАВІ ВІД ЗГІДНО ДНЯ ПРО ДОПОВІДАЮ НАКАЗУЮ
  НАКАЗ НАКАЗУ РОЗПОРЯДЖЕННЯ РОЗПОРЯДЖЕННЯМ ДОНЕСЕННЯ ПІДСУМКОВЕ БОЙОВЕ БОЙОВИЙ БОЙОВИХ БОЙОВОГО ЖУРНАЛ
  ДІЙ БЧС БР ПБД ЖБД БПЛА БПАК БПС РУБАК КСП ПУ ЗСУ ЗС ЗБРОЙНІ ЗБРОЙНИХ СИЛИ СИЛ УКРАЇНИ УКРАЇНА
  ОБОРОНИ ОБОРОНА ТЕРИТОРІАЛЬНОЇ РАЙОН РАЙОНІ РАЙОНУ РАЙОНАХ ОБЛАСТІ ОБЛАСТЬ НП МІСТО МІСТА СЕЛО СЕЛА
  ПОЗИЦІЯ ПОЗИЦІЇ ПОЗИЦІЮ СТАРТУ СТАРТОВОЇ ЕКІПАЖ ЕКІПАЖУ ЕКІПАЖЕМ ЕКІПАЖІ СКЛАДІ СКЛАД СКЛАДУ ПОЗИВНИЙ
  ББПАК РБПАК ББПС РБПС БЕЗПІЛОТНИХ АВІАЦІЙНИХ КОМПЛЕКСІВ СИСТЕМ ПОВІТРЯНИХ ПОВІТРЯНОЇ
  ВИКОНУЄ ВИКОНУЮТЬ ПРИБУВ ПРИСТУПИВ ВИБУВ ЗАСТУПИВ ПЕРЕБУВАЄ ЗАВЕРШИВ ЗАМІНА ЗАЛУЧЕНІ СКЛАВ СКЛАДЕНО
  СІЧЕНЬ ЛЮТИЙ БЕРЕЗЕНЬ КВІТЕНЬ ТРАВЕНЬ ЧЕРВЕНЬ ЛИПЕНЬ СЕРПЕНЬ ВЕРЕСЕНЬ ЖОВТЕНЬ ЛИСТОПАД ГРУДЕНЬ
  СТАРША ЧЕРГОВА БОЙОВА ГОЛОВА ШТАБОВА ПРАВОВА ОСНОВА ДОБОВА ОПЕРАТИВНА ПОСАДОВА ВІЙСЬКОВА
  ВІДДІЛ ЗМІНА ЗМІНИ ПОМІЧНИКА ЗАСТУПНИКУ КЕРІВНИК РОЗРАХУНКУ РОЗРАХУНОК НАВІДНИК МЕХАНІК ВОДІЙ-МЕХАНІК
  ПРОВЕСТИ ЗАБЕЗПЕЧИТИ ПЕРЕВІРИТИ ПРОДОВЖИТИ ВИКОНАТИ ВИКОНУВАТИ ЗАСТУПИТИ ДОПОВІСТИ НЕСТИ ЗДІЙСНИТИ
  ЗДІЙСНЮЄ ПОВИНЕН ПОВИННА ЗОБОВ'ЯЗАНИЙ ВІДПОВІДАЛЬНИЙ ПРИЗНАЧЕНИЙ НАКАЗАНО ЗАЛУЧЕНИЙ ОТРИМАВ
  СЛУЖБОВА ОБЛІКОВА УЧБОВА НАВЧАЛЬНА СКЛАДОВА РОЗДІЛ ЗВ'ЯЗОК РАДІОЗВ'ЯЗКУ ОБЛІКУ ДОКУМЕНТ ЗАСОБІВ ЗАСОБИ
  ЧЕРГУВАННЯ ОХОРОНА ОХОРОНИ ЗАХИСТУ СТАНОМ БОЙОВОЇ СТАРШОМУ СТАРШИМ НАСТУПНИМ ВИМОГИ ПОРЯДОК ПІДТРИМКИ
  СМУГА СМУЗІ СМУГИ ПУНКТ ПУНКТІВ ЗАВДАННЯ ЗАВДАНЬ ХІД ВИКОНАННЯ ВТРАТИ БЕЗ ЗМІН НЕ ВІДСУТНІ
  СНАЙПЕР САПЕР КУЛЕМЕТНИК ГРАНАТОМЕТНИК РАДИСТ
  ТИМЧАСОВИЙ ОДИН ОДНУ ОДНОМУ ДВА ДВОХ ТРИ ТРЬОХ ПРИМІРНИКАХ ЗВІТ ЗВІТНІСТЬ НОРМАТИВИ ДОПОВІДЬ
`));
for (const rank of Object.values(ranks).flat()) {
  for (const part of words(rank.replace(/\./gu, ""))) excluded.add(part);
}
// A duty title can introduce ordinary instructions. Only an actual rank
// or an attribution label supplies extra evidence for a single surname.
const rank = /^(?:(?:СОЛДАТ|МАТРОС|РЕКРУТ|МІЧМАН|ПРАПОРЩИК|(?:[А-ЯІЇЄҐ]+-)?(?:СЕРЖАНТ|ЛЕЙТЕНАНТ|МАЙОР|ПОЛКОВНИК|АДМІРАЛ)|КАПІТАН|ПІДПОЛКОВНИК|ГЕНЕРАЛ)(?:А|Я|ЕВІ|ОВІ|У|Ю|ОМ|ЕМ)?|СТАРШИН[АИІУ]|РЯДОВ(?:ИЙ|ОГО|ОМУ)|СОЛД?|СЕРЖ|КАП|ПІДПОЛК|Л-Т|ЛЕЙТ)$/u;
const role = /^(?:(?:КОМАНДИР|НАЧАЛЬНИК|ВІЙСЬКОВОСЛУЖБОВЕЦЬ|ВІЙСЬКОВОСЛУЖБОВЦ|ОФІЦЕР)(?:А|Я|ЕВІ|ОВІ|У|Ю|ОМ|ЕМ)?|СТАТТІ|РАНГУ|ЮСТИЦІЇ|СЛУЖБИ|ДІЛОВОД|ВОДІЙ|СТРІЛЕЦЬ|ОПЕРАТОР|ЧЕРГОВИЙ)$/u;
const attribution = /^(?:НАДРУКОВАНО|ПІДПИСАНО|ПІДПИСАЛА|ПІДГОТУВАВ|ПІДГОТУВАЛА|РОЗРОБНИК|ПЕРЕВІРИВ|ПЕРЕВІРИЛА|ВИКОНАВЕЦЬ|ВИКОНАВЦЯ|ВИК|ВИКОНАВ|ВИКОНАЛА|ОПРАЦЮВАВ|РОЗРОБИВ|ДРУКУВАВ|ДРУКУВАЛА|НАДРУКУВАВ|НАДРУКУВАЛА|ПІДПИСАВ|ПІДПИС|ПІДПИСАНТ|АВТОР|ОЗНАЙОМЛЕНИЙ|ОЗНАЙОМЛЕНА|ПРІЗВИЩЕ|ПІБ|КОНТАКТ)$/u;
const patronymic = /(?:[А-ЯІЇЄҐ][ИІ]Ч(?:А|У|ЕВІ|ЕМ|ОМ)?|(?:[ІЇОЕЄ]ВН|[ИІ]ЧН)[АИІУ]|(?:[ІЇОЕЄ]ВН|[ИІ]ЧН)ОЮ|ОГЛИ|КИЗИ)$/u;
// Short endings such as -ова, -ську, -ку, -ян or -ук are shared by
// ordinary adjectives and nouns. Never infer a standalone person from them.
const surname = /(?:ЕНК[ОАУ]|ЕНКОМ|ЕНКОВІ|[ЧЩН][УЮ]К[АУ]?|ІШИН|CHUK|ENKO)(?:-\d+)?$/u;
const compoundRole = /^(?:СТРІЛЕЦЬ|ОПЕРАТОР|ВОДІЙ|ІНСТРУКТОР|ПІЛОТ|МЕХАНІК|ТЕХНІК|ЛІКАР|КОМАНДИР|НАВІДНИК)-/u;

function tokens(text: string): Token[] {
  const out: Token[] = [];
  for (const match of text.matchAll(/\p{L}[\p{L}\p{M}\d\u00ad\u200b-\u200d\ufeff]*(?:['’‘`´‐‑‒-]\p{L}[\p{L}\p{M}\d\u00ad\u200b-\u200d\ufeff]*|[-‐‑]\d+)*/gu)) {
    const raw = match[0], key = normalize(raw);
    const initial = key.length === 1;
    const capital = /^\p{Lu}/u.test(raw);
    const upper = capital && !/\p{Ll}/u.test(raw);
    out.push({
      start: match.index, end: match.index + raw.length, raw, key, upper, capital, initial,
      given: names.has(key) || (key.includes("-") && key.split("-").every((s) => names.has(s))),
      patronymic: key.length >= 5 && patronymic.test(key), family: surname.test(key),
      blocked: key.length > 90 || excluded.has(key) || rank.test(key) || role.test(key) || attribution.test(key) || compoundRole.test(key),
    });
  }
  return out;
}

function asName(match: Match): Name {
  const name: Name = { surname: "" };
  match.words.forEach((word, i) => { name[match.roles[i]] = word.raw; });
  return name;
}

// Fold common declensions only when supported by an unambiguous ending.
// A different given name must still be checked by the batch alias resolver.
function familyKey(name: Name): string {
  const key = normalize(name.surname);
  if (/(?:СЬК|ЦЬК)(?:ОГО|ОМУ|ИМ)$/u.test(key)) return key.replace(/(?:ОГО|ОМУ|ИМ)$/u, "ИЙ");
  if (/(?:СЬК|ЦЬК)(?:ОЇ|ІЙ|У|ОЮ)$/u.test(key)) return key.replace(/(?:ОЇ|ІЙ|У|ОЮ)$/u, "А");
  return key.replace(/ЕНК(?:А|У|ОМ|ОВІ)$/u, "ЕНКО").replace(/([УЮ]К|ИЧ|МЕЛЬНИК)(?:А|У|ОМ|ОВІ)$/u, "$1")
    .replace(/(КОВАЛ|БОНДАР)Я$/u, (_, s) => s === "КОВАЛ" ? s + "Ь" : s);
}

type Link = "plain" | "comma" | "none";
function link(text: string, a: Token, b: Token): Link {
  if (b.start - a.end > 64) return "none";
  const gap = text.slice(a.end, b.start);
  if (/^\s*,\s*$/u.test(gap)) return "comma";
  if (/^\s+$/u.test(gap) || (a.initial && /^\.\s*$/u.test(gap))) return "plain";
  return "none";
}

function matchAt(text: string, list: Token[], i: number): Match | undefined {
  const a = list[i], prev = list[i - 1];
  if (a.blocked || (a.initial && !a.upper)) return;
  const prefix = prev && a.start - prev.end < 80 && /^[\s.,_:–—-]*$/u.test(text.slice(prev.end, a.start));
  const cue = prefix && (rank.test(prev.key) || attribution.test(prev.key));
  const next = list[i + 1];
  const ab = next && !next.blocked ? link(text, a, next) : "none";
  const b = ab !== "none" ? next : undefined;
  const third = list[i + 2];
  const bc = b && third && !third.blocked ? link(text, b, third) : "none";
  const c = bc !== "none" ? third : undefined;
  const isName = (t: Token) => !t.initial && (t.capital || t.given || t.patronymic || t.family);
  const isInitial = (t: Token) => t.initial && t.upper;
  const found = (form: Hit["form"], ...roles: Part[]): Match => ({ words: list.slice(i, i + roles.length), roles, form });

  if (a.initial) {
    if (!b || ab !== "plain") return;
    if (isInitial(b) && c && isName(c) && bc === "plain" && (text[a.end] === "." || text[b.end] === "." || cue || c.family))
      return found("initials", "given", "patronymic", "surname");
    // A leading І. or I. often numbers a section, not a person's first name.
    const heading = !cue && !b.family && /^[ІIVX]$/u.test(a.key) && (!prev || /[\n\r]/u.test(text.slice(prev.end, a.start)))
      && third && link(text, b, third) === "plain";
    if (!heading && isName(b) && text[a.end] === ".") return found("initials", "given", "surname");
    return;
  }
  if (b && isInitial(b) && isName(a)) {
    if (c && isName(c) && a.given && bc === "plain") return found("full", "given", "patronymic", "surname");
    if (c && isInitial(c) && bc === "plain" && (text[b.end] === "." || text[c.end] === "." || cue || a.family))
      return found("initials", "surname", "given", "patronymic");
    if (text[b.end] === ".") return found("initials", "surname", "given");
  }
  if (b && !b.initial && isName(b)) {
    if (c && isInitial(c) && b.given && text[c.end] === ".") return found("full", "surname", "given", "patronymic");
    if (c && !c.initial) {
      // Ukrainian adjectives also end in -ична / -ічна. Require independent
      // evidence of a name before treating such words as patronymics.
      if (c.patronymic && bc === "plain" && (isName(a) || (cue && b.given))
        && (a.family || b.given || !/[ИІ]ЧН/u.test(c.key))) return found("full", "surname", "given", "patronymic");
      if (b.patronymic && ab === "plain" && isName(a) && isName(c) && (a.given || c.family || !/[ИІ]ЧН/u.test(b.key)))
        return found("full", "given", "patronymic", "surname");
    }
    if (c?.given && !b.given && list[i + 3]?.patronymic && link(text, c, list[i + 3]) === "plain") return;
    // A role in the preceding cell must not consume the given name and
    // leave the surname visible in a two-word signature in the next cell.
    if (b.given && c?.upper && !c.initial && bc === "plain" && /[\t\n]/u.test(text.slice(a.end, b.start))
      && !/[\t\n]/u.test(text.slice(b.end, c.start))) return;
    if (ab === "plain" && isName(a)) {
      if (b.given && !a.given) return found("signature", "surname", "given");
      if (a.given && (!b.given || b.upper)) return found("signature", "given", "surname");
      if (cue && a.upper !== b.upper && a.capital && b.capital) return a.upper
        ? found("signature", "surname", "given") : found("signature", "given", "surname");
      if (a.capital && b.capital && (a.family || b.family)) return b.family && !a.family
        ? found("signature", "given", "surname") : found("signature", "surname", "given");
    }
  }
  if (a.family && a.capital && !a.given && a.key.length >= 5) return found("surname", "surname");
  if (!prefix || !a.capital || a.given) return;
  const isolated = !next || /[.,:;()\r\n\t–—]/u.test(text.slice(a.end, next.start));
  const labelled = /[:_\t]/u.test(text.slice(prev.end, a.start));
  if (isolated && (cue || (labelled && role.test(prev.key) && a.upper))) return found("surname", "surname");
}

function* matches(text: string) {
  const list = tokens(text);
  for (let i = 0; i < list.length;) {
    if (list[i].key === "П" && list[i + 1]?.key === "І" && list[i + 2]?.key === "Б"
      && /^П\.\s*І\.\s*Б$/iu.test(text.slice(list[i].start, list[i + 2].end))) { i += 3; continue; }
    const match = matchAt(text, list, i);
    if (!match) { i++; continue; }
    yield match;
    i += match.words.length;
  }
}

export function personParts(text: string): Name {
  const first = matches(text).next().value;
  return first ? asName(first) : { surname: tokens(text).find((t) => !t.blocked && !t.initial)?.raw ?? text.trim() };
}

export function personKey(text: string): string {
  return familyKey(personParts(text));
}

export function findPeople(text: string): Hit[] {
  const hits: Hit[] = [];
  for (const match of matches(text)) {
    const key = familyKey(asName(match));
    const first = match.words[0], last = match.words.at(-1)!;
    const end = last.initial && text[last.end] === "." ? last.end + 1 : last.end;
    if (text.slice(first.start, end).includes("\t")) {
      match.words.forEach((word, i) => hits.push({
        kind: "person", key, start: word.start, end: word.initial && text[word.end] === "." ? word.end + 1 : word.end,
        form: match.roles[i], fullName: text.slice(first.start, end).replace(/\t/gu, " "),
      }));
    } else hits.push({ start: first.start, end, kind: "person", key, form: match.form });
  }
  return hits;
}
