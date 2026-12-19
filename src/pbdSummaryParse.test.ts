import { describe, expect, it } from "vitest";
import { buildPbdDocument, createPbdWorkspace, pbdFileName } from "./pbdModel";
import { parsePbdSource, type ImportedPbdText } from "./pbdSummaryParse";
import template from "./pbdTemplate.json";

const title = "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ №5 командира Рота А Група Б, КСП — офіс 18:00 год 11.12.2026.";
const eight = "8. ПРОБЛЕМНІ ПИТАННЯ:";
const nine = "9. ІНШІ ПИТАННЯ:";
const source = (paragraphs: string[], fileName = "ПБД 11.12.2026.docx"): ImportedPbdText => ({
  fileName, fingerprint: "sample-fingerprint", paragraphs,
});

function editorFile() {
  const values: Record<string, string> = {
    report_date: "11.12.2026", report_number: "№5",
    unit_short_name: "Рота А", military_unit_short_name: "Група Б",
    problems: "Папір\nКартридж", other_issues: "Перевірити бланки.",
    signer_position: "Начальник\nканцелярії", signer_rank: "Підписант",
    signer_given_name: "Тест", signer_surname: "ТЕСТ",
    ammunition_expenses: "Рядок 7.",
  };
  const paragraphs = template.paragraphs.map((line) => line.replace(/\{\{(\w+)\}\}/gu, (_, key: string) => values[key] ?? "0"));
  // The DOCX reader emits one tab-separated paragraph per row.
  const from = paragraphs.indexOf("п/п");
  paragraphs.splice(from, paragraphs.findIndex((line) => line.startsWith("3.3.")) - from,
    "№\tA\tB\tC\tD\tE", "1\t\t2\t3\t4\t", "");
  return source(paragraphs);
}

