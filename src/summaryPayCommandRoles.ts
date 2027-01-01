function words(text: string) {
  return text.toLocaleLowerCase("uk-UA").replace(/[’ʼ'`]/gu, "")
    .replace(/(\d)[-‐‑–]?(?:а|я|ї|ої|й|го)(?=\s)/gu, "$1")
    .replace(/[^\p{L}\d]+/gu, " ").trim();
}

const staff = /^(?:штаб|(?:штаб )?(?:група|гр) (?:персоналу|розвідки|звязку|планування|логістики)(?: штабу)?)(?: батальйону)?$/u;
const control = /(?:^| )(?:пу|пункту? управління)(?: |$)/u;
const management = /^(?:управління(?: батальйон[уа])?|батальйон)$/u;
const medical = /^(?:медпункт|медичний пункт)$/u;

const platoons = [
  { name: "взводу охорони", pattern: /^(?:во|взвод[ау]? охорони)(?: |$)/u },
  { name: "інженерно-саперного взводу", pattern: /^(?:ісв|інженерно саперн(?:ий|ого) взвод[ау]?)(?: |$)/u },
  { name: "взводу зв’язку", pattern: /^(?:вз|взвод[ау]? звязку)(?: |$)/u },
  { name: "взводу технічного забезпечення", pattern: /^(?:втз|взвод[ау]? технічного забезпечення)(?: |$)/u },
  { name: "взводу матеріального забезпечення", pattern: /^(?:вмз|взвод[ау]? матеріального забезпечення)(?: |$)/u },
  { name: "взводу матеріально-технічного забезпечення", pattern: /^(?:в?мтз|взвод[ау]? (?:мтз|матеріально технічного забезпечення))(?: |$)/u },
];

function company(name: string) {
  const numbered = name.replace(/^перш(?:а|ої) /u, "1 ").replace(/^друг(?:а|ої) /u, "2 ").replace(/^трет(?:я|ьої) /u, "3 ");
  const match = /^(?:(\d+) *)?(рот[аи]|рубак|рбпс|рбпак|р)(?: *(\d+|[а-яіїєґ]))?(?: |$)/u.exec(numbered);
  if (!match) return;
  const number = match[1] || match[3];
  const title = /^(?:рот[аи]|р)$/u.test(match[2]) ? "роти" : match[2].toLocaleUpperCase("uk-UA");
  if (number && !/^\d/u.test(number)) return { number, title: title + " " + number.toLocaleUpperCase("uk-UA") };
  return { number, title: number ? number + " " + title : title };
}

function role(key: string, title: string, head = false) {
  const position = (head ? "Начальник " : "Командир ") + title;
  const actingPosition = (head ? "ТВО начальника " : "ТВО командира ") + title;
  return { key, position, actingPosition };
}

export function payCommandRole(unit: string) {
  const name = words(unit);
  if (!unit.trim() || management.test(name)) return role("", "батальйону");
  // A named group inside the command post belongs to the entire post.
  if (control.test(name)) return role("Пункт управління", "пункту управління");
  if (staff.test(name)) return role("Штаб", "штабу", true);
  if (medical.test(name)) return role(unit, "медичного пункту", true);
  const platoon = platoons.find(({ pattern }) => pattern.test(name));
  return role(unit, platoon?.name ?? company(name)?.title ?? "підрозділу");
}

// Match the office itself, never a reference to it in "заступник командира".
// An explicit acting appointment can follow the person's permanent position.
const acting = /(?:^| )(?:т ?в ?о|в о|(?:тимчасово )?викону(?:є|ючий|вач) обовязки) (?=(?:командир|начальник)а? )/u;
const actingSuffix = / (?:т ?в ?о|в о)$/u;

export function payCommandKind(unit: string, position: string): "commander" | "acting" | undefined {
  const text = words(position);
  const appointment = acting.exec(text);
  const office = appointment ? text.slice(appointment.index + appointment[0].length) : text.replace(actingSuffix, "");
  const match = /^(командир|начальник)(а?) (.+)$/u.exec(office);
  if (!match || (match[2] && !appointment)) return;
  const kind = appointment || office !== text ? "acting" : "commander";
  const head = match[1] === "начальник";
  const title = match[3];
  const name = words(unit);
  if (!unit.trim() || management.test(name)) {
    if (!head && /^(?:\d+ )?(?:батальйон[уа]|ббпс)(?: |$)/u.test(title)) return kind;
  } else if (control.test(name)) {
    if (/^(?:пу|пункту управління)(?: |$)/u.test(title)) return kind;
  } else if (staff.test(name)) {
    if (head && /^штабу(?:$| (?:(?:\d+ )?(?:батальйон[уа]|ббпс)|перший|першого|заступника?)(?: |$))/u.test(title)) return kind;
  } else if (medical.test(name)) {
    if (/^(?:медичного пункту|медпункту)(?: |$)/u.test(title)) return kind;
  } else if (!head) {
    const platoon = platoons.find(({ pattern }) => pattern.test(name));
    if (platoon && (platoon.pattern.test(title) || title === "взводу")) return kind;
    const expected = company(name);
    const actual = company(title);
    if (expected && actual && (!actual.number || actual.number === expected.number)) return kind;
  }
}
