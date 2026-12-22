import { describe, expect, it } from "vitest";
import journal from "./journalHeadings.json";
import template from "./pbdTemplate.json";
import { findPeople, personKey, personParts } from "./anonPeople";

function spans(text: string) {
  return findPeople(text).map((hit) => text.slice(hit.start, hit.end));
}

describe("local Ukrainian name detection", () => {
  it.each([
    ["Старший солдат ", "ПРИКЛАДЕНКО Андрій Орестович", "ПРИКЛАДЕНКО"],
    ["Ознайомлений: ", "ПРИКЛАДЕНКО АНДРІЙ ОРЕСТОВИЧ", "ПРИКЛАДЕНКО"],
    ["майор медичної служби ", "Прикладенко Андрій Орестович", "ПРИКЛАДЕНКО"],
    ["-ст. л-т ", "Андрій Орестович Прикладенко", "ПРИКЛАДЕНКО"],
    ["🎓 Підпис: ", "Андрій О. ПРИКЛАДЕНКО", "ПРИКЛАДЕНКО"],
    ["Виконавець: ", "ПРИКЛАДЕНКО Андрій О.", "ПРИКЛАДЕНКО"],
    ["лейтенанта ", "ПРИКЛАДЕНКА Андрія Орестовича", "ПРИКЛАДЕНКО"],
    ["капітану ", "Андрію Орестовичу ПРИКЛАДЕНКУ", "ПРИКЛАДЕНКО"],
    ["Молодшому сержанту ", "Андрію Орестовичу ПРИКЛАДЕНКОВІ", "ПРИКЛАДЕНКО"],
    ["", "Прикладенко, Андрій Орестович", "ПРИКЛАДЕНКО"],
    ["", "ОЛЕКСАНДРА ВІКТОРІВНА РЯДКОВА", "РЯДКОВА"],
    ["Підписала ", "СЛОВ’ЯНЕНКО‑МАКЕТ Мар’яна Ігорівна", "СЛОВ'ЯНЕНКО-МАКЕТ"],
    ["", "Словʼяненко-Макет Мар'яна Ігорівна", "СЛОВ'ЯНЕНКО-МАКЕТ"],
    ["", "Олена-Марія Іллівна ЗРАЗКІВСЬКА", "ЗРАЗКІВСЬКА"],
    ["", "УСІЧЕНКО Ілля Ілліч", "УСІЧЕНКО"],
    ["", "прикладенко андрій орестович", "ПРИКЛАДЕНКО"],
    ["Керівник групи зв’язку майор ", "ЗРАЗОК-17 Андрій Тестович", "ЗРАЗОК-17"],
    ["Старший солдат водій-механік ", "МАКЕТ-101 Ігор Вікторович", "МАКЕТ-101"],
  ])("extracts the entire body name from %s%s", (prefix, text, key) => {
    const line = prefix + text + " — з 12:30 по 13:10.";
    expect(findPeople(line)).toEqual([{ kind: "person", form: "full", start: prefix.length, end: prefix.length + text.length, key }]);
    expect(personKey(text)).toBe(key);
    expect(personKey(line)).toBe(key);
  });

  it.each([
    ["Виконав і надрукував: ", "Андрій ПРИКЛАДЕНКО"],
    ["Надрукувала ", "ОЛЕНА ПРИКЛАДЕНКО"],
    ["Підпис: ", "ПРИКЛАДЕНКО Олена"],
    ["Вик. ", "Прикладенко Андрій"],
    ["майор\t", "Андрій Прикладенко"],
    ["Підготувала: ", "Олена\u00a0ПРИКЛАДЕНКО"],
    ["", "Андрій\u202fПРИКЛАДЕНКО"],
    ["", "ПРИКЛАДЕНКО Андрій"],
  ])("links signatures with or without labels in %s%s", (prefix, value) => {
    const row = prefix + value + ", тел. 0000000000, АРМ № 0000";
    expect(spans(row)).toEqual([value]);
    expect(findPeople(row)[0]).toMatchObject({ key: "ПРИКЛАДЕНКО", form: "signature" });
  });

  it.each(["І.П. ЗРАЗКІВСЬКИЙ", "І. П. Зразківський", "Зразківський І.П.", "ЗРАЗКІВСЬКИЙ І. П.",
    "ЗРАЗКІВСЬКИЙ, І.П.", "Зразківський І П", "І.ЗРАЗКІВСЬКИЙ", "ЗРАЗКІВСЬКИЙ І.", "І. Зразківський"])(
    "links initials in %s", (value) => {
      const row = "Вик.: " + value + ";";
      expect(spans(row)).toEqual([value]);
      expect(findPeople(row)[0]).toMatchObject({ form: "initials", key: "ЗРАЗКІВСЬКИЙ" });
    });

  it("preserves original tokens for resolving namesakes and handles multiple contacts", () => {
    expect(personParts("О.І. Зразківський")).toEqual({ surname: "Зразківський", given: "О", patronymic: "І" });
    expect(personParts("Прикладенко Софія Вікторівна")).toEqual({ surname: "Прикладенко", given: "Софія", patronymic: "Вікторівна" });
    const text = "П.І.Б. ПРИКЛАДЕНКО О.І., В.І. МАКЕТНИЙ, солдат СХЕМЕНКО Роман Юрійович (1 РУБАК).";
    expect(spans(text)).toEqual(["ПРИКЛАДЕНКО О.І.", "В.І. МАКЕТНИЙ", "СХЕМЕНКО Роман Юрійович"]);
  });

  it("picks up surnames without forenames after ranks and contact labels", () => {
    const line = "майор ЗРАЗОК; Підготував: Контрольний; Вик.: МАКЕТ; Друкувала Модельна.";
    expect(spans(line)).toEqual(["ЗРАЗОК", "Контрольний", "МАКЕТ", "Модельна"]);
    expect(findPeople(line).every((item) => item.form === "surname")).toBe(true);
  });

  it("preserves spreadsheet columns while associating the parts of a name", () => {
    const row = "24\tсолдат\tПРИКЛАДЕНКО\tАндрій\tОрестович\tЛІК";
    expect(spans(row)).toEqual(["ПРИКЛАДЕНКО", "Андрій", "Орестович"]);
    expect(findPeople(row).map((hit) => hit.key)).toEqual(Array(3).fill("ПРИКЛАДЕНКО"));
    expect(findPeople(row).map((hit) => hit.form)).toEqual(["surname", "given", "patronymic"]);
    const split = "1\tРЯДОК-005\tОлена\tОрестівна\tВІДП";
    expect(spans(split)).toEqual(["РЯДОК-005", "Олена", "Орестівна"]);
    expect(findPeople(split).every((hit) => hit.key === "РЯДОК-005" && hit.fullName === "РЯДОК-005 Олена Орестівна")).toBe(true);
  });

  it("leaves all default PBD paragraphs and journal headings intact regardless of capitalization", () => {
    for (const text of [...template.paragraphs, ...journal.flatMap((row) => [row.title, row.defaultText ?? ""])]) {
      for (const line of [text, text.toUpperCase(), text.replace(/(^|\s)\p{Ll}/gu, (s) => s.toUpperCase())]) {
        expect(spans(line), line).toEqual([]);
      }
    }
  });

  it("does not treat ordinary instructions, communication terms or role labels as people", () => {
    for (const line of [
      "Зв’язку", "Організація ЗВʼЯЗКУ", "Начальник ЗВ'ЯЗКУ", "Оператор засобів радіозв’язку",
      "Підтримувати постійну готовність до перевірки стану зв’язку.", "Група Підтримки Зв'язку",
      "Службова Записка", "Порядок Роботи", "Увага Річна Перевірка", "Розділ ПІДГОТОВКА",
      "І. Загальні положення", "I. РОЗПОДІЛ ОБОВ’ЯЗКІВ", "V. Збір даних",
      "Продовжити ПЕРЕВІРКУ СКЛАДУ", "ОБЛІКОВА КАРТКА ВІЙСЬКОВОСЛУЖБОВЦЯ", "Керівник Робочої Групи",
      "Військовослужбовцю виконати поставлені завдання", "Надруковано один примірник", "Підготував звіт.",
      "Черговий повинен перевірити зв’язок", "Оператор наземного пункту", "Водій чергової зміни",
      "Сержант проводить заняття", "Старший солдат Водій-механік", "Старший солдат стрілець-снайпер",
      "Солдат виконав нормативи.", "Солдат надає допомогу.", "Сержант заступає на пост.",
      "Офіцер морально-психологічного забезпечення", "Командир запасного розрахунку", "Начальник інженерної служби",
    ]) {
      expect(spans(line), line).toEqual([]);
      expect(spans(line.toUpperCase()), line).toEqual([]);
    }
  });

  it("ignores template headings, ranks, and ordinary uppercase document fields", () => {
    for (const line of ["ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ", "Для службового користування",
      "Командиру 1 РУБАК", "ЗБРОЙНІ СИЛИ УКРАЇНИ", "Начальник штабу батальйону", "Підпис, військове звання, ПІБ",
      "Начальник служби безпеки України", "Начальник адміністративної групи", "Надруковано у двох примірниках",
      "Прізвище\tІм’я\tПо батькові", "АРМ № 0000", "ст. лейтенант", "ОЗНАЙОМЛЕНИЙ", "Зміни в складі та положенні:"]) {
      expect(spans(line)).toEqual([]);
    }
  });
});
