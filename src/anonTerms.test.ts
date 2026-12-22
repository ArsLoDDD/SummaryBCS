import { describe, expect, it } from "vitest";
import { findTerms } from "./anonTerms";
import headings from "./journalHeadings.json";
import report from "./pbdTemplate.json";
import order from "../src-tauri/blank_form.rs?raw";

function identified(text: string) {
  return findTerms(text).map(({ start, end, kind }) => [kind, text.slice(start, end)]);
}

describe("українські назви у копіях документів", () => {
  it("keeps the roles and separates both units and the locality in a report header", () => {
    const text = "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ №0001 КОМАНДИРА 7 БАТАЛЬЙОНУ БЕЗПІЛОТНИХ СИСТЕМ "
      + "999 ОКРЕМОГО ПОЛКУ БЕЗПІЛОТНИХ СИСТЕМ, КСП – Макетове Поле, 18:00 01.01.2020.";
    expect(identified(text)).toEqual([
      ["unit", "7 БАТАЛЬЙОНУ БЕЗПІЛОТНИХ СИСТЕМ"], ["unit", "999 ОКРЕМОГО ПОЛКУ БЕЗПІЛОТНИХ СИСТЕМ"],
      ["place", "Макетове Поле"],
    ]);
  });

  it("covers abbreviations, mixed case, numeric prefixes, full unit codes and command signatures", () => {
    const units = ["1 РУБАК", "2 ББпАК", "999 ОМБр", "999 обр ТрО", "1 мб", "888 ОАеМБр", "999 ОПБпС", "7 АК", "5 рубак", "999 ОБрТрО", "1-го РУБАК"];
    expect(identified(units.join(" "))).toEqual(units.map((value) => ["unit", value]));
    expect(identified("Військова частина А0000, в/ч А 0001, В/Ч № 0002")).toEqual([
      ["unit", "А0000"], ["unit", "А 0001"], ["unit", "0002"],
    ]);
    expect(identified("Командир першої роти ударних безпілотних авіаційних комплексів "
      + "другого батальйону безпілотних систем 999-ї окремої бригади ім. Гетьмана Петра Пробного"))
      .toEqual([["unit", "першої роти ударних безпілотних авіаційних комплексів"],
        ["unit", "другого батальйону безпілотних систем"], ["unit", "999-ї окремої бригади ім. Гетьмана Петра Пробного"]]);
  });

  it("distinguishes aircraft and positions in 2.2 and a single quoted start position in a task", () => {
    expect(identified("стартову позицію БпАК «Модель-4» – «ПРИКЛАД» (37U BR 00000 00000) в районі Зразкове;"))
      .toEqual([["aircraft", "Модель-4"], ["position", "ПРИКЛАД"], ["place", "Зразкове"]]);
    expect(identified("з позиції старту БпЛА «ЗНАК» на КСП «Пункт 44» та з позиції ЗРАЗОК 4"))
      .toEqual([["position", "ЗНАК"], ["position", "Пункт 44"], ["position", "ЗРАЗОК 4"]]);
  });

  it("recognizes the generated crew and each model in section 3.3 before its serial", () => {
    const text = "Із стартової позиції «ПРИКЛАД» (тест) в районі Засніжена Долина екіпажем 1 РУБАК «Маркер» "
      + "(БпЛА Макет-21, серійний № ХХ00; Апробація-8, серійний № ХХ01; Новий Зразок) виконується завдання.";
    expect(identified(text)).toEqual([
      ["position", "ПРИКЛАД"], ["place", "Засніжена Долина"], ["unit", "1 РУБАК"], ["crew", "Маркер"],
      ["aircraft", "Макет-21"], ["aircraft", "Апробація-8"], ["aircraft", "Новий Зразок"],
    ]);
  });

  it("matches unquoted models and common aircraft aliases", () => {
    const models = ["DJI Mavic 3T", "Autel EVO Max 4T", "Matrice 30T", "SHARK-M", "Лелека-100", "DJI Mini 4 Pro", "Mavic-3T"];
    expect(identified(models.join("; "))).toEqual(models.map((value) => ["aircraft", value]));
  });

  it("uses the label that precedes a list, a unit abbreviation or a numeric designation", () => {
    expect(identified("Командирам 1 і 2 рот. Екіпажем БпЛА 2 РУБАК ДЕМО на КСП «КЛЮЧ»."))
      .toEqual([["unit", "1"], ["unit", "2 рот"], ["unit", "2 РУБАК"], ["crew", "ДЕМО"], ["position", "КЛЮЧ"]]);
    expect(identified("Екіпажі «БЛИСК» та «КВІТКА». Позиції «ЯР», «РИС» і «САД»."))
      .toEqual([["crew", "БЛИСК"], ["crew", "КВІТКА"], ["position", "ЯР"], ["position", "РИС"], ["position", "САД"]]);
    expect(identified("на позиції № 14 екіпажем № 21")).toEqual([["position", "14"], ["crew", "21"]]);
    expect(identified("Екіпажем 1 роти «Маркер».")).toEqual([["unit", "1 роти"], ["crew", "Маркер"]]);
    expect(identified("Пункт управління «Макет», безпілотник «Пробний»"))
      .toEqual([["position", "Макет"], ["aircraft", "Пробний"]]);
  });

  it("reads a variable list of place names with or without markers and stops at the next unit", () => {
    expect(identified("у районах населених пунктів Макетівка, Нове Місто, ТЕСТ-2, м.Листок, с. Макетне та НОВИЙ ЯР "
      + "в смузі відповідальності 000 ОМПБр")).toEqual([
      ["place", "Макетівка"], ["place", "Нове Місто"], ["place", "ТЕСТ-2"], ["place", "Листок"],
      ["place", "Макетне"], ["place", "НОВИЙ ЯР"], ["unit", "000 ОМПБр"],
    ]);
    expect(identified("в р-ні н.п. Вишневе Село, с-ще Зразкове; Новий Берег")).toEqual([
      ["place", "Вишневе Село"], ["place", "Зразкове"], ["place", "Новий Берег"],
    ]);
    expect(identified("КСП «Сонце» – н. п. ТЕСТОВИЙ ГАЙ 18:00 год. 10.01.2024.")).toEqual([
      ["position", "Сонце"], ["place", "ТЕСТОВИЙ ГАЙ"],
    ]);
  });

  it("uses original UTF-16 offsets with invisible controls, initials, Unicode and repeated names", () => {
    const text = "🗂️ Екі\u00adпаж\u00a0„Ма\u200bкет“\tн.п.Зразко\u00adве\tпозивний «Клю’ч»\tЕкіпаж \"Макет\"";
    expect(identified(text)).toEqual([["crew", "Ма\u200bкет"], ["place", "Зразко\u00adве"], ["call", "Клю’ч"], ["crew", "Макет"]]);
    expect(identified("Згідно з розпорядженням «Перевірка»")).toEqual([]);
  });

  it("leaves the fixed BR notice, report template and journal headings intact", () => {
    const titles = Array.from(order.matchAll(/"([1-5]\. [^"]+)"/gu), (match) => match[1]);
    const section = /const NOTICE:[\s\S]+?\);/u.exec(order)?.[0] ?? "";
    const notice = Array.from(section.matchAll(/"([^"]+)"/gu), (match) => match[1]).join("");
    expect(titles).toHaveLength(5);
    expect(notice).toContain("«Про оборону України»");
    for (const text of [...titles, notice, ...report.paragraphs, ...headings.map(({ title }) => title)]) {
      expect(identified(text), text).toEqual([]);
      expect(identified(text.toUpperCase()), text).toEqual([]);
    }
  });

  it("preserves the wording of tasks, ordinary roles, counts, legal references and quoted captions", () => {
    for (const text of [
      "Командиру взводу охорони перевірити звіт групи управління та уточнити список людей.",
      "Під час виконання задачі екіпажу належить перевірити систему «ДЗВІН», а результати зафіксувати в журналі «Задачі».",
      "В районі проведення робіт перевірити наявність матеріалів у кожного екіпажу.",
      "БпЛА типу літакового, перевірка комплектації (БпЛА літакового типу), екіпажі безпілотних літальних апаратів.",
      "За звітний період задіяно 2 БпЛА, 3 БпАК, 2 КСП, 2 БР, в 2026 році.",
      "КСП – північна околиця населеного пункту, розташування попереднє.",
      "Записати у графі «типу» або «задачі». Перелік «Години чергування» додати у бланк.",
      "Відповідальна особа підрозділу 2 грудня надає форми. Командир роти 12.11.2026.",
      "Позиція «Без змін», екіпаж «не вказано».",
      "Підрозділ «Взвод охорони», підрозділ «Група управління».",
      "Населений пункт потребує уточнення. Місто залишилось без змін.",
      "2 групи управління по 3 людини, 2 взводи охорони без змін.",
      "Оперативна група штабу, відділення забезпечення, відділення обʼєктивного контролю.",
    ]) {
      expect(identified(text), text).toEqual([]);
      expect(identified(text.toUpperCase()), text).toEqual([]);
    }
  });

  it("isolates identifiers embedded in ordinary prose without expanding into nearby generic roles", () => {
    const text = "Групі управління 2 батальйону перевірити графу «Години чергування» екіпажу «Барвінок». "
      + "Взвод охорони, рота «Макет», КСП – північна околиця населеного пункту ПРИКЛАДНЕ.";
    expect(identified(text)).toEqual([
      ["unit", "2 батальйону"], ["crew", "Барвінок"], ["unit", "Макет"], ["place", "ПРИКЛАДНЕ"],
    ]);
  });

  it("does not convert generic roles or task captions into a global rule", () => {
    for (const text of [
      "Командир роти. Положення підрозділів. КСП у складі. Аркуш 1.",
      "В 2026 році. Позиція екіпажу не змінилася. Управління підрозділами здійснюється.",
      "Екіпажі БпЛА літакового типу. Позиції для донесення не вибрано.",
      "Посада\tПозиція\tКСП\tНазва екіпажу\tПІБ\tВійськова частина",
      "18:01 01.01.2026 – 18:00 02.01.2026",
    ]) expect(identified(text)).toEqual([]);
  });
});
