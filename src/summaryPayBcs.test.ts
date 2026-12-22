import { describe, expect, it } from "vitest";
import { parsePayBcs } from "./summaryPayBcs";

const sampleName = "Зведений БЧС 10.12.2026.xlsx";
const person = (blockId: string, fullName: string, location: string) => ({
  blockId, fullName, location, rank: fullName ? "солдат" : "", position: "Посада", note: "", duties: "",
});
const block = (id: string, slots: number, battalionUnit?: string) => ({
  id, slots, kind: "companyManagement", name: "Управління роти", battalionUnit,
});

// import_bcs_editor has resolved the column U marker or section heading.
function workbook(continuous = false) {
  const a = "imported-row-" + (continuous ? 7 : 8);
  const b = "imported-row-" + (continuous ? 10 : 12);
  const c = "imported-row-" + (continuous ? 11 : 13);
  const peopleBySlot: Record<string, ReturnType<typeof person>> = {
    [b + ":0"]: person(b, "Приклад Ім’я Богданівна", "ВІДР"),
    [a + ":2"]: person(a, "Макет Марія", "ЛІК"),
    [a + ":1"]: person(a, "", ""),
    [a + ":0"]: person(a, "приклад   тест петроВИЧ", "ВІДП"),
    [c + ":0"]: person(c, "Інша Особа", "ПУ"),
  };
  return {
    version: 1, reportDate: "2026-12-08", structureType: "battalion", unitName: "Зразок",
    authorizedStrength: 300, battalionTotal: true, warnings: [] as string[],
    blocks: [block(a, 3, "company1"), block(b, 1, "staff"), block(c, 1, "staff")],
    summaryUnits: [{ name: "1 рота", blockIds: [a] }, { name: "Група Б", blockIds: [b, c] }],
    peopleBySlot,
  };
}

