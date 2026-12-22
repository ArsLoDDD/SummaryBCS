import { describe, expect, it } from "vitest";
import { findCodes, maskCoordinates } from "./anonCodes";
import { anonymize } from "./anonEngine";
import type { SourceFile } from "./anonTypes";
import { BR_FORM_DEFAULTS } from "./brFormModel";
import journalHeadings from "./journalHeadings.json";
import pbdTemplate from "./pbdTemplate.json";

function hits(source: string) {
  const found = findCodes(source);
  for (const [i, hit] of found.entries()) {
    expect(hit.start).toBeGreaterThanOrEqual(found[i - 1]?.end ?? 0);
    expect(hit.end).toBeGreaterThan(hit.start);
    expect(hit.end).toBeLessThanOrEqual(source.length);
  }
  return found.map((hit) => [hit.kind, source.slice(hit.start, hit.end)]);
}

describe("coordinate redaction", () => {
  it.each([
    ["23421 23211", "00000 00000"],
    ["23421\t23211", "00000\t00000"],
    ["37U BR 23421 23211", "00X XX 00000 00000"],
    ["37U BR\t23421\t23211", "00X XX\t00000\t00000"],
    ["37Т\u00A0ВR 23421 23211", "00X\u00A0XX 00000 00000"],
    ["37UBR2342123211", "00XXX0000000000"],
    ["37 U BR 23421 23211", "00 X XX 00000 00000"],
    ["37 U B R 23421 23211", "00 X X X 00000 00000"],
    ["37U BR", "00X XX"],
    ["37N 123456 7654321", "00X 000000 0000000"],
    ["XY 12345/67890", "XX 00000/00000"],
    ["X: 5123456; У: 6112233", "X: 0000000; У: 0000000"],
    ["Х=5421102 Y=6879912", "Х=0000000 Y=0000000"],
    ["50.654321, 31.098765", "00.000000, 00.000000"],
    ["50,654321; 31,098765", "00,000000; 00,000000"],
    ["50°12′23.5″N 32°20′13″E", "00°00′00.0″X 00°00′00″X"],
    ["50°12'23.5\" 32°20'13\"", "00°00'00.0\" 00°00'00\""],
    ["50.1234567", "00.0000000"],
  ])("masks a complete value with its punctuation and cell boundaries: %s", (value, mask) => {
    expect(hits("КСП (" + value + ")")).toEqual([["coordinates", value]]);
    expect(maskCoordinates(value)).toEqual(mask);
  });

  it("never carries grid letters into a directly masked partial cell", () => {
    expect(maskCoordinates("37U BR")).toBe("00X XX");
    expect(maskCoordinates("37UTM")).toBe("00XXX");
    expect(maskCoordinates("23\u200b421 23211")).toBe("00000 00000");
    expect(maskCoordinates("Широта: 41.11111")).toBe("Широта: 00.00000");
  });
});

