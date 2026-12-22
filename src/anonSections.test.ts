import { describe, expect, it } from "vitest";
import { anonymize } from "./anonEngine";
import type { DocKind, SourceFile } from "./anonTypes";

const seven = "ВИТРАТИ БОЄПРИПАСІВ, ІНЖЕНЕРНИХ ТА АВІАЦІЙНИХ ЗАСОБІВ УРАЖЕННЯ:";
const eight = "8. ПРОБЛЕМНІ ПИТАННЯ:";
const nine = "9.\u00a0ІНШІ ПИТАННЯ:";
function report(kind: DocKind, ...paragraphs: string[]): SourceFile {
  return { name: "EXAMPLE.docx", kind, warnings: [], sheets: [paragraphs.map((p) => [p])] };
}
function copy(...paragraphs: string[]) {
  return anonymize([report("pbd", ...paragraphs)], []).files[0].sheets[0].flat();
}

describe("PBD expenses", () => {
  it("uses the section 7 names in earlier details, preserving each amount, order and duplicate", () => {
    const rows = ["3.3. Хід виконання спланованих завдань.", "Опис «Плівка-39» — 5 шт.",
      "Опис «Плівка-39» — 7 шт.", "Запис про мкт‑57 і МКТ-57-1.", seven,
      "Виріб «Плівка-39» — 12 шт.; МКТ-57 — 2 шт.; МКТ-57-1 — 1 шт.", "", eight, nine, "МКТ-57 — 2 шт."];
    expect(copy(...rows)).toEqual([rows[0], "Опис «ЗАСІБ-ТЕСТ-001» — 5 шт.", "Опис «ЗАСІБ-ТЕСТ-001» — 7 шт.",
      "Запис про ЗАСІБ-ТЕСТ-002 і ЗАСІБ-ТЕСТ-003.", seven,
      "Виріб «ЗАСІБ-ТЕСТ-001» — 12 шт.; ЗАСІБ-ТЕСТ-002 — 2 шт.; ЗАСІБ-ТЕСТ-003 — 1 шт.", "", eight, nine, rows[9]]);
  });

  it("recognizes labels in the body and leaves even an inconsistent source total unchanged", () => {
    expect(copy("Витрачено: МКТ-57 — 2 шт., МКТ-57 — 3 шт.", "Використано 5 од. «Альбом 42»", seven,
      "Разом МКТ-57 — 6 шт.", "Альбом 42", "Всього — 11 шт.")).toEqual([
      "Витрачено: ЗАСІБ-ТЕСТ-001 — 2 шт., ЗАСІБ-ТЕСТ-001 — 3 шт.", "Використано 5 од. «ЗАСІБ-ТЕСТ-002»",
      seven, "Разом ЗАСІБ-ТЕСТ-001 — 6 шт.", "ЗАСІБ-ТЕСТ-002", "Всього — 11 шт."]);
  });

  it("preserves the same type, aircraft and serial identifiers as in the list of flights", () => {
    const before = "08:30 (19.12.2026), Макет X: «Зразок 7» з камерою, s/n: ZA678901;";
    const rows = [before, "Витрачено БпЛА ТК-23 1 шт.", seven, "«Зразок 7» — 1 шт.; «Макет X» — 1 шт.",
      "БпЛА ТК-23 1 од.", "ТК-23 — 1 шт.", "s/n: ZA678901;"];
    const out = copy(...rows);
    expect(out[0]).toBe("08:30 (19.12.2026), ТИП-БПЛА-ТЕСТ-001: «БПЛА-ТЕСТ-001» з камерою, s/n: SN-TEST-001;");
    expect(out[1]).toBe("Витрачено БпЛА БПЛА-ТЕСТ-002 1 шт.");
    expect(out.slice(3)).toEqual(["«БПЛА-ТЕСТ-001» — 1 шт.; «ТИП-БПЛА-ТЕСТ-001» — 1 шт.",
      "БпЛА БПЛА-ТЕСТ-002 1 од.", "БПЛА-ТЕСТ-002 — 1 шт.", "s/n: SN-TEST-001;"]);
  });

  it("distinguishes a numeric suffix from a separate amount after the same word", () => {
    const out = copy("БпЛА «Аркуш 2» — 1 шт.", seven, "БпЛА Аркуш 2 шт.", "Аркуш 2 шт.");
    expect(out).toEqual(["БпЛА «БПЛА-ТЕСТ-001» — 1 шт.", seven, "БпЛА БПЛА-ТЕСТ-002 2 шт.", "БПЛА-ТЕСТ-002 2 шт."]);
  });

  it("handles unit captions, table cells, amounts before names, and the summary template without an identified document kind", () => {
    const rows = [["7. ВІДОМОСТІ ЩОДО ВИТРАТ АВІАЦІЙНИХ ЗАСОБІВ УРАЖЕННЯ ПС, АА, ША, ППО, РВіА"],
      ["Відомості щодо витрат боєприпасів, інженерних та авіаційних засобів ураження:"],
      ["2 РУБАК:"], ["19.12.2026 о 08:30 екіпаж «Проба» на позиції «Рядок» витратив 2 шт."],
      ["Найменування", "Кількість"], ["ТЕСТ-МКТ-01", "13"], ["АГАТ", "2 шт."], ["Витрачено 5 од. «Альбом 42»"],
      [eight], [nine], ["ТЕСТ-МКТ-01", "13"]];
    const out = anonymize([{ ...report("word"), sheets: [rows] }], []).files[0].sheets[0];
    expect(out.slice(0, 2)).toEqual(rows.slice(0, 2));
    expect(out[2]).toEqual(["ПІДР-ТЕСТ-001:"]);
    expect(out[3]).toEqual(["19.12.2026 о 08:30 екіпаж «ЕКІПАЖ-ТЕСТ-001» на позиції «ПОЗИЦІЯ-ТЕСТ-001» витратив 2 шт."]);
    expect(out.slice(4)).toEqual([rows[4], ["ЗАСІБ-ТЕСТ-001", "13"], ["ЗАСІБ-ТЕСТ-002", "2 шт."],
      ["Витрачено 5 од. «ЗАСІБ-ТЕСТ-003»"], [eight], [nine], rows[10]]);
  });

  it("keeps a shared identity between reports without changing unrelated content, sheets or other document types", () => {
    const plain = "МКТ-7 — 4 шт.";
    const a = report("pbd", plain, seven, plain);
    a.sheets.push([[plain]]);
    const b = report("pbd", seven, "ПЛ-15 — 1 шт.", plain);
    const others = (["br", "journal", "word", "table"] as const).map((kind) => report(kind,
      "7. Рішення командира", "8. Уточнені рішення та розпорядження", plain));
    const out = anonymize([a, b, ...others], []).files;
    expect(out[0].sheets[0][0]).toEqual(["ЗАСІБ-ТЕСТ-001 — 4 шт."]);
    expect(out[0].sheets[1]).toEqual(a.sheets[1]);
    expect(out[1].sheets[0][2]).toEqual(out[0].sheets[0][0]);
    others.forEach((source, i) => expect(out[i + 2].sheets).toEqual(source.sheets));
  });

  it("does not merge model suffixes, punctuation or digits with the amount", () => {
    const names = ["«М-01 (А)»", "«Зразок+»", "«Підпис А / 4»", "Малюнок 4", "«Засіб № 8»"];
    const details = names.map((name) => name + " — 2 шт.");
    const totals = names.map((name) => name + " — 4 шт.");
    const result = copy(...details, ...details, seven, ...totals);
    const aliases = new Set<string>();
    names.forEach((name, i) => {
      const alias = result[i].replace(" — 2 шт.", "");
      expect(alias).toContain("ЗАСІБ-ТЕСТ-");
      expect(result[i + names.length]).toBe(result[i]);
      expect(result[i + names.length * 2 + 1]).toBe(alias + " — 4 шт.");
      expect(alias).not.toContain(name);
      aliases.add(alias);
    });
    expect(aliases.size).toBe(names.length);
  });

  it("also protects a pasted report in a spreadsheet without inserting breaks into cell edits", () => {
    const source = report("table", seven, "«Альбом 42» — 5 шт.", eight + " Приклад питання.", "Додаткове питання.", nine, "Текст");
    const out = anonymize([source], []).files[0];
    expect(out.sheets[0].flat()).toEqual([seven, "«ЗАСІБ-ТЕСТ-001» — 5 шт.", eight + " Пункт 1", "Пункт 2", nine, "Текст"]);
    expect(out.edits.every((change) => !change.text.includes("\n"))).toBe(true);
  });

  it("retains section totals and generic words", () => {
    const rows = [seven, "Всього — 30 шт.", "Витрачено 3 шт. за 2 дні.", "Без змін.", "Відсутні.", "Картриджі.", "Папір — 4 шт."];
    expect(copy(...rows)).toEqual(rows);
  });
});