describe("БЧС у виплатах Summary", () => {
  it("uses only the report day, original unit names and named rows in workbook order for both layouts", () => {
    const full = parsePayBcs(workbook(), "/tmp/" + sampleName);
    const continuous = parsePayBcs(workbook(true), "C:\\Work\\" + sampleName);
    expect(continuous).toEqual(full);
    expect(full).toMatchObject({ date: "2026-12-08", kind: "bcs", fileName: sampleName, warnings: [] });
    expect(full.people.map(({ fullName, unit, location }) => [fullName, unit, location])).toEqual([
      ["ПРИКЛАД Тест Петрович", "1 рота", "ВІДП"],
      ["МАКЕТ Марія", "1 рота", "ЛІК"],
      ["ПРИКЛАД Ім’я Богданівна", "Група Б", "ВІДР"],
      ["ІНША Особа", "Група Б", "ПУ"],
    ]);
  });

  it("uses native parent codes only for a standalone battalion workbook", () => {
    const raw = { ...workbook(), summaryUnits: undefined };
    expect(parsePayBcs(raw, sampleName).people.map((p) => p.unit)).toEqual(["1 РУБАК", "1 РУБАК", "Штаб", "Штаб"]);
    raw.blocks[1].battalionUnit = undefined;
    expect(() => parsePayBcs(raw, sampleName)).toThrow(/основний підрозділ/);
  });

  it("keeps each source child title and crew label in sheet order rather than sorting by role or name", () => {
    const raw = workbook();
    raw.blocks[1] = { ...raw.blocks[1], name: "Явір", kind: "crew" };
    raw.blocks[2] = { ...raw.blocks[2], name: "Адміністрація", kind: "independent" };
    const imported = parsePayBcs(raw, sampleName);
    expect(imported.people.map((person) => person.section)).toEqual([
      "Управління роти", "Управління роти", "Екіпаж «Явір»", "Адміністрація",
    ]);
  });

  it("keeps a source name even without a recognised editor parent", () => {
    const raw = workbook();
    raw.blocks[1].battalionUnit = undefined;
    raw.warnings.push("Для «Група Б» не вдалося однозначно визначити основний підрозділ. Оберіть його вручну.", "Перевірте формули.");
    const parsed = parsePayBcs(raw, sampleName);
    expect(parsed.warnings).toEqual(["Перевірте формули."]);
    expect(parsed.people[2].unit).toBe("Група Б");
  });

  it("preserves unknown or missing statuses without inferring any location from other fields", () => {
    const raw = workbook();
    const people = raw.peopleBySlot;
    people["imported-row-8:0"].location = "";
    people["imported-row-8:2"].location = "Нетиповий статус";
    people["imported-row-12:0"].location = "на позиції";
    people["imported-row-13:0"].location = "птз";
    people["imported-row-8:0"].note = "ВІДП, закритий опис";
    people["imported-row-12:0"].duties = "Перевірка АЛКО (службовий текст)";
    const before = structuredClone(raw);
    const parsed = parsePayBcs(raw, sampleName);
    expect(parsed.people.map((p) => p.location)).toEqual(["", "Нетиповий статус", "На позиції", "ПТЗ"]);
    expect(parsed.warnings.join(" ")).toMatch(/АЛКО/);
    expect(parsed.warnings.join(" ")).toMatch(/Не вказано/);
    expect(parsed.warnings.join(" ")).toMatch(/Нерозпізнаних/);
    expect(JSON.stringify(parsed)).not.toMatch(/службовий текст|закритий опис|duties|note/);
    expect(raw).toEqual(before);
  });

  it("stops rather than counting the same person twice across companies", () => {
    const raw = workbook();
    raw.peopleBySlot["imported-row-8:0"].fullName = "приклад  ім'я БОГДАНІВНА";
    expect(() => parsePayBcs(raw, sampleName)).toThrow(/Повтор ПІБ/);
  });

  it("rejects wrong dates, incomplete assignments, ambiguous groups and orphan slots", () => {
    const raw = workbook();
    expect(() => parsePayBcs({ ...raw, reportDate: "2026-02-29" }, sampleName)).toThrow(/дату/);
    expect(() => parsePayBcs({ ...raw, structureType: "company" }, sampleName)).toThrow(/зведений/);
    expect(() => parsePayBcs({ ...raw, summaryUnits: raw.summaryUnits.slice(0, 1) }, sampleName)).toThrow(/підрозділ/);
    expect(() => parsePayBcs({ ...raw, blocks: raw.blocks.slice(0, 2) }, sampleName)).toThrow(/відсутній блок/);
    expect(() => parsePayBcs({ ...raw, blocks: [block("imported-row-8", 1), ...raw.blocks.slice(1)] }, sampleName)).toThrow(/за межами/);
    raw.summaryUnits[1].blockIds.push("imported-row-8");
    expect(() => parsePayBcs(raw, sampleName)).toThrow(/належність/);
  });

  it("reports filled nameless rows but creates no fictitious people or paid days", () => {
    const raw = workbook();
    raw.peopleBySlot["imported-row-8:1"].location = "ВІДР";
    expect(parsePayBcs(raw, sampleName).warnings.join(" ")).toContain("без ПІБ");
    Object.values(raw.peopleBySlot).forEach((p) => { p.fullName = ""; });
    expect(() => parsePayBcs(raw, sampleName)).toThrow(/ПІБ/);
  });

  it("keeps all actual people and their reporting units across 30 separately dated files", () => {
    const raw = workbook();
    raw.peopleBySlot = {};
    raw.blocks = [block("a", 120), block("b", 40)];
    raw.summaryUnits = [{ name: "1 РУБАК", blockIds: ["a"] }, { name: "2 РУБАК", blockIds: ["b"] }];
    const seen = new Map<string, number>();
    for (let d = 1; d <= 30; d++) {
      const date = "2026-12-" + String(d).padStart(2, "0");
      for (let i = 0; i < (d < 14 ? 120 : 160); i++) {
        const id = i < 120 ? "a" : "b";
        raw.peopleBySlot[id + ":" + i % 120] = person(id, "ОСОБА-" + i, d === 17 ? "ЛІК" : "ШТАБ");
      }
      const file = parsePayBcs({ ...raw, reportDate: date }, sampleName);
      expect(file.people).toHaveLength(d < 14 ? 120 : 160);
      expect(file.date).toBe(date);
      for (const p of file.people) {
        expect(p.location).toBe(d === 17 ? "ЛІК" : "ШТАБ");
        seen.set(p.fullName, (seen.get(p.fullName) ?? 0) + 1);
      }
    }
    expect(seen.size).toBe(160);
    expect(seen.get("ОСОБА-159")).toBe(17);
    expect(seen.get("ОСОБА-0")).toBe(30);
  });
});