describe("identifier redaction", () => {
  it("recognizes standalone registration stamps, preserving copy numbers, dates and labels", () => {
    expect(hits("Прим. № 1 ДСК №77 від 18.12.2026. АКТ ПУСКІВ № 36. До акта пуску №37.")).toEqual([
      ["order", "77"], ["order", "36"], ["order", "37"],
    ]);
    expect(hits("Вих. № 01 – 173/ ДСК від 19.12.2026 на № 07/2дск. Підстава — 011-дск.")).toEqual([
      ["order", "01 – 173/ ДСК"], ["order", "07/2дск"], ["order", "011-дск"],
    ]);
    expect(hits("ДСК 01.01.2026 № 37. ДСК/94. № НБ 314 / ДСК. № 932 (дск).")).toEqual([
      ["order", "37"], ["order", "94"], ["order", "НБ 314 / ДСК"], ["order", "932 (дск)"],
    ]);
    expect(hits("Примірник № 1 ДСК. Дата – 11.11.2026 ДСК. ДСК 2 РУБАК. Форма №5.18/КЦ.")).toEqual([]);
  });

  it.each([false, true])("links the act's reference to the actual report across a batch, reversed=%s", (reverse) => {
    const file = (kind: "word" | "pbd", ...lines: string[]): SourceFile =>
      ({ kind, name: "Тест.docx", warnings: [], sheets: [lines.map((line) => [line])] });
    const act = file("word", "АКТ ПУСКІВ № 701/ДСК",
      "Підстава — підсумкове бойове донесення № 952/ДСК від 22.12.2026",
      "Вих. № 70\u200b1‑дск, на № 952 д.с.к. від 22.12.2026", "ДСК № 953");
    const first = file("pbd", "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ №953");
    const second = file("pbd", "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ №952");
    const files = reverse ? [second, first, act] : [act, first, second];
    const masked = anonymize(files, []).files;
    const result = masked[files.indexOf(act)];
    const [own, report, repeated, other] = result.sheets[0].flat();
    const alias = (s: string) => s.match(/ТЕСТ-\d+/u)?.[0];
    const reference = alias(masked[files.indexOf(second)].sheets[0][0][0]);
    expect(alias(own)).toBeDefined();
    expect(reference).toBeDefined();
    expect(new Set([alias(own), reference, alias(other)]).size).toBe(3);
    expect(alias(other)).toBe(alias(masked[files.indexOf(first)].sheets[0][0][0]));
    expect(own).toBe("АКТ ПУСКІВ № " + alias(own) + "/ДСК");
    expect(report).toBe("Підстава — підсумкове бойове донесення № " + reference + "/ДСК від 22.12.2026");
    expect(repeated).toBe("Вих. № " + alias(own) + "‑дск, на № " + reference + " д.с.к. від 22.12.2026");
    expect(result.edits.map(({ r, start, end }) => act.sheets[0][r][0].slice(start, end)))
      .toEqual(["701", "952", "70\u200b1", "952", "953"]);
  });

  it("keeps neighbouring five-digit entries in separate ДСК and ПБД fields", () => {
    const rows = [["№ ДСК", "№ ПБД", "Дата"], ["12345", "67890", "12.12.2026"],
      ["№ 12345/ДСК", "№67890-дск", "13.12.2026"]];
    const [header, first, second] = anonymize([{ kind: "table", name: "test.xlsx", sheets: [rows], warnings: [] }], []).files[0].sheets[0];
    expect(header).toEqual(rows[0]);
    expect(first).toEqual(["ТЕСТ-001", "ТЕСТ-002", "12.12.2026"]);
    expect(second).toEqual(["№ ТЕСТ-001/ДСК", "№ТЕСТ-002-дск", "13.12.2026"]);
  });

  it("keeps official labels outside each hit, including alphanumeric IDs and imprint fields", () => {
    expect(hits("ПБД №112/24-ДСК від 08.12.2026 р., БР №АБ-245/2.1, № 244 / 12 - дск")).toEqual([
      ["order", "112/24-ДСК"], ["order", "АБ-245/2.1"], ["order", "244 / 12 - дск"],
    ]);
    expect(hits("Прим. № 1 – до справи № 323/41. АРМ №АБ-345. ПЕОМ інв. № 048-204")).toEqual([
      ["arm", "АБ-345"],
    ]);
    expect(hits("Номер АРМ: 1473\tАРМ № 01/223\tБР 411-12")).toEqual([
      ["arm", "1473"], ["arm", "01/223"], ["order", "411-12"],
    ]);
  });

  it("masks complete coordinate pairs following another numeric column", () => {
    expect(hits("АРМ № 93457\t23421 23211")).toEqual([["arm","93457"],["coordinates","23421 23211"]]);
  });

  it("recognizes serials in the current PБД text and common label variants", () => {
    expect(hits("БпЛА «Зразок», серійний № UA-21-3041, бортовий номер: ТС 34, БпЛА № T321")).toEqual([
      ["serial", "UA-21-3041"], ["serial", "ТС 34"], ["serial", "T321"],
    ]);
    expect(hits("БпЛА С/Н: ABC-0000; S/N #ABC123; Serial Number: AB-3321; SN: 23-99")).toEqual([
      ["serial", "ABC-0000"], ["serial", "ABC123"], ["serial", "AB-3321"], ["serial", "23-99"],
    ]);
    expect(hits("Коптер DJI Mavic 4, сер. №AX414")).toEqual([["serial", "AX414"]]);
    expect(hits("Принтер: С/Н ABC-0000; ноутбук, серійний № TEST-19492")).toEqual([]);
  });

  it("retains source offsets even with soft hyphens, zero-width marks and surrogate pairs", () => {
    expect(hits("🧾\u200b А\u00adРМ № 32\u200b14, БР #АБ‑123. ✎ 23421 23\u200b211")).toEqual([
      ["arm", "32\u200b14"], ["order", "АБ‑123"], ["coordinates", "23421 23\u200b211"],
    ]);
  });

  it("leaves unrelated contact tokens, IDs, URLs and local paths untouched", () => {
    const entries = ["+38 (000) 123-00-00", "example+id@test.invalid", "https://test.invalid/doc/123456",
      "@test_only", "C:\\Users\\Test Person\\Reports\\file.doc", "/Users/test/Documents/doc.xlsx", "192.0.2.1:1234"];
    expect(hits(entries.join("; "))).toEqual([]);
    expect(hits("ІПН 0000001234, паспорт АА 123456, ID: TEST5678, тел. 111-22-33")).toEqual([]);
    expect(hits("ID 1234567890, СН 9876543210, ID 12345/67890")).toEqual([]);
    expect(hits("https://example.invalid/12345/67890/test; /Users/example/12345/67890")).toEqual([]);
    expect(hits("тел. +380 00 123 45 67 20.12.2026")).toEqual([]);
    expect(hits("Облік 12345678. ТЕСТ-000000-123. Свідоцтво № 95432/14785.")).toEqual([]);
  });

  it("leaves report structure, dates, times and unrelated words intact", () => {
    expect(hits("3.3.1. Наказ від 20.12.2026, ПБД 18:00 20.12.2026. 2026-12-20T23:59:00. 01:02–03:04.")).toEqual([]);
    expect(hits("10.1. Відсутні. СНІГ, АРМІЯ. 2 РУБАК. Прим. № 1. Форма №5.18/КЦ")).toEqual([]);
    expect(hits("АРМ\tПІБ\t№ БР\tСерійний номер\tДовгота\tШирота\tНазва")).toEqual([]);
    expect(hits("Серійний номер БпЛА")).toEqual([]);
    expect(hits("Серійний номер БпЛА № СА-123")).toEqual([["serial", "СА-123"]]);
    expect(hits("Підсумки за 24 год 2026 року. 18:00 год 2026-12-12.")).toEqual([]);
    expect(hits("Номер БР 15 дск від 2026-12-20")).toEqual([["order", "15 дск"]]);
  });

  it("recognizes order, directive and report numbers with issuers and dates", () => {
    expect(hits("БОЙОВЕ РОЗПОРЯДЖЕННЯ КОМАНДИРА 1 РУБАК (ПІДРОЗДІЛ) №234, КСП 12:34 20.12.2026р."))
      .toEqual([["order", "234"]]);
    expect(hits("На виконання розпорядження командира від 19.12.2026 № 542/23-дск та директиви № АБ12."))
      .toEqual([["order", "542/23-дск"], ["order", "АБ12"]]);
    expect(hits("ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ 457/56 командира 2 РУБАК, 18:00 год 10.12.2026."))
      .toEqual([["order", "457/56"]]);
    expect(hits("ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ 17 командира 2 РУБАК, 18:00 год 10.12.2026."))
      .toEqual([["order", "17"]]);
    expect(hits("Наказ №23, ЖУРНАЛ БОЙОВИХ ДІЙ № 012/44, БР КР № 11/23/456, ПБД № 12345/23456."))
      .toEqual([["order", "23"], ["order", "012/44"], ["order", "11/23/456"], ["order", "12345/23456"]]);
  });

  it("preserves the wording, labels, timing and quantities of a typical report paragraph", () => {
    const text = "3.3.1. Із стартової позиції «Зразок» (37U BR 23421 12345) екіпажем 1 РУБАК "
      + "«Макет» (БпЛА Макет-21, серійний № ХХ00; Апробація-8, серійний № ХХ01) здійснено вильоти "
      + "у кількості 2: 10.12.2026 о 17:21 год, 10.12.2026 о 17:45 год.";
    expect(hits(text)).toEqual([["coordinates", "37U BR 23421 12345"], ["serial", "ХХ00"], ["serial", "ХХ01"]]);
  });

  it.each([
    "ПБД 2.2. 3.3.1. Стаття 17 Закону України № 1234-VIII, постанова КМУ № 234 від 23.04.2026.",
    "Наказ МОУ від 01.01.2026 № 111, розпорядження КМУ № 123-24, рішення № 345.",
    "Прим. № 1 – до справи № 2344. Вих. № 175. Пункт № 4, додаток № 5, форма № 5.18/КЦ.",
    "Згідно БР, карта № 155, масштаб 1:100 000. Облік у 2026 році, у 2026-12-20.",
    "З 2024 у 2025. ПБД 19.12.2026р., БР 18:00 20.12.2026. Від 10000–20000 штук.",
    "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ 15 грудня 2026 р. БР 30. БР 100.",
    "3.2. БР 30. Втрати 0, кількість 350000, сума 10000 20000 грн. Вартість 100.345678.",
    "АРМ має 3 ознаки. АРМ та 2 ноутбуки. У 2026 році 10000–20000 шт.",
    "Опрацювати ПБД за 12.12.2026, 18:00–19:00. Підсумок — 120 осіб, 10 од. майна.",
  ])("preserves legal references, forms, dates and quantities in %s", (text) => {
    expect(hits(text)).toEqual([]);
  });

  it("does not rewrite static BR, PBD and journal template wording", () => {
    const lines = [...Object.values(BR_FORM_DEFAULTS), ...pbdTemplate.paragraphs,
      ...journalHeadings.flatMap((entry) => [entry.title, entry.defaultText ?? ""])];
    for (const line of lines) expect(hits(line), line).toEqual([]);
  });
});
