import { describe, expect, it } from "vitest";
import { buildBrTextCatalog, buildReportExtras, type ManualTextCell, type ManualTextWorkbook } from "./brTextCatalog";

const cell = (address: string, text: string, sheet = "Приклади"): ManualTextCell => ({ sheet, address, text });
const workbook = (cells: ManualTextCell[]): ManualTextWorkbook => ({ fileName: "Власні тексти.xlsx", cells });
const headers = (sheet = "Приклади") => [cell("B1", "На що пишемо", sheet), cell("C1", "Як записано в БР командира роти", sheet)];

describe("optional literal reference columns", () => {
  it("reads only the matching sheet and row and preserves literal references and stable source IDs", () => {
    const base = [...headers(), cell("B2", "Огляд"), cell("C2", "Приклад"), cell("B3", "Огляд"), cell("C3", "Інший приклад")];
    const pbdText = "  <Текст>\n{{Поле}} & рядок  ";
    const jbdText = "=SUM(A2:A4)\r\nДругий рядок";
    const options = buildBrTextCatalog(workbook([...base,
      cell("F1", "примітки"), cell("AA1", " ЯК ЗАПИСАНО\nВ ПІДСУМКОВОМУ "), cell("E1", "Як записано ЖБД"),
      cell("AA2", pbdText), cell("E2", jbdText), cell("F2", "  Примітка  "), cell("E3", "   "),
      cell("AA4", "Сирота"), cell("F3", "Інший аркуш", "Ще один"), cell("D1", "Дата", "Ще один"),
      cell("E1", "Як записано ЖБД", "Ще один"), cell("E3", "Без пари", "Ще один"),
    ]));
    const pairOnly = buildBrTextCatalog(workbook(base));
    expect(options).toEqual([{ ...pairOnly[0], pbdText, jbdText, note: "  Примітка  " }, pairOnly[1]]);
  });
  it("ignores duplicated optional headers or values without discarding other verified text", () => {
    const base = [...headers(), cell("B2", "Огляд"), cell("C2", "Приклад"), cell("F1", "Примітка"), cell("F2", "Коментар")];
    const expected = buildBrTextCatalog(workbook(base));
    expect(expected[0].note).toBe("Коментар");
    expect(buildBrTextCatalog(workbook([...base, cell("D1", "Як записано ЖБД"), cell("G1", "Текст ЖБД"),
      cell("G2", "А"), cell("D2", "Б"), cell("E1", "Текст ПБД"), cell("E2", "В"), cell("e2", "Г")]))).toEqual(expected);
    expect(buildBrTextCatalog(workbook([...base, cell("H1", "Як записано в ЖБД"), cell("h1", "Дубль"), cell("H2", "Дані")]))).toEqual(expected);
  });
});

