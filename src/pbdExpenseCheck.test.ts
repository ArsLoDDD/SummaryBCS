import { describe, expect, it } from "vitest";
import { bkKey, checkExpenses, cleanExpenseNames, expenseWeightRanges, readBkItems } from "./pbdExpenseCheck";

const a = "БК-ТЕСТ-001";
const b = "БК-ТЕСТ-002";
const title = "7. ВІДОМОСТІ ЩОДО ВИТРАТ БОЄПРИПАСІВ, ІНЖЕНЕРНИХ ТА АВІАЦІЙНИХ ЗАСОБІВ УРАЖЕННЯ:";
const event = "1) 08:30 (19.12.2026), ТИП-ТЕСТ-001: «БПЛА-ТЕСТ-001», s/n: SN-TEST-008; б\\к: ";

describe("BK fragments in PBD lines", () => {
  it("returns exact original UTF-16 offsets for mixed names, amounts and weights", () => {
    const name = 'ЗР 1.2 "Тест-Е"';
    const line = "🔹 " + event + name + ": 1200г; Б/К: «" + a + "»: 1,2 кг — 2 шт.";
    const items = readBkItems(line, false);
    expect(items.map((part) => line.slice(part.start, part.end))).toEqual([name, a]);
    expect(items.map((part) => line.slice(part.weightStart, part.weightEnd))).toEqual([": 1200г", ": 1,2 кг"]);
    expect(items.map((part) => part.count)).toEqual([1, 2]);
    expect(items.every((part) => part.labelled)).toBe(true);
    expect(bkKey(name)).toBe(bkKey("зр 1,2«Тест‑Е»"));
    expect(bkKey(name)).not.toBe(bkKey("зр 1.3«Тест‑Е»"));
  });

  it("removes only labelled weight suffixes and keeps source line breaks, punctuation and quantities", () => {
    const input = ["Вага: 1200г.", event + a + ": 1200г.", "БК: «Тест 42» : 1.2 kg, 2 шт.; б/к: " + b + ": 450 г;", "Опис: Тест: 700 г."].join("\r\n");
    const expected = ["Вага: 1200г.", event + a + ".", "БК: «Тест 42», 2 шт.; б/к: " + b + ";", "Опис: Тест: 700 г."].join("\r\n");
    expect(cleanExpenseNames(input)).toBe(expected);
    expect(cleanExpenseNames(expected)).toBe(expected);
    expect(expenseWeightRanges(input).map(({ from, to }) => input.slice(from, to))).toEqual([": 1200г", " : 1.2 kg", ": 450 г"]);
  });

  it("recognizes list numbering, table rows, repeated labels and inline captions", () => {
    const line = title + " 1. " + a + " – 2 шт.; 2)\u00a0«" + b + "» -1шт.; 3\tТест 3\t4";
    const parts = readBkItems(line, true);
    expect(parts.map((p) => [line.slice(p.start, p.end), p.count])).toEqual([[a, 2], [b, 1], ["Тест 3", 4]]);
    expect(readBkItems(title, true)).toEqual([]);
    expect(readBkItems("ВИТРАТИ БОЄПРИПАСІВ, ІНЖЕНЕРНИХ ТА АВІАЦІЙНИХ ЗАСОБІВ УРАЖЕННЯ:", true)).toEqual([]);
    expect(readBkItems("Б\\К: 1200г.", false)).toEqual([]);
  });

  it("distinguishes a numeric suffix, a separate amount and an unrelated table remark", () => {
    for (const line of ["БК: Тест 42 — 2 шт.: 1200г.", "б/к: Тест 42: 1200г. -2шт.", "БК: Тест 42\t2 шт.\tКоментар"]) {
      const [part] = readBkItems(line, false);
      expect(line.slice(part.start, part.end)).toBe("Тест 42");
      expect(part.count).toBe(2);
    }
    const line = "БК: Назва\tПримітка";
    const [item] = readBkItems(line, false);
    expect(line.slice(item.start, item.end)).toBe("Назва");
    expect(readBkItems("б/к: не заповнено.", false)).toEqual([]);
  });

  it("handles successive aliases after one label on a line", () => {
    const detail = event + a + ": 1200г, " + b + ": 1200г.";
    expect(cleanExpenseNames(detail)).toBe(event + a + ", " + b + ".");
    expect(checkExpenses(detail, a + "-1шт., " + b + " – 1 шт.")).toEqual([]);
  });

  it("does not interpret ordinals, dates and numeric model suffixes as quantities", () => {
    const line = event + "ТЕСТ-1.5-А: 350 г.";
    expect(readBkItems(line, false).map((p) => [line.slice(p.start, p.end), p.count])).toEqual([["ТЕСТ-1.5-А", 1]]);
    expect(readBkItems("1. БК: ТЕСТ-1.5-А: 350 г.", true)[0].count).toBeUndefined();
    expect(readBkItems("2. БК: ТЕСТ 2", true)[0].count).toBeUndefined();
  });
});

