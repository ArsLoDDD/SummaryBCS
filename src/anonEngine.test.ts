import { describe, expect, it } from "vitest";
import { anonymize } from "./anonEngine";
import { checkSize, copyName, exportPayload, processLocally, replaceTextDoc } from "./anonSession";
import type { DocKind, SourceFile } from "./anonTypes";

function document(kind: DocKind, ...lines: string[]): SourceFile {
  return { kind, name: "OriginalFileSecret.doc", warnings: ["PrivateMessage"], sheets: [lines.map((s) => [s])] };
}
function table(...rows: string[][]): SourceFile {
  return { ...document("table"), sheets: [rows] };
}
const examples = [
  document("pbd",
    "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ № 541/88 від 10.12.2026",
    "На позиції «Явір» у районі н.п. Зразківка екіпаж «Праліс»",
    "координати 37U BR 23421 23211", "солдат КОВАЛЕНКО Петро Миколайович",
    "Дрон DJI Mavic 3T, серійний номер ABC-745311",
    "капітан    Петро КОВАЛЕНКО", "Виконав та надрукував: КОВАЛЕНКО П.М.",
    "АРМ № 93457", "23421 23211", "н.п. Зразківка", "екіпаж «Праліс»"),
  document("br", "БР № 232/875/ДСК", "2 РУБАК", "Військова частина А7890",
    "Командир 7 БАТАЛЬЙОНУ БЕЗПІЛОТНИХ СИСТЕМ", "Петро КОВАЛЕНКО", "Надрукував: profileSecret"),
  document("journal", "ЖУРНАЛ БОЙОВИХ ДІЙ", "БР № 232/875/ДСК", "Праліс", "Зразківка", "Явір"),
  table(["ПІБ", "Екіпаж", "БпЛА", "Позиція", "Населений пункт", "Смуга"],
    ["ПРИКЛАДНИЙ Марко Пробович", "ЕКІПАЖ", "БпЛА НАЗВА", "СОП", "Перевірне", "Яскраве"],
    ["ПЕРЕВІРОЧНИЙ Андрій Тестович", "МАРКЕР", "Макет-10", "ПРИКЛАД", "НЕСПРАВЖНЄ", "Демо"],
    ["КОВАЛЕНКО Петро Миколайович", "Праліс", "DJI Mavic 3T", "Явір", "Зразківка", "2 РУБАК"]),
];