describe("literal two-column text catalog", () => {
  it("pairs a short title with authored text from the same row and preserves it exactly", () => {
    const text = "  Готовий текст & <приклад> {{Назва}}\r\n\tДругий рядок  ";
    const source = workbook([...headers(), cell("B2", "Короткий підпис"), cell("C2", text), cell("D2", "Текст іншої колонки")]);
    const before = structuredClone(source);
    expect(buildBrTextCatalog(source)).toEqual([{
      id: JSON.stringify([source.fileName, "Приклади", "B2", "C2"]), fileName: source.fileName, sheet: "Приклади", row: 2,
      label: "Короткий підпис", text, labelAddress: "B2", textAddress: "C2",
    }]);
    expect(source).toEqual(before);
  });
  it("recognizes only the supplied exact case/whitespace-normalized heading aliases", () => {
    for (const [label, text] of [
      ["На що пишемо", "Як записано в БР командира роти"],
      ["На що пишемо", "Як заисано в БР командира роти"],
      ["Коротка назва", "Текст"], ["Назва задачі", "Текст БР"],
      ["  НА\u00a0ЩО\nПИШЕМО  ", "ЯК   ЗАПИСАНО\nВ БР КОМАНДИРА РОТИ"],
    ]) {
      expect(buildBrTextCatalog(workbook([cell("A1", label), cell("B1", text), cell("A2", "Варіант"), cell("B2", "Лише дослівний текст")]))[0]?.text).toBe("Лише дослівний текст");
    }
  });
  it("does not treat an ambiguous generic name or an unrecognized column as the requested title/text schema", () => {
    for (const [label, text] of [["Назва", "Текст"], ["На що пишемо", "Підсумкове"], ["Невідомий заголовок", "Текст БР"], ["Коротка назва:", "Текст"]]) {
      expect(buildBrTextCatalog(workbook([cell("A1", label), cell("B1", text), cell("A2", "Підпис"), cell("B2", "Вміст")]))).toEqual([]);
    }
  });
  it("never pairs headers or data across rows and never carries a missing short label forward", () => {
    expect(buildBrTextCatalog(workbook([cell("B1", "На що пишемо"), cell("C2", "Як записано в БР командира роти"), cell("B3", "Підпис"), cell("C3", "Текст")]))).toEqual([]);
    const source = workbook([...headers(), cell("B2", "Назва без тексту"), cell("C3", "Текст без назви"), cell("B4", ""), cell("C4", "Без назви"), cell("B5", "Підпис"), cell("C5", "   "), cell("B6", "Коректний"), cell("C6", "Запис")]);
    expect(buildBrTextCatalog(source).map(({ row }) => row)).toEqual([6]);
  });
  it("skips a sheet with only a text heading rather than inferring a title from unrelated cells", () => {
    const source = workbook([cell("D1", "Як заисано в БР командира роти", "Інший аркуш"), cell("B2", "Сторонній підпис", "Інший аркуш"), cell("D2", "Текст", "Інший аркуш")]);
    expect(buildBrTextCatalog(source)).toEqual([]);
  });
  it("requires exactly one unambiguous header pair per sheet", () => {
    const repeated = workbook([...headers(), cell("B2", "Один"), cell("C2", "Текст один"), cell("B4", "Коротка назва"), cell("C4", "Текст"), cell("B5", "Два"), cell("C5", "Текст два")]);
    expect(buildBrTextCatalog(repeated)).toEqual([]);
    for (const extra of [cell("D1", "Коротка назва"), cell("D1", "Текст БР"), cell("B1", "Сторонній повтор адреси"), cell("C1", "Повтор")]) {
      expect(buildBrTextCatalog(workbook([...headers(), extra, cell("B2", "Підпис"), cell("C2", "Вміст")]))).toEqual([]);
    }
  });
  it("does not mistake an isolated literal word matching a heading for another header pair", () => {
    const source = workbook([...headers(), cell("B2", "Звичайний підпис"), cell("C2", "Текст"), cell("B3", "На що пишемо"), cell("C3", "Вже написаний зміст")]);
    expect(buildBrTextCatalog(source).map(({ text }) => text)).toEqual(["Текст", "Вже написаний зміст"]);
  });
  it("drops only a row whose selected cell address is duplicated, without borrowing a neighboring value", () => {
    const source = workbook([...headers(), cell("B2", "Один"), cell("C2", "Перший варіант"), cell("c2", "Другий варіант"), cell("B3", "Два"), cell("C3", "Залишити"), cell("D3", "Інше"), cell("D3", "Ще інше")]);
    expect(buildBrTextCatalog(source).map(({ row, text }) => [row, text])).toEqual([[3, "Залишити"]]);
  });
  it("keeps sheet source order, worksheet row order and unique identities even when labels/text repeat", () => {
    const source = workbook([...headers("Друга"), cell("B4", "Однаково", "Друга"), cell("C4", "Дослівно", "Друга"), cell("C2", "Дослівно", "Друга"), cell("B2", "Однаково", "Друга"), ...headers("Перша"), cell("B2", "Однаково", "Перша"), cell("C2", "Дослівно", "Перша")]);
    const options = buildBrTextCatalog(source);
    expect(options.map(({ sheet, row }) => [sheet, row])).toEqual([["Друга", 2], ["Друга", 4], ["Перша", 2]]);
    expect(new Set(options.map(({ id }) => id)).size).toBe(3);
    expect(buildBrTextCatalog(source).map(({ id }) => id)).toEqual(options.map(({ id }) => id));
  });
  it("supports reordered columns and a later header without selecting material above the header", () => {
    const source = workbook([cell("AA2", "Не брати"), cell("Z2", "Не брати теж"), cell("Z4", "Текст БР"), cell("AA4", "Назва задачі"), cell("AA5", "Підпис"), cell("Z5", "Збережений зміст")]);
    expect(buildBrTextCatalog(source).map(({ labelAddress, textAddress, text }) => [labelAddress, textAddress, text])).toEqual([["AA5", "Z5", "Збережений зміст"]]);
  });
  it("preserves literal formula-looking strings and title whitespace without evaluating or editing anything", () => {
    const source = workbook([...headers(), cell("B2", "  Підпис  "), cell("C2", '=SUM(A1:A2)\n{{Реквізит}}')]);
    const option = buildBrTextCatalog(source)[0];
    expect(option.label).toBe("  Підпис  "); expect(option.text).toBe('=SUM(A1:A2)\n{{Реквізит}}');
  });
  it("ignores invalid spreadsheet addresses instead of interpreting them as nearby valid rows", () => {
    const source = workbook([...headers(), cell("B02", "Leading zero"), cell("C02", "Not a row"), cell("B0", "Zero"), cell("XFE1", "Overflow column"), cell("B1048577", "Overflow row"), cell("$B$2", "Absolute reference"), cell("C2", "Unpaired"), cell("b3", "Коректно"), cell("c3", "Малі літери адрес")]);
    expect(buildBrTextCatalog(source).map(({ labelAddress, textAddress }) => [labelAddress, textAddress])).toEqual([["B3", "C3"]]);
  });
  it("does not let a malformed or empty sheet poison another unambiguous sheet", () => {
    const source = workbook([...headers("Без пари"), cell("D1", "Текст", "Без пари"), ...headers("Коректний"), cell("B2", "Підпис", "Коректний"), cell("C2", "Текст для вибору", "Коректний"), cell("A1", "Коротка назва", " ")]);
    expect(buildBrTextCatalog(source).map(({ sheet, text }) => [sheet, text])).toEqual([["Коректний", "Текст для вибору"]]);
    expect(buildBrTextCatalog(workbook([]))).toEqual([]);
  });
});