describe("PBD section 7 reconciliation", () => {
  it("counts every occurrence, handles mixed quantity conventions and matches the cleaned version", () => {
    const detail = [event + a + ": 1200г;", event + a + ";", "б / к: " + b + " – 3шт.; БК: " + b + " × 2 од."].join("\n");
    const ledger = [title, "1. " + a + " – 2 шт.;", "2. б/к: «" + b + "» — 2шт.", "3. " + b + " – 3 од."].join("\n");
    expect(checkExpenses(detail, ledger)).toEqual([]);
    expect(checkExpenses(cleanExpenseNames(detail), ledger)).toEqual([]);
    expect(checkExpenses(detail, ledger.replace("3 од.", "4 од."))).toMatchObject([
      { section: "7", lineNumber: 3, message: expect.stringMatching(/БК-ТЕСТ-002.*5 шт.*6 шт/u) },
    ]);
  });

  it("matches a multiword name with quotes and numbers before or after the count", () => {
    const detail = event + 'ЗР 1.2 "Тест-Е": 1200г.';
    for (const ledger of ["ЗР 1.2«Тест-Е» -1шт;", "1 од. ЗР 1,2 «ТЕСТ‑Е».", "1\tЗР 1.2 «Тест-Е»\t1"]) {
      expect(checkExpenses(detail, ledger)).toEqual([]);
    }
  });

  it("reports exact source text, one-based physical lines, missing names and unexpected BKs", () => {
    const d = "  " + event + a + "; ";
    const l = "2. " + b + " – 1 шт.";
    const issues = checkExpenses("\r\n\r\n" + d, title + "\n" + l);
    expect(issues).toMatchObject([
      { line: d, section: "3.3", lineNumber: 3, message: expect.stringContaining(a) },
      { line: l, section: "7", lineNumber: 2, message: expect.stringContaining(b) },
    ]);
    expect(checkExpenses(d, l.replace(b, a))).toEqual([]);
    expect(checkExpenses("", "БК: Тест 4 – 4 шт.")).toMatchObject([{ section: "7", lineNumber: 1 }]);
    expect(checkExpenses(d, "Відсутні.")).toMatchObject([{ section: "3.3", lineNumber: 1 }]);
  });

  it("does not attribute other supplies or unlabelled figures to BKs", () => {
    const other = "1. Папір – 5 шт.\nБПЛА-ТЕСТ-001 – 1 шт.\n2. Блок – 1 од.\nВсього – 7 шт.";
    expect(checkExpenses("00:30 (18.12.2026), тест; s/n: SN-TEST-003;", other)).toEqual([]);
    expect(checkExpenses("Без змін.", "Відсутні.")).toEqual([]);
    expect(checkExpenses("б/к: відсутні.", "Відсутні.")).toEqual([]);
    expect(checkExpenses("БК: " + a + " — 0 шт.", "Відсутні.")).toEqual([]);
    expect(checkExpenses("БК: " + a + " (2 шт.)", a + " – 2 шт.")).toEqual([]);
    expect(checkExpenses(event + a, other + "\n" + a + " – 1 шт.")).toEqual([]);
  });

  it("never cancels mismatches in one source against the opposite discrepancy in another", () => {
    const one = event + a, two = event + a + " – 2 шт.";
    const l1 = a + " – 2 шт.", l2 = a + " – 1 шт.";
    expect(checkExpenses(one, l1)).toHaveLength(1);
    expect(checkExpenses(two, l2)).toHaveLength(1);
    expect(checkExpenses(one + "\n" + two, l1 + "\n" + l2)).toEqual([]);
  });

  it("flags unreadable amounts and labels rather than reporting a successful match", () => {
    expect(checkExpenses(event + a, a)).toMatchObject([{ section: "7", message: expect.stringContaining("кількість") }]);
    expect(checkExpenses(event + "1200г.", "Відсутні")).toMatchObject([{ section: "3.3", message: expect.stringContaining("назву") }]);
    expect(checkExpenses(event + a + "; БК: 1200 г.", a + " – 1 шт.")).toMatchObject([{ section: "3.3" }]);
    expect(checkExpenses(event + a + " — 1,5 шт.", a + " – 5 шт.")).not.toEqual([]);
    expect(checkExpenses(event + a + " — 2–3 шт.", a + " – 3 шт.")).not.toEqual([]);
  });
});