describe("Word report structure", () => {
  it("round-trips editor fields with an eleven-item list in section 9 and both export and archive names", () => {
    const date = "2026-12-17";
    const day = createPbdWorkspace(date, "Відділ А").days[date];
    const notes = Array.from({ length: 11 }, (_, i) => (i + 1) + ". Аркуш " + (i + 1)).join("\n");
    Object.assign(day.values, { military_unit_short_name: "Архів", problems: "Опис бланків.", other_issues: notes });
    const { values } = buildPbdDocument(day);
    const paragraphs = template.paragraphs.map((line) => line.replace(/\{\{(\w+)\}\}/gu, (_, key: string) => values[key] ?? "0"));
    for (const fileName of [pbdFileName(day), "ПБД 17.12.2026.docx"]) {
      const result = parsePbdSource(source(paragraphs, fileName));
      expect(result).toMatchObject({ date, unit: "Відділ А", warnings: [], sections: { "8": "Опис бланків.", "9": notes } });
      const combined = [...paragraphs.slice(0, paragraphs.indexOf(notes) + 1), "10. ЗАГАЛЬНЕ КІЛЬКІСНО–ЯКІСНЕ СПІВВІДНОШЕННЯ СИЛ І ЗАСОБІВ СТОРІН"];
      expect(() => parsePbdSource(source(combined, fileName))).toThrow(/Зведений ПБД/u);
    }
  });

  it("handles inline text with automatic numbering and Word soft breaks inside captions", () => {
    const file = editorFile();
    file.paragraphs = file.paragraphs.map((p) => p
      .replace("8. ПРОБЛЕМНІ ПИТАННЯ:", "ПРОБЛЕМНІ ПИТАННЯ: Опис на тому ж рядку.")
      .replace("3.2.\u00a0За свої війська", "3.2.\u00a0За свої\nвійська")
      .replace("9.\u00a0ІНШІ ПИТАННЯ:", "9.\u00a0ІНШІ\r\nПИТАННЯ:"));
    const result = parsePbdSource(file);
    expect(result.warnings).toEqual([]);
    expect(result.sections["7"]).toBe("Рядок 7.");
    expect(result.sections["8"]).toBe("Опис на тому ж рядку.\nПапір\nКартридж");
    expect(result.sections["9"]).toBe("Перевірити бланки.");
    expect(result.sections["3.2"]).toContain("№\tA\tB\tC\tD\tE");
  });

  it.each(["2026-12-11", "11.12.2026 р.", "11.12.2026 року"])("strips the signature with a %s date", (date) => {
    const file = editorFile();
    file.paragraphs = file.paragraphs.map((p) => p.replaceAll("11.12.2026", date));
    const result = parsePbdSource(file);
    expect(result.date).toBe("2026-12-11");
    expect(result.sections["9"]).toBe("Перевірити бланки.");
  });

  it("uses the editor headings, keeps all rows and omits the role, signature, imprint and unused subheadings", () => {
    const file = editorFile();
    const result = parsePbdSource(file);
    expect(result).toMatchObject({ unit: "Рота А", date: "2026-12-11", fingerprint: file.fingerprint,
      fileName: file.fileName, warnings: [] });
    expect(Object.keys(result.sections)).toHaveLength(18);
    expect(result.sections["3.2"]).toContain("№\tA\tB\tC\tD\tE\n1\t\t2\t3\t4\t");
    expect(result.sections["7"]).toBe("Рядок 7.");
    expect(result.sections["8"]).toBe("Папір\nКартридж");
    expect(result.sections["9"]).toBe("Перевірити бланки.");
    expect(JSON.stringify(result.sections)).not.toMatch(/Надруковано|ТЕСТ|канцелярії|Підписант|№5/u);
  });

  it("handles split titles, visible or automatic numbering and notes entered on a heading line", () => {
    const result = parsePbdSource(source([
      title.replace("БОЙОВЕ", "\nБОЙОВЕ").replace("ДОНЕСЕННЯ", "ДОНЕСЕННЯ\u00a0"),
      "7. " + template.paragraphs.find((line) => line.startsWith("ВИТРАТИ ")),
      "Розділ сім", eight + " Кошторис", "8.1. На рівні Головнокомандувача ЗС України",
      "Коментар", "8.2. На рівні Командувача УОС", nine, "Текст", "", "Інший абзац",
    ], "Підсумкове бойове донесення_Рота А_11.12.2026.docx"));
    expect(result.unit).toBe("Рота А");
    expect(result.sections["7"]).toBe("Розділ сім");
    expect(result.sections["8"]).toContain("Кошторис\n8.1.");
    expect(result.sections["8"]).toContain("\nКоментар");
    expect(result.sections["8"]).not.toContain("8.2.");
    expect(result.sections["9"]).toBe("Текст\n\nІнший абзац");
    expect(result.warnings.join(" ")).toContain("Не розпізнано");
  });

  it("prefers the title over a renamed file and keeps numbered notes and dates intact", () => {
    const result = parsePbdSource(source([title, eight, "1. Завдання", "09.12.2026", nine, "Текст"],
      "Підсумкове бойове донесення_Рота Б_15.01.2027.docx"));
    expect(result.unit).toBe("Рота А Група Б");
    expect(result.date).toBe("2026-12-11");
    expect(result.sections["8"]).toBe("1. Завдання\n09.12.2026");
    expect(result.warnings.join(" ")).toMatch(/Дата.*Назва підрозділу/u);
  });

  it("does not drop section nine from compact exports without blank paragraphs", () => {
    const file = editorFile();
    file.paragraphs = file.paragraphs.filter(Boolean);
    expect(parsePbdSource(file).sections["9"]).toBe("Перевірити бланки.");
  });

  it("keeps quoted copy details in the body without truncating the following sections", () => {
    const file = editorFile();
    const index = file.paragraphs.findIndex((s) => s.startsWith("8.1."));
    file.paragraphs.splice(index, 0, "Надруковано один примірник.", "Додатковий запис.");
    const parsed = parsePbdSource(file);
    expect(parsed.sections["8"]).toContain("Надруковано один примірник.\nДодатковий запис.");
    expect(parsed.sections["9"]).toBe("Перевірити бланки.");
  });

  it("preserves a numbered list item before section nine and a standalone date in the text", () => {
    const result = parsePbdSource(source([title, eight, "10. Додатковий запис", nine, "Акт", "", "Реєстр", "11.12.2026"]));
    expect(result.sections["8"]).toBe("10. Додатковий запис");
    expect(result.sections["9"]).toBe("Акт\n\nРеєстр\n11.12.2026");
  });

  it("excludes a plain signature even when Word has replaced its tabs with spaces", () => {
    const result = parsePbdSource(source([title, nine, "Запис", "Посада", "Звання Ім’я ТЕСТ", "11.12.2026", "Надруковано один примірник."]));
    expect(result.sections["9"]).toBe("Запис");
  });

  it.each([
    source([]), source(template.paragraphs), source([title]),
    source(["Інший документ", eight, "Текст"]),
    source([title.replace("11.12.2026", "31.02.2026"), eight, "Текст"]),
    source([title.replace("11.12.2026", ""), eight, "11.12.2026"]),
    source([title, eight, eight]), source([title, eight, nine, "10. Загальний розділ"]),
    source([title, eight], "Чуже.xlsx"),
  ])("rejects unsupported files, templates, summaries and invalid input %#", (file) => {
    expect(() => parsePbdSource(file)).toThrow();
  });
});
