import { describe, expect, it } from "vitest";
import template from "./pbdTemplate.json";
import { totalFormLines } from "./pbdSummaryTotals";

const date = "2027-01-01";
const range = (from: string, to: string) => template.paragraphs
  .slice(template.paragraphs.findIndex((p) => p.startsWith(from)), template.paragraphs.findIndex((p) => p.startsWith(to)))
  .slice(1).filter(Boolean).join("\n");
const bodies = {
  "1": range("1.", "2."),
  "6.1": range("6.1.", "6.2."),
  "6.2": range("6.2.", "ВИТРАТИ "),
};
type FormId = keyof typeof bodies;
function fill(id: FormId, multiplier: number, unit = "") {
  let i = 0;
  const body = bodies[id].split("\n").filter((line) => unit || !line.includes("{{unit_short_name}}") && !line.includes("{{equipment_losses_details}}"));
  return body.join("\n")
    .replaceAll("{{period_start_date}}", "31.12.2026")
    .replaceAll("{{period_end_date}}", "01.01.2027")
    .replaceAll("{{unit_short_name}}", unit)
    .replaceAll("{{equipment_losses_details}}", "Примітка " + unit)
    .replace(/\{\{[a-z_]+\}\}/gu, () => String(++i * multiplier));
}

describe("Fixed Word form totals", () => {
  it.each(["1", "6.1", "6.2"] as const)("sums each slot of %s independently for 100 forms, leaving dates and boilerplate untouched", (id) => {
    const input = Array.from({ length: 100 }, (_, i) => fill(id, i + 1));
    const output = totalFormLines(id, input, date);
    expect(output?.text).toBe(fill(id, 5050));
    expect(output?.incomplete).toBe(false);
    expect(output?.extra).toEqual(input.map(() => ""));
  });

  it("keeps the individual authored detail paragraphs and ignores numbers in free text", () => {
    const a = fill("6.2", 2, "А");
    const b = fill("6.2", 4, "Б") + "\nДодаток № 195\n\nПримітка 15";
    const result = totalFormLines("6.2", [a, b], date);
    expect(result?.text).toBe(fill("6.2", 6));
    expect(result?.extra).toEqual([a.slice(fill("6.2", 2).length).trim(), b.slice(fill("6.2", 4).length).trim()]);
  });

  it("keeps inserted paragraphs, exact duplicate labels, and normalizes Word spaces", () => {
    const a = fill("1", 1);
    const label = a.split("\n")[0];
    const b = fill("1", 2).replace(label, label + "\n" + label + "\nПримітка\n").replaceAll(" ", "\u00a0");
    const result = totalFormLines("1", [a, b], date);
    expect(result?.text).toBe(fill("1", 3));
    expect(result?.extra[1].replaceAll("\u00a0", " ")).toBe(label + "\nПримітка");
  });

  it("does not assume missing boilerplate is present and retains revised text", () => {
    const a = fill("1", 1);
    const original = a.split("\n")[0];
    const b = a.replace(original, "Інший висновок");
    const result = totalFormLines("1", [a, b], date);
    expect(result?.text).not.toContain(original);
    expect(result?.extra[0]).toContain(original);
    expect(result?.extra[1]).toContain("Інший висновок");
  });

  it("keeps a dash unknown even alongside an explicit zero or number", () => {
    const a = fill("6.1", 1);
    const b = a.replace(" 1 ", " — ");
    const result = totalFormLines("6.1", [a, b, fill("6.1", 0)], date);
    expect(result?.text).toBe(fill("6.1", 2).replace(" 2 ", " — "));
    expect(result?.incomplete).toBe(true);
    expect(totalFormLines("6.1", [b, b], date)?.incomplete).toBe(true);
    expect(totalFormLines("6.1", [fill("6.1", 0)], date)?.incomplete).toBe(false);
  });

  it("requires the correct calendar period for both the form and detail caption", () => {
    for (const id of ["6.1", "6.2"] as const) {
      const form = fill(id, 2, "А");
      expect(totalFormLines(id, [form.replace("31.12.2026", "01.01.2027")], date)).toBeNull();
      expect(totalFormLines(id, [form.replace("01.01.2027", "02.01.2027")], date)).toBeNull();
    }
  });

  it("does not silently total an altered detail caption covering a different period", () => {
    const a = fill("6.2", 1, "А");
    const b = fill("6.2", 2, "Б");
    const wrongDay = b.replace("31.12.2026", "30.12.2026");
    for (const altered of [
      wrongDay.replace("Втрати ОВТ", "ВТРАТИ ОВТ"),
      wrongDay.replace("за період ", "за період з "),
      wrongDay.replace("Втрати", "Втра\u00adти"),
    ]) expect(totalFormLines("6.2", [a, altered], date)).toBeNull();
  });

  it("does not fill a missing numeric row from a later free-text detail record", () => {
    const a = fill("6.2", 1, "А");
    const b = fill("6.2", 2, "Б");
    const last = fill("6.2", 2).split("\n").at(-1)!;
    const misplaced = b.replace(last + "\n", "") + "\n" + last;
    expect(totalFormLines("6.2", [a, misplaced], date)).toBeNull();
    expect(totalFormLines("6.2", [a, b.replace("Втрати ОВТ", "ВТРАТИ ОВТ")], date)?.text).toBe(fill("6.2", 3));
  });

  it("falls back on unknown sections, malformed slots, missing or repeated rows and unsafe additions", () => {
    const a = fill("6.1", 1);
    const [first, ...rest] = a.split("\n");
    for (const b of ["", rest.join("\n"), a + "\n" + first, first + "\n" + a, a.replace(" 1 ", " 1.5 "),
      a.replace(" 1 ", "  "), a.replace(" 1 ", " -2 "), a.replace(" 1 ", " 9007199254740991 ")]) {
      expect(totalFormLines("6.1", [a, b], date)).toBeNull();
    }
    expect(totalFormLines("6.1", [a], "2026-02-30")).toBeNull();
    expect(totalFormLines("6.1", [], date)).toBeNull();
    expect(totalFormLines("4", [a], date)).toBeNull();
  });
});