describe("PBD issue placeholders", () => {
  it("numbers five actual issues across subsections, even when repeated, resetting for each file", () => {
    const heading81 = "8.1. На рівні Головнокомандувача ЗС України";
    const heading82 = "8.2. На рівні Командувача УОС";
    const rows = [eight, "Доукомплектування особовим складом:", "1 РУБАК:", heading81, "Бракує 3 осіб.",
      "Бракує 3 осіб.", "", heading82, "1) Службовий текст", "2) Інша причина", "3) Останнє питання", nine, "Без змін."];
    const files = anonymize([report("pbd", ...rows), report("pbd", eight, "Бракує 3 осіб.", nine)], []).files;
    expect(files[0].sheets[0].flat()).toEqual([eight, "", "", heading81, "Пункт 1", "Пункт 2", "",
      heading82, "Пункт 3", "Пункт 4", "Пункт 5", nine, "Без змін."]);
    expect(files[0].counts.issues).toBe(5);
    expect(files[1].sheets[0].flat()).toEqual([eight, "Пункт 1", nine]);
  });

  it("preserves split headings and inline text after section 9, keeping a separate line for each issue", () => {
    const notes = "8.\tПРОБЛЕМНІ\nПИТАННЯ:   Потреба у «Полотно 20» — 3 шт.\nМКТ-7\u00a0— 4 шт.\n9. ІНШІ\nПИТАННЯ:\nМКТ-7 — 4 шт.";
    const file = report("word", notes);
    expect(anonymize([file], []).files[0].sheets[0][0][0]).toBe(
      "8.\tПРОБЛЕМНІ\nПИТАННЯ:\nПункт 1\nПункт 2\n9. ІНШІ\nПИТАННЯ:\nМКТ-7 — 4 шт.");
    const inline = report("pbd", eight + " 1) Тема; 2) Назва; 3) Проблема", "Один запис; з уточненням.", nine);
    const result = anonymize([inline], []).files[0];
    expect(result.counts.issues).toBe(4);
    expect(result.sheets[0].flat())
      .toEqual([eight + "\nПункт 1\nПункт 2\nПункт 3", "Пункт 4", nine]);
  });

  it("distinguishes split section numbers and role headings from actual questions", () => {
    expect(copy(eight, "Опис", "8.1. На рівні", "Головнокомандувача ЗС України", "Опис", "9.", "ІНШІ ПИТАННЯ:", "Опис"))
      .toEqual([eight, "Пункт 1", "8.1. На рівні", "Головнокомандувача ЗС України", "Пункт 2", "9.", "ІНШІ ПИТАННЯ:", "Опис"]);
  });

  it("never counts empty answers or ends the list on numbered items 9 and 10", () => {
    const body = Array.from({ length: 12 }, (_, i) => (i + 1) + ". Запис");
    expect(copy(eight, "Відсутні.", "Без змін.", ...body, "ІНШІ ПИТАННЯ:", "Текст")).toEqual([
      eight, "Відсутні.", "Без змін.", ...body.map((_, i) => "Пункт " + (i + 1)), "ІНШІ ПИТАННЯ:", "Текст"]);
  });

  it("suppresses entire tab-separated rows including sensitive words, without aliases leaking into other paragraphs", () => {
    const rows = [["Тестоградок"], [eight], ["1.", "Екіпаж «Тестоградок»", "Інша інформація"],
      ["2.\tНомер АРМ № 98989"], [nine], ["Тестоградок"]];
    const result = anonymize([{ ...report("pbd"), sheets: [rows] }], [{ text: "інша", kind: "other" }]).files[0];
    expect(result.sheets[0]).toEqual([rows[0], [eight], ["Пункт 1", "", ""], ["Пункт 2\t"], [nine], rows[5]]);
    expect(result.edits.every((e) => !/[\n\t]/u.test(rows[e.r][e.c].slice(e.start, e.end)))).toBe(true);
  });
});
