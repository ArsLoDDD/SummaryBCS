import { describe, expect, it } from "vitest";
import { parseEditorPbd } from "./pbdEditorImport";
import { locatePbdPreviewRow } from "./pbdPreviewNavigation";
import { buildPbdDocument, buildPbdPreview, createPbdEvent, createPbdShelling, createPbdWorkspace, pbdDocumentText,
  pbdExportIssues, pbdFileName, PBD_SECTIONS, restorePbdWorkspace, type PbdDay } from "./pbdModel";
import { editorCrewOverview } from "./pbdCrewOverview";
import { parsePbdSource, type ImportedPbdText } from "./pbdSummaryParse";
import template from "./pbdTemplate.json";

const date = "2026-12-10";
function example(filled = true) {
  const day = createPbdWorkspace(date, "Група А").days[date];
  Object.assign(day.values, {
    report_number: "№001", military_unit_short_name: "Відділ Б", recipient: "тестового підрозділу",
    signer_position: "Командир тестового підрозділу\nНазва посади",
    signer_rank: "старший лейтенант", signer_given_name: "Макет", signer_surname: "ПРИКЛАД", arm_number: "0012",
  });
  if (!filled) return day;
  let n = 0;
  for (const section of PBD_SECTIONS) {
    for (const field of section.fields) day.values[field.key] = field.numeric ? String(n++) : "Запис " + field.key + ".";
  }
  Object.assign(day.values, {
    battalion_short_name: "Батальйон В", ksp_name: "Канцелярія", ksp_mgrs: "Умовний запис",
    ksp_locality: "Приклад", ksp_outskirts: "Центр",
    problems: "Перший пункт\nДругий пункт", other_issues: "Нотатка\n\nІнша нотатка",
    flight_operations: "Зі стартової позиції «Архів» екіпажем «Перевірка» у складі:\n- солдат ПРИКЛАД Тест;\n- сержант ЗРАЗОК Ім’я.",
  });
  day.shellings.push({ ...createPbdShelling(), time: "11:23", shellingType: "Тип", target: "Опис", response: "Текст" });
  day.events.push({ ...createPbdEvent("2026-12-09"), time: "20:00", text: "Подія 1.\nДругий рядок." },
    { ...createPbdEvent(date), time: "12:34", text: "Подія 2." });
  return day;
}

// Match the native reader's boundaries for soft line breaks, paragraphs and table cells.
function word(day: PbdDay): ImportedPbdText {
  const { values, shellingRows, blocks } = buildPbdDocument(day);
  const paragraphs = template.paragraphs.flatMap((line) => {
    const key = /^\{\{(\w+)\}\}$/u.exec(line)?.[1];
    if (key && blocks[key]) return blocks[key].map((item) => item.text);
    return line.replace(/\{\{(\w+)\}\}/gu, (_, field: string) => values[field] ?? "");
  });
  const start = paragraphs.indexOf("п/п");
  paragraphs.splice(start, paragraphs.findIndex((p) => p.startsWith("3.3.")) - start,
    "п/п\tЧас обстрілу\tТип обстрілу\tОб’єкт нападу, населений пункт\tНапрямок та характер обстрілу\tВогонь у відповідь, втрати о/с та ОВТ",
    ...shellingRows.map((row, i) => [String(i + 1), ...Object.values(row).map((value) => value || "-")].join("\t")),
    ...(!shellingRows.length ? ["-\t-\t-\t-\t-\t-"] : []), "");
  return { paragraphs, fileName: pbdFileName(day), fingerprint: "sample" };
}