describe("local document review", () => {
  it("keeps identifiers linked between the four formats", () => {
    const before = JSON.stringify(examples);
    const result = anonymize(examples, []);
    const [pbd, br, journal, grid] = result.files.map((file) => file.sheets[0]);
    expect(JSON.stringify(examples)).toBe(before);
    const text = JSON.stringify(result);
    for (const original of ["OriginalFileSecret", "PrivateMessage", "541/88", "232/875", "93457", "37U", "23421",
      "23211", "ABC-745311", "DJI", "Явір", "Зразківка", "Праліс", "КОВАЛЕНКО", "Петро", "Миколайович",
      "РУБАК", "А7890", "БЕЗПІЛОТНИХ", "profileSecret", "Яскраве", "ПРИКЛАД", "НЕСПРАВЖНЄ", "Перевірне", "Макет-10"])
      expect(text).not.toContain(original);
    expect(pbd[8]).toEqual(["00000 00000"]);
    expect(pbd[7][0]).toContain("АРМ-ТЕСТ-");
    expect(pbd[9][0]).toContain("Тестоград-");
    expect(pbd[10][0]).toContain("ЕКІПАЖ-ТЕСТ-");
    const [name, crew, aircraft, position, place, unit] = grid[3];
    const surname = name.split(" ")[0];
    expect(pbd[3][0]).toBe("солдат " + name);
    expect(pbd[4][0]).toContain(aircraft);
    expect(pbd[5][0]).toContain("Макет " + surname);
    expect(pbd[6][0]).toContain(surname + " М. П.");
    expect(br[4][0]).toContain(surname);
    expect(br[1][0]).toBe(unit);
    expect(journal[1]).toEqual(br[0]);
    expect(journal.slice(2).flat()).toEqual([crew, place, position]);
    expect(new Set(grid.slice(1).map((r) => r[0])).size).toBe(3);
    expect(pbd[0][0]).toContain("10.12.2026");
  });

  it("distinguishes people with the same surname across separate fields and signatures", () => {
    const [sheet, word] = anonymize([
      table(["Прізвище", "Ім’я", "По батькові", "АРМ", "Серійний № БпЛА"],
        ["КОЗАК", "Іван", "Андрійович", "987364", "ASD992"],
        ["КОЗАК", "Петро", "Андрійович", "987365", "ASD991"]),
      document("word", "КОЗАК Петро Андрійович", "капітан Іван КОЗАК"),
    ], []).files.map((f) => f.sheets[0]);
    expect(sheet[1][0]).not.toBe(sheet[2][0]);
    expect(word[0][0]).toBe(sheet[2].slice(0, 3).join(" "));
    expect(word[1][0]).toContain(sheet[1][0]);
    expect(sheet[1][3]).toContain("АРМ-ТЕСТ-");
    expect(sheet[2][4]).toContain("SN-TEST-");
  });

  it("keeps BCS rows distinct, ending the roster before numeric totals", () => {
    const header = ["Підрозділи по типу", "Назва позиції", "БРО", "Сектор роботи", "Назва екіпажу", "П.І.Б.", "Де знаходиться"];
    const rows = Array.from({ length: 160 }, (_, n) => ["", "", "", "", "", "МАКЕТ-" + n + " Петро Тестович", "ВІДП"]);
    const result = anonymize([table(["ЗВЕДЕНИЙ БЧС ПРИКЛАДАБВ\nПРИКЛАД ВЕЛИКА НАЗВА\nстаном на 01.01.2026"],
      header, ...rows, ["", "", "", "БЧС по функціоналу:"], ["", "", "", "Штаб", "5", "160"])], []);
    const values = result.files[0].sheets[0];
    expect(values[0][0]).not.toContain("ПРИКЛАД");
    expect(values[1]).toEqual(header);
    expect(new Set(values.slice(2, 162).map((r) => r[5])).size).toBe(160);
    expect(values[2][6]).toBe("ВІДП");
    expect(values.at(-1)?.slice(-2)).toEqual(["5", "160"]);
  });

  it("resets columns per sheet and preserves coordinate cell and row boundaries", () => {
    const grid = table(["X", "Y"], ["23421", "23211"], [], ["", "23211"]);
    grid.sheets.push([["Екіпаж", "Позиція"], ["Якір", "Барвінок"]]);
    const sheets = anonymize([grid], []).files[0].sheets;
    expect(sheets[0].slice(1)).toEqual([["00000", "00000"], [], ["", "00000"]]);
    expect(sheets[1][1][0]).toContain("ЕКІПАЖ-ТЕСТ-");
    expect(sheets[1][1][1]).toContain("ПОЗИЦІЯ-ТЕСТ-");
  });

  it("applies literal selections inside identifiers, without evaluating regex, on all files", () => {
    const result = anonymize([document("word", "Q_Код+(7)?-a; код     приклад"),
      table(["КОД+(7)?-", "код приклад"])],
    [{ kind: "other", text: "Код+(7)?-" }, { kind: "other", text: "код приклад" }]);
    expect(result.rulesMatched).toEqual([2, 2]);
    expect(JSON.stringify(result)).not.toMatch(/код/iu);
    expect(result.files[0].sheets[0][0][0]).toBe("Q_ТЕКСТ-001a; ТЕКСТ-002");
  });

  it("leaves other words and numbers intact and requires review for each file", () => {
    const inputs = [document("word", "таємн\u200bийтокен 918273"), ...examples];
    const result = anonymize(inputs, []);
    expect(result.files[0].sheets).toEqual(inputs[0].sheets);
    inputs.forEach((file, i) => { file.source = { path: "input" + i, digest: "0000", format: file.kind === "table" ? "xlsx" : "docx" }; });
    expect(() => exportPayload(result, new Set([0]), "folder", inputs)).toThrow("кожну");
    const request = exportPayload(result, new Set(inputs.map((_, i) => i)), "folder", inputs);
    expect(Object.keys(request.files[0]).sort()).toEqual(["edits", "kind", "sheets", "source"]);
    expect(JSON.stringify(request)).not.toMatch(/OriginalFileSecret|PrivateMessage|rulesMatched|counts/u);
    expect(copyName("journal", 0)).toBe("ЖБД_ТЕСТ_001.docx");
    expect(copyName("table", 9)).toBe("Таблиця_ТЕСТ_010.xlsx");
    expect(copyName("word", 0, "docx", { label: "ПБД", date: "19.12.2026" })).toBe("ПБД_ТЕСТ_001_19.12.2026.docx");
    expect(copyName("table", 1, "xlsx", { label: "Зведений_БЧС" })).toBe("Зведений_БЧС_ТЕСТ_002.xlsx");
    expect(() => checkSize(Array(101).fill(inputs[0]))).toThrow("100");
  });

  it("requires explicit review of a text-only DOC, without adding consent to ordinary files", () => {
    const files: SourceFile[] = [
      { ...document("pbd", "Основний текст"), source: { path: "a.doc", digest: "a", format: "txt", docMode: "text" } },
      { ...document("word", "Звичайний TXT"), source: { path: "b.txt", digest: "b", format: "txt" } },
      { ...document("word", "Документ"), source: { path: "c.doc", digest: "c", format: "docx", docMode: "mac" } },
      { ...document("word", "Копія"), source: { path: "d.doc", digest: "d", format: "docx", docMode: "writer" } },
    ];
    const result = anonymize(files, []);
    expect(() => exportPayload(result, new Set([1, 2, 3]), "out", files)).toThrow("кожну");
    const request = exportPayload(result, new Set([0, 1, 2, 3]), "out", files);
    expect(request.files[0].textOnlyAccepted).toBe(true);
    expect(copyName("pbd", 0, files[0].source?.format)).toBe("ПБД_ТЕСТ_001.txt");
    for (const file of request.files.slice(1)) expect(file).not.toHaveProperty("textOnlyAccepted");
  });

  it("replaces only the fallback DOC, keeps global rules and drops stale local ranges", () => {
    const retained = [{ s: 0, r: 0, c: 0, start: 0, end: 7 }];
    const old: SourceFile = { ...document("pbd", "Приклад"), retained,
      source: { path: "a.doc", digest: "a", format: "txt", docMode: "text" } };
    const next: SourceFile = { ...document("pbd", "Приклад"), name: "copy.DOCX",
      source: { path: "copy.DOCX", digest: "b", format: "docx" } };
    const files = [old, { ...old, name: "second.doc" }];
    expect(() => replaceTextDoc(files, 0, { ...old, name: "copy.docx" })).toThrow("DOCX");
    expect(() => replaceTextDoc([next], 0, next)).toThrow("DOCX");
    const changed = replaceTextDoc(files, 0, next);
    expect(changed[0]).toEqual(next);
    expect(changed[0]).not.toHaveProperty("retained");
    expect(changed[1]).toBe(files[1]);
    expect(files[0]).toBe(old);
    const result = anonymize(changed, [{ kind: "other", text: "Приклад" }]);
    expect(result.files[0].sheets[0][0][0]).toBe("ТЕКСТ-001");
    expect(result.files[1].sheets).toEqual(old.sheets);
  });

  it("preserves numbering, additional text and dates, while respecting manual selections", () => {
    const title = "3. БОЙОВЕ ЗАВДАННЯ";
    const files = [document("br", title, title + " Qwerty112235", "10.12.2026")];
    const values = anonymize(files, []).files[0].sheets[0];
    expect(values[0]).toEqual([title]);
    expect(values).toEqual(files[0].sheets[0]);
    expect(anonymize(files, [{ text: "БОЙОВЕ", kind: "other" }]).files[0].sheets[0][0][0]).not.toContain("БОЙОВЕ");
  });

  it("changes only the selected spans, including split names and tabs with exact UTF-16 offsets", () => {
    const raw = "📝 3.1.1. З 18:00\u00a010.12.2026 солдат КОВА\u00adЛЕНКО\u00a0Петро  Миколайович\tмає виконати завдання.\r\nТермін 5 днів.";
    const source = document("br", raw);
    const result = anonymize([source], []).files[0];
    let copy = raw;
    for (const edit of result.edits.slice().reverse()) {
      expect([edit.s, edit.r, edit.c]).toEqual([0, 0, 0]);
      copy = copy.slice(0, edit.start) + edit.text + copy.slice(edit.end);
    }
    expect(copy).toBe(raw.replace("КОВА\u00adЛЕНКО\u00a0Петро  Миколайович","ТЕСТЕНКО-001\u00a0Макет  Прикладович"));
    expect(result.sheets[0][0][0]).toBe(copy);
  });

  it("does not replace task instructions, dates, quantities, legal text, form numbers or contacts", () => {
    const source = document("pbd", "3.3. Хід виконання завдань", "3.1.1. Виконав завдання у повному обсязі.",
      "Провести перевірку з 10:00 по 18:00 12.12.2026. Залучено 3 особи.", "Виконав завдання за планом.",
      "Прим. № 1", "Форма №5.18/КЦ", "Згідно із Законом України «Про оборону України»",
      "Пункт 1.1 Переліку відомостей ЗСУ, що становлять службову інформацію (ПСІ-2026)",
      "Телефон 000-123-45-67", "Посилання https://example.invalid/private", "З 01.01.2027 року – без змін.");
    const fields = table(["Серійний №", "Дата народження", "Телефон", "Примітка"],
      ["ASD991", "01.01.2000", "000-123-45-67", "Відповідно до пункту 2.3."]);
    expect(anonymize([source, fields], []).changes).toBe(0);
  });

  it("restores only the selected occurrence including all parts of one name", () => {
    const name = "КОВАЛЕНКО Петро Миколайович";
    const file = document("word", name + "; " + name, name);
    file.retained = [{ s: 0, r: 0, c: 0, start: 2, end: 7 }];
    const [first, other] = anonymize([file, document("word", name)], []).files;
    expect(first.sheets[0][0][0]).toBe(name + "; " + other.sheets[0][0][0]);
    expect(first.sheets[0][1][0]).toBe(other.sheets[0][0][0]);
    expect(first.edits[0].start).toBe(name.length + 2);
    expect(JSON.stringify(other)).not.toContain(name);
  });

  it("supports a local fallback without Worker and reports both passes", async () => {
    const steps: number[] = [];
    const controller = new AbortController();
    const result = await processLocally(examples, [], (done) => steps.push(done), controller.signal);
    expect(result).toEqual(anonymize(examples, []));
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    controller.abort();
    await expect(processLocally(examples, [], () => {}, controller.signal)).rejects.toThrow("скасовано");
  });
});