describe("additional report rows", () => {
  const columns = [...headers(), cell("D1", "Як записано в підсумковому"), cell("E1", "Як записано ЖБД"), cell("F1", "Примітки")];
  const example = (address: string, value: string) => cell(address, value, "Архів");
  const dated = [example("B1", " ДАТА "), example("D1", "Як заисано в БР командира роти"),
    example("E1", "Як записано в підсумковому"), example("F1", "Як записано ЖБД")];

  it("keeps named report-only rows separate from paired entries and never merges blank neighbours", () => {
    const source = workbook([...columns, cell("B2", "Повна пара"), cell("C2", "Запис"), cell("D2", "У парі"),
      cell("B5", "Без змісту"), cell("F5", "Примітка не є звітом"), cell("B3", "Лише звіт"), cell("D3", "  Чистий текст  "),
      cell("F3", "Примітка"), cell("E4", "Журнал"), cell("C4", "Інший текст"), cell("D5", "  ")]);
    const before = structuredClone(source);
    expect(buildBrTextCatalog(source).map((row) => row.row)).toEqual([2]);
    const extra = buildReportExtras(source);
    expect(extra).toHaveLength(2);
    expect(extra[0]).toMatchObject({ label: "Лише звіт", row: 3, pbdText: "  Чистий текст  ", note: "Примітка", text: "" });
    expect(extra[1]).toMatchObject({ label: "Приклади · рядок 4", row: 4, text: "", jbdText: "Журнал" });
    expect(extra[0]).not.toHaveProperty("jbdText");
    expect(extra[1]).not.toHaveProperty("pbdText");
    expect(extra[1]).not.toHaveProperty("note");
    expect(source).toEqual(before);
  });
  it("labels dated examples by sheet and row, regardless of dates, unrelated text or blank titles", () => {
    const source = workbook([...dated, example("C5", "Сторонній стовпець"), example("B5", "01.01.2026"),
      ...[5, 2, 4, 3].flatMap((row) => [example("D" + row, "Архівний приклад"), example("E" + row, "П " + row), example("F" + row, "Ж " + row)])]);
    expect(buildBrTextCatalog(source)).toEqual([]);
    const extra = buildReportExtras(source);
    expect(extra.map((row) => row.label)).toEqual([2, 3, 4, 5].map((n) => "Приклад · Архів · рядок " + n));
    expect(extra.map((row) => [row.pbdText, row.jbdText, row.text])).toEqual([2, 3, 4, 5].map((n) => ["П " + n, "Ж " + n, ""]));
    expect(new Set(extra.map((row) => row.id)).size).toBe(4);
    expect(buildReportExtras(source)).toEqual(extra);
    expect(JSON.stringify(extra)).not.toContain("Архівний приклад");
  });
  it("does not use duplicate addresses or ambiguous columns", () => {
    const bad = [...columns, cell("B2", "Підпис"), cell("D2", "Звіт"), cell("d2", "Дублікат"),
      cell("B3", "Повтор"), cell("B3", "Підпис"), cell("E3", "Журнал"), cell("F4", "Лише записка")];
    expect(buildReportExtras(workbook(bad))).toEqual([]);
    const datedCells = [example("E2", "Слова"), example("F3", "Інші слова")];
    expect(buildReportExtras(workbook([...dated, example("G1", "Текст ПБД"), ...datedCells])).map(({ row }) => row)).toEqual([3]);
    expect(buildReportExtras(workbook([...dated, example("G1", "Дата"), ...datedCells]))).toEqual([]);
    expect(buildReportExtras(workbook([...dated, ...dated.map(({ address, text }) => example(address[0] + "5", text)), ...datedCells]))).toEqual([]);
  });
});
