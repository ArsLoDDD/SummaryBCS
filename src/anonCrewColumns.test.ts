import { describe, expect, it } from "vitest";
import { anonymize } from "./anonEngine";
import type { SourceFile } from "./anonTypes";

const full = ["", "Підрозділ", "Тип БпЛА", "Координати", "Позиція", "Боєготовність позиції", "Екіпаж",
  "Бойове чергування екіпажу", "Засіб", "Готовність до виконання завдань", "БРО піхотного батальйону",
  "Район", "Напрямок роботи", "Примітки"];
const compact = ["", "Підрозділ", "Тип БпЛА", "Екіпаж", "Готовність до виконання завдань", "Засіб", "Примітки"];
const totals = [
  ["", "Всього позицій", "1", "", "", "", "Всього екіпажів", "2"],
  ["", "Боєздатні", "1", "", "", "", "Боєготові", "2"],
  ["", "Небоєздатні", "0", "", "", "", "Небоєготові", "0"],
];
const row = ["", "Пробний 01", "Форма 7", "00X XX 00000 00000", "Зразок П", "БГ", "Зразок Е", "Так",
  "Макет А-17 ( розвідувальне крило, перехоплювач )", "БГ", "Зразок Б", "Містечко А", "Містечко А, Містечко Б", "Перевірити текст"];
const table = (rows: string[][]): SourceFile => ({ name: "test.xlsx", kind: "table", warnings: [], sheets: [rows] });
const copy = (rows: string[][]) => anonymize([table(rows)], []).files[0].sheets[0];