describe("Редагування Word ПБД", () => {
  it("читає вихідні дані в одному абзаці внизу сторінки без зміни підпису чи номера АРМ", () => {
    const day = example();
    const input = word(day);
    const index = input.paragraphs.findIndex((line) => line.startsWith("Надруковано один примірник."));
    const imprint = input.paragraphs.splice(index).join("\n");
    input.paragraphs.push(imprint);
    const parsed = parseEditorPbd(input);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.day.importNotes).toBeUndefined();
    expect(parsed.day.values.arm_number).toBe("0012");
    expect(buildPbdDocument(parsed.day)).toEqual(buildPbdDocument(day));
    input.paragraphs[index] = imprint.replace("Макет ПРИКЛАД", "Інший ВИКОНАВЕЦЬ");
    expect(parsePbdSource(input).author).toBe("Інший ВИКОНАВЕЦЬ");
  });

  it.each([true, false])("відновлює значення шаблону, час подій, таблицю, підпис і вихідні дані (заповнений %s)", (filled) => {
    const original = example(filled);
    const input = word(original);
    const { day, warnings } = parseEditorPbd(input);
    expect(warnings).toEqual([]);
    expect(day.date).toBe(date);
    expect(day.importedWord).toBe(true);
    expect(day.values.unit_short_name).toBe("Група А");
    expect(day.values.military_unit_short_name).toBe("Відділ Б");
    expect(pbdExportIssues(day)).toEqual([]);
    expect(buildPbdDocument(day)).toEqual(buildPbdDocument(original));
    expect(restorePbdWorkspace(JSON.parse(JSON.stringify({ version: 1, selectedDate: date, days: { [date]: day } }))).days[date]).toEqual(day);
    expect(word(original)).toEqual(input);
  });

  it("зберігає подвійне ім’я підписанта в таблиці й в одному рядку", () => {
    const original = example();
    original.values.signer_given_name = "Марія Анна";
    const input = word(original);
    for (const separator of ["\t", " "]) {
      const paragraphs = input.paragraphs.map((line) => line.replace("лейтенант\tМарія", "лейтенант" + separator + "Марія"));
      const { day } = parseEditorPbd({ ...input, paragraphs });
      expect(day.values).toMatchObject({ signer_rank: "старший лейтенант", signer_given_name: "Марія Анна", signer_surname: "ПРИКЛАД" });
    }
  });

  it("підтримує зміну полів і короткий перегляд, не створює вигаданих зв'язків", () => {
    const original = example();
    original.events[0].participants = [{ id: "p", rank: "солдат", fullName: "ЗРАЗОК Макет", position: "", unitName: "", callsign: "" }];
    const { day, warnings } = parseEditorPbd(word(original));
    expect(warnings.join(" ")).toContain("Учасників");
    expect(day.events[0].participants).toEqual([]);
    expect(day.events[0].text).toContain("солдат ЗРАЗОК Макет");
    expect(day.events[1]).toMatchObject({ date, time: "12:34", text: "Подія 2." });
    expect(day.structured).toBeUndefined();
    expect(editorCrewOverview(day, day.values.flight_operations)[0]).toMatchObject({
      crew: "Перевірка", unit: "Група А", position: "Архів", members: ["солдат ПРИКЛАД Тест", "сержант ЗРАЗОК Ім’я"],
    });
    day.values.problems = "Виправлення";
    day.events[1].text = "Зміна опису";
    expect(parsePbdSource(word(day)).sections["8"]).toBe("Виправлення");
    expect(parsePbdSource(word(day)).sections["3.3"]).toContain("Зміна опису");
  });

  it("зберігає уточнення короткої назви в редакторі, а в зведенні залишає код", () => {
    const original = example();
    original.values.unit_short_name = "1 РУБАК ТЕСТ";
    const input = word(original);
    const { day, warnings } = parseEditorPbd(input);
    expect(warnings).toEqual([]);
    expect(buildPbdDocument(day)).toEqual(buildPbdDocument(original));
    expect(parsePbdSource(input).unit).toBe("1 РУБАК");
  });

  it("враховує дату заголовка DOC, зберігає локальні доповнення й не дублює заголовки 8.1 і 8.2", () => {
    const input = word(example());
    input.fileName = "ПБД 11.12.2026.DOC";
    const add = (start: string, text: string) => input.paragraphs.splice(input.paragraphs.findIndex((p) => p.startsWith(start)) + 1, 0, text);
    add("8.1.", "Коментар 1");
    add("8.2.", "Коментар 2");
    add("3.1.", "Нестандартна примітка");
    add("9.", "Примітка до пункту 9");
    input.paragraphs.splice(input.paragraphs.findIndex((p) => p.startsWith("Командир ")), 0,
      "10. ЗАГАЛЬНЕ КІЛЬКІСНО–ЯКІСНЕ СПІВВІДНОШЕННЯ СИЛ І ЗАСОБІВ СТОРІН", "Запис із десятого");
    input.paragraphs.push("Відомості про друк");
    const { day, warnings } = parseEditorPbd(input);
    expect(day.date).toBe(date);
    expect(warnings.join(" ")).toMatch(/Дата .*відрізняється/u);
    expect(warnings.join(" ")).toContain("Фрагментах для перевірки");
    expect(day.values.problems).toContain("Коментар 1\n8.2. Коментар 2");
    expect(pbdDocumentText(day).match(/На рівні Головнокомандувача/gu)).toHaveLength(1);
    expect(day.values.other_issues).toContain("Примітка до пункту 9");
    for (const value of ["Нестандартна примітка", "Запис із десятого", "Відомості про друк"]) {
      expect(day.importNotes).toContain(value);
      expect(pbdDocumentText(day)).not.toContain(value);
    }
    expect(restorePbdWorkspace({ version: 1, selectedDate: date, days: { [date]: day } }).days[date].importNotes).toBe(day.importNotes);
  });

  it("не підмінює невідомі значення нулями, не губить змінені дати й неповні рядки", () => {
    const input = word(example());
    input.paragraphs = input.paragraphs.map((line) => line.replace(/^(Розвідка противника.+)09\.12\.2026/u, "$108.12.2026")
      .replace(/^особового складу – 0/u, "особового складу – уточнюється").replace(/^1\t11:23.+/u, "1\tНеповний рядок"));
    const { day, warnings, targets } = parseEditorPbd(input);
    expect(warnings.join(" ")).toMatch(/3\.2.+3\.3/u);
    const rows = pbdDocumentText(day).split("\n");
    const activity = targets.get(warnings.find((message) => message.startsWith("Пункт 3.3"))!)!;
    expect(rows[locatePbdPreviewRow(rows, buildPbdPreview(day), activity)]).toContain("08.12.2026");
    expect(day.values.flight_operations).toContain("08.12.2026");
    expect(day.values.enemy_actions).toContain("Неповний рядок");
    expect(day.values.enemy_personnel).toBeUndefined();
    expect(day.values.enemy_irreversible).toBe("1");
    expect(day.importNotes).toContain("уточнюється");
    expect(day.values.other_issues).toEqual(example().values.other_issues);
  });

  it("розпізнає адресата і розгорнуту назву в 6.2 без перенесення фрагментів до пункту 9", () => {
    const original = example();
    original.values.equipment_losses_details = "-Відсутні.";
    const input = word(original);
    input.paragraphs = input.paragraphs.map((line) => line.replace("через групу планування", "через групу бойового управління")
      .replace("Втрати ОВТ Група А за період", "Втрати ОВТ Група А Відділ Б за період"));
    const { day } = parseEditorPbd(input);
    expect(day.importNotes).toBeUndefined();
    expect(day.values.recipient).toBe(original.values.recipient);
    expect(day.values.equipment_losses_details).toBe("-Відсутні.");
    expect(day.values.other_issues).toBe(original.values.other_issues);
    expect(parseEditorPbd(word(day)).day.values).toEqual(day.values);
  });

  it("прибирає лише підтверджені службові фрагменти зі старого Word, чернетки й зведення", () => {
    const day = example();
    const question = "Справжня примітка\n[Додаток]\nТекст користувача.";
    const address = "Командиру тестового підрозділу (через групу бойового управління штабу)";
    const caption = "Втрати ОВТ Група А Відділ Б за період 18:01 год 09.12.2026 по 18:00 год 10.12.2026:";
    day.importedWord = true;
    delete day.values.recipient;
    delete day.values.equipment_losses_details;
    day.values.other_issues = [question, "", "[Заголовок]", "", address, "", "[6.2]", caption, "", "-Відсутні."].join("\n");
    const input = word(day);
    const restored = restorePbdWorkspace({ version: 1, selectedDate: date, days: { [date]: day } }).days[date];
    for (const result of [restored, parseEditorPbd(input).day]) {
      expect(result.values.recipient).toBe("тестового підрозділу");
      expect(result.values.other_issues).toBe(question);
      expect(result.values.equipment_losses_details).toBe("-Відсутні.");
      expect(result.importNotes).toContain(address);
      expect(result.importNotes).toContain(caption);
      expect(pbdDocumentText(result)).not.toMatch(/\[Заголовок\]|\[6\.2\]/u);
      expect(parseEditorPbd(word(result)).day.values.other_issues).toBe(question);
    }
    const source = parsePbdSource(input);
    expect(source.sections["9"]).toBe(question);
    expect(source.sections["6.2"]).toMatch(/:\n-Відсутні\.$/u);
    expect(JSON.stringify(source)).not.toContain(address);
  });

  it("не прибирає чужий підрозділ, інший період або звичайну примітку в дужках", () => {
    const original = example();
    original.values.other_issues = [
      "[Заголовок]", "Назва додатка", "[6.2]",
      "Втрати ОВТ Група АА за період 18:01 год 09.12.2026 по 18:00 год 10.12.2026:", "-Відсутні.",
      "[6.2]", "Втрати ОВТ Група А за період 18:01 год 08.12.2026 по 18:00 год 09.12.2026:", "-Відсутні.",
    ].join("\n");
    const input = word(original);
    expect(parseEditorPbd(input).day.values.other_issues).toBe(original.values.other_issues);
    expect(parsePbdSource(input).sections["9"]).toBe(original.values.other_issues);
  });

  it("відхиляє зведений або невалідний документ замість створення неповної копії", () => {
    const input = word(example());
    const changed = (pattern: string, replacement: string) => parseEditorPbd({
      ...input, paragraphs: input.paragraphs.map((p) => p.replace(pattern, replacement)),
    });
    expect(() => changed("Форма 5.18", "Форма №5.18/КЦ")).toThrow(/Зведений/u);
    expect(() => changed("10.12.2026", "31.11.2026")).toThrow(/дата/u);
    expect(() => changed("Перший пункт", "x".repeat(32_768))).toThrow(/32 767/u);
    expect(() => parseEditorPbd({ ...input, paragraphs: template.paragraphs })).toThrow(/шаблон/u);
  });
});
