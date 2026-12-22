import { describe, expect, it } from "vitest";
import { mergeSummaryTable } from "./pbdSummaryTable";
import { buildPbdSectionFacts, createPbdSectionFacts } from "./pbdSectionFacts";
import template from "./pbdTemplate.json";

const index = template.paragraphs.indexOf("{{enemy_actions}}");
const intro = template.paragraphs[index - 1];
const caption = template.paragraphs[index + 1];
const header = "п/п\tДата\tЗаява\tВідділ\tАвтор\tПримітка";
const blank = "-\t-\t-\t-\t-\t-";
const a = "1\tПн\tАркуш\tКанцелярія\t\t";
const b = "2\tВт\tЗапит\t\tАвтор\tОгляд";
const form = (body: string, ...rows: string[]) => [intro, body, caption, header, ...rows].join("\n");
const shellingHeader = [
  "п/п", "Час обстрілу", "Тип обстрілу", "Об’єкт нападу, населений пункт",
  "Напрямок та характер обстрілу", "Вогонь у відповідь, втрати о/с та ОВТ",
].join("\t");
const none = "Противник за поточну добу не здійснював обстріли.";
const standard = (body: string, row = blank) => form(body, row).replace(header, shellingHeader);
function edited(values: string[], text = "Пояснення.") {
  const facts = createPbdSectionFacts();
  facts.active.enemy_actions = true;
  const [rocketStrikes, airStrikes, va, sha, aa] = values;
  facts.enemyActions = { rocketStrikes, airStrikes, va, sha, aa, assault: "yes", assaultText: text };
  return buildPbdSectionFacts(facts, {}).values.enemy_actions!;
}