describe("crew sheet anonymization", () => {
  it("masks both short names and keeps the crew total intact", () => {
    const result = copy([full, row, ...totals, ["ЗАГАЛЬНА КІЛЬКІСТЬ ЕКІПАЖІВ БАТ ПОЛК - 12"]]);
    expect(result.at(-1)?.[0]).toMatch(/^ЗАГАЛЬНА КІЛЬКІСТЬ ЕКІПАЖІВ ПІДР-ТЕСТ-\d+ - 12$/u);
    expect(copy(result)).toEqual(result);
  });

  it("handles merged rows, repeated headers, totals and the compact section", () => {
    const more = ["", "", "", "", "", "", "Зразок Ж", "Так", "Макет А-17 10\"\nІнший макет 12\"", "БГ"];
    const other = ["", "Пробний 01", "Форма 7", "Зразок Е", "БГ", "Інший макет (2 шт.)", "Перевірити текст"];
    const caption = ["", "Екіпажі поза планом польотів"];
    const rows = [["", "Смуга вільний приклад"], full, row, more, ...totals, full, row, caption, compact, other, ...totals];
    const result = copy(rows);
    expect(result[0][1]).toMatch(/^Смуга ПІДР-ТЕСТ-\d+$/u);
    expect(result[1]).toEqual(full);
    expect(result[2][8]).toBe("БПЛА-ТЕСТ-001 ( розвідувальне крило, перехоплювач )");
    expect(result[2].slice(11)).toEqual(["Тестоград-001", "Тестоград-001, Тестоград-002", "Перевірити текст"]);
    expect(result[3][8]).toBe("БПЛА-ТЕСТ-001 10\"\nБПЛА-ТЕСТ-002 12\"");
    expect(result[3].slice(0, 6)).toEqual(more.slice(0, 6));
    expect(result.slice(4, 7)).toEqual(totals);
    expect(result.slice(7, 11)).toEqual([full, result[2], caption, compact]);
    expect(result[11].slice(3)).toEqual([result[2][6], "БГ", "БПЛА-ТЕСТ-002 (2 шт.)", "Перевірити текст"]);
    expect(result.slice(12)).toEqual(totals);
    expect(copy(result)).toEqual(result);
  });

  it("uses the type column alias in parentheses for both layouts and merged rows", () => {
    const first = [...row];
    first[2] = "Коптер";
    first[8] = "Макет А (Коптер)\nМакет Б (Коптер)";
    const merged = ["", "", "", "", "", "", "Зразок Ж", "Так", "Макет Б (Коптер)", "БГ"];
    const last = ["", "Пробний 01", "Форма 7", "Зразок Е", "БГ", "Макет А (Форма 7)"];
    const result = copy([full, first, merged, compact, last]);
    expect(result[1][2]).toBe("ТИП-БПЛА-ТЕСТ-001");
    expect(result[1][8]).toBe("БПЛА-ТЕСТ-001 (ТИП-БПЛА-ТЕСТ-001)\nБПЛА-ТЕСТ-002 (ТИП-БПЛА-ТЕСТ-001)");
    expect(result[2][8]).toBe("БПЛА-ТЕСТ-002 (ТИП-БПЛА-ТЕСТ-001)");
    expect(result[4][2]).toBe("ТИП-БПЛА-ТЕСТ-002");
    expect(result[4][5]).toBe("БПЛА-ТЕСТ-001 (ТИП-БПЛА-ТЕСТ-002)");
    expect(copy(result)).toEqual(result);
  });

  it("recovers partially masked headings and does not leave a model suffix or direction text exposed", () => {
    const partial = [...full];
    partial[1] = "ПІДР-ТЕСТ-002";
    partial[2] = "ТИП-БПЛА-ТЕСТ-004";
    partial[4] = "ПОЗИЦІЯ-ТЕСТ-007";
    partial[6] = "ЕКІПАЖ-ТЕСТ-006";
    const values = [...row];
    values[8] = "БПЛА-ТЕСТ-004 X5AA ( розвідувальне крило )\nДруга назва (варіант ХХ)";
    values[12] = "Тестоград-006, Варіант-зразок ( уточнення біля Тестоград-002 )";
    const [header, masked] = copy([partial, values]);
    expect(header).toEqual(partial);
    expect(masked[8]).toBe("БПЛА-ТЕСТ-001 ( розвідувальне крило )\nБПЛА-ТЕСТ-002 (БПЛА-ТЕСТ-003)");
    expect(masked[12]).toMatch(/^Тестоград-\d+, Тестоград-\d+ \( Тестоград-\d+ \)$/u);
    expect(masked[6]).toMatch(/^ЕКІПАЖ-ТЕСТ-\d+$/u);
    expect(masked[4]).toMatch(/^ПОЗИЦІЯ-ТЕСТ-\d+$/u);
  });

  it("applies exact offsets to long lists, soft hyphens, NBSP, quotes and moved columns", () => {
    const points = Array.from({ length: 45 }, (_, i) => "Назва-" + i);
    const cells = ["н.п. Пере\u00adвірка; " + points.join(", "), "Пере\u00adвірка",
      "БпЛА «Макет А-17»\n\tБпЛА «Макет\u00a0Б-42»", "Відсутні"];
    const head = ["Напрямок\nроботи", "РАЙОН", "Засіб", "Примітки"];
    const file = anonymize([table([head, cells])], []).files[0];
    const [, result] = file.sheets[0];
    expect(result[0]).toContain("н.п. " + result[1] + "; ");
    expect(result[0].split(", ")).toHaveLength(points.length);
    expect(result[0]).not.toContain("Назва-");
    expect(result[2]).toBe("БпЛА «БПЛА-ТЕСТ-001»\n\tБпЛА «БПЛА-ТЕСТ-002»");
    expect(result[3]).toBe("Відсутні");
    const applied = [...cells];
    for (const e of file.edits.slice().reverse())
      applied[e.c] = applied[e.c].slice(0, e.start) + e.text + applied[e.c].slice(e.end);
    expect(applied).toEqual(result);
  });

  it("never reuses a model alias in the template, a section title or the totals", () => {
    const values = [...row];
    values[8] = "Боєготовність, Готовність, Напрямок роботи, Боєготові, Поза, Піхотного";
    const caption = ["", "Екіпажі поза планом польотів"];
    const result = copy([full, values, ...totals, caption, compact]);
    expect(result[0]).toEqual(full);
    expect(result[1][8].split(", ").every((name) => name.startsWith("БПЛА-ТЕСТ-"))).toBe(true);
    expect(result.slice(2)).toEqual([...totals, caption, compact]);
  });

  it("masks both short names on one line, across a line break, and below the totals", () => {
    const label = "Макет А (Макет Б)";
    const crew = [...row];
    crew[1] = "Макет А\n(Макет Б)";
    const result = copy([full, crew, ...totals, compact, ["", label, "Форма 7", "Назва", "БГ", "Модель"], ...totals, [], ["", label]]);
    expect(result[1][1]).toMatch(/^ПІДР-ТЕСТ-\d+\n\(ПІДР-ТЕСТ-\d+\)$/u);
    expect(result[6][1]).toBe(result[1][1].replace("\n", " "));
    expect(result.at(-1)![1]).toBe(result[6][1]);
    expect(copy(result)).toEqual(result);
  });

  it("keeps blank and missing values, captions and IDs from unrelated sheets intact", () => {
    const input = table([full, ["", "ЕКІПАЖІ, ЩО ФОРМУЮТЬСЯ, ТА НЕАКТИВНІ ЕКІПАЖІ"], compact, ["", "", "", "", "", "Немає"]]);
    input.sheets.push([["", "", "", "", "", "Відомі позначення"]]);
    expect(anonymize([input], []).files[0].sheets).toEqual(input.sheets);
  });
});