describe("section 3.2 document layout", () => {
  it("formats compact counters and replaces standard all-dash tables with a single battalion statement", () => {
    const body = edited(["0", "0", "0", "0", "0"]);
    const compact = standard(body.replaceAll("; ", ";"));
    const alternate = standard(body, blank.replaceAll("-", "–")).replace("’", "'").replace("п/п", "№ з/п");
    const merged = [intro, body, none].join("\n");
    expect(mergeSummaryTable([compact, alternate])).toEqual({ text: merged });
    expect(mergeSummaryTable([merged, compact, merged])).toEqual({ text: merged });
  });

  it("preserves rows from other reports and handles compact conflicting counts", () => {
    const first = edited(["1", "3", "1", "2", "0"]).replaceAll("; ", ";");
    const second = edited(["1", "3", "2", "1", "0"]);
    const result = mergeSummaryTable([standard(first), standard(second, a), none, standard(first, a)]);
    expect(result.text).toBe(standard(edited(["1", "3", "—", "—", "0"]), a + "\n2" + a.slice(1)));
    expect(result.warning).toContain("ВА (1 / 2), ША (2 / 1)");
  });

  it.each(["", standard("", "-\t-\t\t-\t-\t-"), standard("", "\t\t\t\t\t"), standard("", ""), caption])(
    "does not infer a battalion-wide negative from an omitted or incomplete source %#", (other) => {
      const result = mergeSummaryTable([standard("Пояснення."), other]);
      expect(result.text).toContain(shellingHeader);
      expect(result.text).not.toContain(none);
      expect(result.warning).toMatch(/не всі підрозділи/u);
    },
  );

  it("preserves contradictory evidence within one source for review", () => {
    const conflicting = standard(none, a);
    const result = mergeSummaryTable([conflicting]);
    expect(result.text).toBe(conflicting);
    expect(result.warning).toMatch(/супереч/u);
  });

  it("shares both captions and the six-column header without dropping identical data rows", () => {
    const first = form("Запис А", a, b);
    const second = form("Запис Б", a).replace(/\n/gu, "\r\n");
    expect(mergeSummaryTable([first, second])).toEqual({
      text: form("Запис А\nЗапис Б", a, b, "3" + a.slice(1)),
    });
  });

  it("recognizes an ordinal header without the template captions and retains trailing empty cells", () => {
    const block = header.replace("п/п", "№") + "\n" + a;
    expect(mergeSummaryTable([block, block]).text).toBe(block + "\n2" + a.slice(1));
  });

  it("keeps a single placeholder when all forms are blank and removes placeholders next to real rows", () => {
    const empty = form("Без змін.", blank);
    expect(mergeSummaryTable([empty, empty])).toEqual({ text: empty });
    expect(mergeSummaryTable([empty, form("Без змін.", a)])).toEqual({ text: form("Без змін.", a) });
  });

  it("retains distinct numeric statements for review and does not invent a total", () => {
    const first = "заяв - 3;\nаркушів - 5 (А - 1; Б - 4);\nДані перевірені.";
    const second = "заяв - 3;\nаркушів - 5 (А - 2; Б - 3);\nДані перевірені.";
    const result = mergeSummaryTable([form(first, blank), form(first, blank), form(second, blank)]);
    expect(result.text).toBe(form(first + "\n" + second, blank));
    expect(result.warning).toMatch(/Звірте/u);
    expect(mergeSummaryTable([first, first])).toEqual({ text: first });
  });

  it("renders the editor's two counter rows once even if the authors added different notes", () => {
    const numbers = ["0", "0", "0", "0", "0"];
    const first = edited(numbers, "Абзац А.");
    const second = edited(numbers, "Абзац Б.");
    expect(mergeSummaryTable([form(first, blank), form(second, a), form(first, blank)])).toEqual({
      text: form(first + "\nАбзац Б.", a),
    });
  });

  it("marks just the inconsistent fields and preserves each distinct source value, including omissions", () => {
    const first = edited(["0", "4", "1", "3", ""]);
    const second = edited(["0", "4", "2", "2", "0"]);
    const files = [form(first, a), form(second, blank), form(second, blank)];
    const snapshot = [...files];
    const result = mergeSummaryTable(files);
    const expected = edited(["0", "4", "—", "—", "—"]);
    expect(result.text).toBe(form(expected, a));
    expect(result.warning).toMatch(/Звірте/u);
    expect(result.warning).toContain("ВА (1 / 2), ША (3 / 2), АА (— / 0)");
    expect(files).toEqual(snapshot);
  });

  it("leaves nonstandard and partial input untouched and drops only standalone no-change notes", () => {
    const full = edited(["1", "2", "1", "0", "1"]);
    const firstLine = full.split("\n")[0];
    expect(mergeSummaryTable([firstLine, "Без змін."]).text).toBe(firstLine);
    expect(mergeSummaryTable(["Без змін.", full]).text).toBe(full);
    expect(mergeSummaryTable(["Без змін.", "Запис А.", "Без змін. Примітка."]).text)
      .toBe("Запис А.\nБез змін. Примітка.");
    expect(mergeSummaryTable(["Без змін.", "без змін"])).toEqual({ text: "Без змін." });
  });

  it("combines equivalent Word ordinal headers and smart dashes without losing conflicts or notes", () => {
    const first = edited(["1", "2", "1", "0", "1"], "Перший абзац.");
    const second = edited(["1", "2", "0", "1", "1"], "Другий абзац.").replaceAll(" - ", "\u00a0–  ").replace(";\n", "; \n");
    const other = form(second, a).replace("п/п\t", "№ з/п\t");
    const result = mergeSummaryTable([form(first, a), other]);
    const expected = edited(["1", "2", "—", "—", "1"], "Перший абзац.\nДругий абзац.");
    expect(result.text).toBe(form(expected, a, "2" + a.slice(1)));
    expect(result.warning).toContain("ВА (1 / 0), ША (0 / 1)");
  });

  it("warns when a source omitted its table even if another file has the same caption with a table", () => {
    const result = mergeSummaryTable([intro + "\nЗапис А\n" + caption, form("Запис Б", a)]);
    expect(result.text).toBe(form("Запис А\nЗапис Б", a));
    expect(result.warning).toMatch(/без самої таблиці/u);
  });

  it("distinguishes blanks from zero when all reports leave the same field empty", () => {
    const counters = edited(["1", "0", "", "0", "0"]);
    const result = mergeSummaryTable([form(counters, blank), form(counters, blank)]);
    expect(result.text).toBe(form(counters, blank));
    expect(result.warning).toMatch(/незаповнен/iu);
  });

  it("flags partial manual counter rows conflicting with a standard form", () => {
    const first = edited(["1", "2", "1", "0", "1"]);
    const second = edited(["3", "2", "1", "0", "1"]).split("\n")[0];
    const result = mergeSummaryTable([form(first, blank), form(second, a)]);
    expect(result.text).toBe(form(first + "\n" + second, a));
    expect(result.warning).toMatch(/Звірте/u);
  });

  it("recognizes captions on the first line and keeps text after the table", () => {
    const file = form("А", a).replace(intro + "\n", intro.toLowerCase() + " ");
    const text = mergeSummaryTable([file + "\nПід таблицею.", form("Б", blank)]);
    expect(text).toEqual({ text: form("А\nБ", a) + "\nПід таблицею." });
  });

  it("leaves manual identifiers alone and warns before export", () => {
    const manual = a.replace(/^1/u, "17-А");
    const result = mergeSummaryTable([form("А", a), form("Б", manual)]);
    expect(result.text).toBe(form("А\nБ", a, manual));
    expect(result.warning).toMatch(/нумерацію/u);
  });

  it.each([header.replace("Заява", "Категорія") + "\n" + b, a, "1\t2\t3", header + "\nЗапис\n" + a])(
    "keeps original paragraphs on an incompatible schema %#", (other) => {
      const first = form("Абзац", a);
      const result = mergeSummaryTable([first, other]);
      expect(result.text).toBe(first + "\n\n" + other);
      expect(result.warning).toBeTruthy();
    });

  it("does not generate headings when none were supplied", () => {
    expect(mergeSummaryTable(["", "   "])).toEqual({ text: "" });
    expect(mergeSummaryTable(["А", "Б"])).toEqual({ text: "А\nБ" });
    expect(mergeSummaryTable([caption]).warning).toBeTruthy();
  });
});
