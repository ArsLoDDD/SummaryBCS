import { describe, expect, it } from "vitest";
import { buildPbdSectionFacts, createPbdSectionFacts } from "./pbdSectionFacts";
import {
  changeSources, editSection, encodePbdSummary, generateParts, importPbdBatch, newPbdSummary,
  restorePbdSummary, summaryDocument, type PbdSummaryState,
} from "./pbdSummaryModel";
import { isSharedCaption, mergeByCaption, mergeComposition, sharedText } from "./pbdSummarySections";
import template from "./pbdTemplate.json";

const date = "2026-12-17";
const header = (id: string) => template.paragraphs.find((row) => row.startsWith(id + "."))!;
const range = "за період з 18:01 год 16.12.2026 по 18:00 год 17.12.2026";
const period = (unit: string, value: string) =>
  "Розвідка противника та виконання спланованих завдань " + unit + " " + range + " " + value;
const event = "В період з 18:01 год 16.12.2026 по 18:00 год 17.12.2026 було проведено:";
const duties = "Позмінне управління боєм здійснюють:";
const guard = "Позмінна охорона та оборона КСП у складі:";
const stripA = "У межах смуги оборони А:";
const stripB = "У межах смуги оборони Б:";
const label = "Для виконання робіт виставлено:";
const equipment = template.paragraphs.slice(template.paragraphs.indexOf(header("6.2")) + 1,
  template.paragraphs.findIndex((row) => row.startsWith("ВИТРАТИ "))).join("\n");

function report(n: number) {
  const unit = n + " РУБАК";
  const rows = equipment.replaceAll("{{unit_short_name}}", unit)
    .replaceAll("{{period_start_date}}", "16.12.2026").replaceAll("{{period_end_date}}", "17.12.2026")
    .replaceAll("{{equipment_losses_details}}", "Документ " + n)
    .replaceAll("{{own_equipment_total}}", String(n)).replace(/\{\{[a-z_]+\}\}/gu, "0");
  return {
    fileName: "ПБД_" + unit + "_17.12.2026.docx", fingerprint: "pbd-" + n,
    paragraphs: [
      "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ №123 командира " + unit + ", КСП – Офіс, 18:00 год 17.12.2026.",
      header("2.2"), "Склад та бойовий порядок:", "Список " + n, "", "Укомплектованість  ", "100%",
      "Управління підрозділами здійснюється:", "КСП " + unit + " – Офіс.",
      "Положення підрозділів:", label, "Опис " + n,
      header("3.2"), "Противником нанесено:", "Без змін.", "Противник здійснив обстріли:",
      "п/п\tА\tБ\tВ\tГ\tД", "1\tАркуш " + n + "\t\t\t\t",
      header("3.3"), "Штурмові дії " + unit + " по противнику не проводились.",
      period(unit, n === 1 ? "здійснювалися 1 раз." : "2"),
      ...(n === 1 ? [stripA, "А1", stripB, "Б1", "", "", "  "] : ["Смуга: а", "А2", stripB, "Б2"]),
      "На КСП офісу залучені:", duties, "Запис " + n, "\t" + guard, "Примітка " + n,
      event, "Подія " + n, header("3.4"), "Абзац " + n, header("3.5"), "Без змін.",
      header("5"), n === 1 ? "Відсутні." : "Підготувати опис.", header("6.2"), rows,
      header("8"), "Архів " + n, header("9"), "Без змін.",
    ],
  };
}
const batch = () => importPbdBatch(newPbdSummary(), ["2.docx", "1.docx"], async (path) => report(Number(path[0])));
const part = (state: PbdSummaryState, id: string) => generateParts(state).find((p) => p.id === id)!;

describe("company and battalion variants of the form", () => {
  const units = ["Рота А", "Рота Б"];
  const roles = "Управління підрозділами здійснюється:";
  const parent = "Група В";
  const companyEvent = (unit: string) => event.replace("було", unit + " " + parent + " було");

  it("does not assign identical company rates to the battalion or repeat an inline company label", () => {
    const composition = units.map((unit) =>
      "Склад та бойовий порядок:\n" + unit + " : опис\nУкомплектованість\nо/с – 80%.\n" + roles + "\nКСП " + unit);
    const empty = mergeComposition(composition, units, {});
    expect(empty.text).toContain("Рота А:\nопис\nРота Б:\nопис\nУкомплектованість\n—");
    expect(empty.text).not.toContain("80%");
    expect(empty.warning).toContain("укомплектованість батальйону");
    const result = mergeComposition(composition, units, { completeness: "о/с – 77%.", command: "КСП групи" });
    expect(result.warning).toBe("");
    expect(result.text).toContain("о/с – 77%.\n" + roles + "\nКСП групи\nКСП Рота А\nКСП Рота Б");
  });

  it("allows manual paragraphs even when company forms omit these fields", () => {
    const result = mergeComposition([], [], { command: "Відомості\nДодатково.", completeness: "Чисельність." });
    expect(result.text).toBe("Укомплектованість\nЧисельність.\n" + roles + "\nВідомості\nДодатково.");
    expect(mergeByCaption(["Вступ роти"], date, { intro: "Вступ", duty: "Запис" }).text)
      .toBe("Вступ\nВступ роти\nЗапис");
  });

  it("keeps mixed activity statements and inserts manual paragraphs before the matching company blocks", () => {
    const one = "Вогневе ураження по противнику та виконання спланованих завдань А за період з 18:00 16.12.2026 по 18:00 17.12.2026 не здійснювалися.";
    const two = period("Б", "3");
    const office = "На КСП групи залучені:";
    const guardTeam = "Позмінну охорону та оборону КСП групи здійснювали:";
    const rotation = "Позмінне управління боєм здійснюють в період з 18:01 16.12.2026 по 18:00 17.12.2026 у складі:";
    const alternate = companyEvent(units[1]).replace("В період", "У період").replaceAll(" год", "").replace("18:01", "18 :01");
    expect([office, guardTeam, rotation].every(isSharedCaption)).toBe(true);
    const merged = mergeByCaption([
      [one, stripA, "А1", office, rotation, "Запис 1", guardTeam, "Запис 2", companyEvent(units[0]), "Подія А"].join("\n"),
      [two, stripA, "А2", office.replace(":", "."), guardTeam, "Запис 3", alternate, "Подія Б"].join("\n"),
    ], date, { units, battalion: parent, intro: "Вступ", duty: "Первинний запис" });
    expect(merged.warning).toBe("");
    expect(merged.text.split("\n")).toEqual([
      "Вступ", one, two, stripA, "А1", "А2", "Первинний запис", office, rotation, "Запис 1", guardTeam,
      "Запис 2", "Запис 3", event.replace("було", parent + " було"), "Рота А:", "Подія А", "Рота Б:", "Подія Б",
    ]);
  });

  it("flags stale dates inside records and preserves separate periods without correction", () => {
    const old = companyEvent(units[1]).replace("16.12", "15.12").replace("17.12", "16.12");
    const issue = mergeByCaption([
      [companyEvent(units[0]), "Перший"].join("\n"),
      [stripB, old.replace("було проведено:", "без змін."), old, "Другий"].join("\n"),
    ], date, { units });
    expect(issue.warning).toContain("Рота Б");
    expect(issue.warning).toContain("15.12.2026–16.12.2026 (×2)");
    expect(issue.text.match(/було проведено:/gu)).toHaveLength(2);
    expect(issue.text).toContain("16.12.2026 Група В було проведено:\nРота Б:\nДругий");
    expect(issue.text).toContain("17.12.2026 Група В було проведено:\nРота А:\nПерший");
    expect(mergeByCaption([companyEvent("Рота АБ")], date, { units }).text).toBe(companyEvent("Рота АБ"));
  });

  it("omits only the company defaults in 3.4 and 3.5, and keeps differing tasks in 5", () => {
    const inactive = "В поточному періоді не працювали.";
    const omitted = "Заходи з фортифікаційного обладнання не велись.";
    expect(sharedText([inactive, inactive], "3.4")).toBe("");
    expect(sharedText([omitted, omitted], "3.5")).toBe("");
    expect(sharedText([inactive, "Інший текст."], "3.4")).toBe("Інший текст.");
    expect(sharedText([omitted + "\nПримітка."], "3.5")).toBe(omitted + "\nПримітка.");
    expect(sharedText(["Опис А", "Опис  А", "Опис Б"], "5")).toBe("Опис А\nОпис Б");
  });
});

describe("consolidated report with two imported editor documents", () => {
  it("labels the composition in source order then emits one shared set of subsections", async () => {
    const state = await batch();
    state.battalionData = { completeness: "100%" };
    const section = part(state, "2.2");
    expect(section.warning).toBe("");
    expect(section.text.split("\n")).toEqual([
      "Склад та бойовий порядок:", "1 РУБАК:", "Список 1", "2 РУБАК:", "Список 2",
      "Укомплектованість", "100%", "Управління підрозділами здійснюється:",
      "КСП 1 РУБАК – Офіс.", "КСП 2 РУБАК – Офіс.", "Положення підрозділів:", label, "Опис 1", "Опис 2",
    ]);
    expect(part(changeSources(state, [...state.sources].reverse()), "2.2").text.split("\n")[1]).toBe("2 РУБАК:");
    const lines = summaryDocument(state).lines;
    expect(lines.filter((l) => l.kind === "lead" && l.text === "Укомплектованість")).toHaveLength(1);
    expect(lines).toContainEqual({ kind: "unit", text: stripA });
    expect(lines.filter((l) => l.kind === "row").map((l) => l.text)).toEqual([
      "п/п\tА\tБ\tВ\tГ\tД", "1\tАркуш 1\t\t\t\t", "2\tАркуш 2\t\t\t\t",
    ]);
  });

  it("flags a missing structured field even when the forms agree on a dash", () => {
    const text = "Укомплектованість\nо/с–—%; ОВТ: АТ–100%, БпАК (А) – 80%, ЗББР – 100%, ПММ – 100%.";
    const result = mergeComposition([text, text], ["А", "Б"]);
    expect(result.text).toBe(text);
    expect(result.warning).toContain("Укомплектованість");
  });

  it("keeps manual statements but suppresses a default answer next to detailed entries", () => {
    const prefix = "Положення підрозділів:\n";
    const result = mergeComposition([prefix + "Без змін.", prefix + label + "\nОпис А"], ["А", "Б"]);
    expect(result.text).toBe(prefix + label + "\nОпис А");
  });

  it("does not average percentages and retains one structured row with the common fields", () => {
    const form = (personnel: string) => {
      const facts = createPbdSectionFacts();
      facts.active.completeness = true;
      facts.completeness = { personnel, automotive: "97", uavType: "А", uav: "100", zbbr: "100", fuel: "100" };
      return "Укомплектованість:\n" + buildPbdSectionFacts(facts, {}).values.completeness;
    };
    const merged = mergeComposition([form("90"), form("80")], ["А", "Б"]);
    expect(merged.warning).toContain("не усереднено");
    expect(merged.text).toBe(form("—").replace("ість:", "ість"));
    const custom = mergeComposition(["Укомплектованість: дані А 90%", "Укомплектованість: дані Б 80%"], ["А", "Б"]);
    expect(custom.text).toBe("Укомплектованість\nдані А 90%\nдані Б 80%");
  });

  it("merges the strip entries while keeping the later shared captions independent", async () => {
    const section = part(await batch(), "3.3");
    expect(section.warning).toBe("");
    expect(section.text.split("\n")).toEqual([
      "Штурмові дії по противнику не проводились.",
      "Розвідка противника та виконання спланованих завдань " + range + " здійснювалися 3 рази.",
      stripA, "А1", "А2", stripB, "Б1", "Б2", "На КСП офісу залучені:", duties, "Запис 1", "Запис 2",
      guard, "Примітка 1", "Примітка 2", event, "Подія 1", "Подія 2",
    ]);
  });

  it("preserves subheadings only under the explicitly named parent and keeps unlabelled entries separate", () => {
    const value = mergeByCaption([
      "У межах БРО Х смуги оборони А:\nА1\nУ межах БРО Х смуги оборони Б:\nБ1",
      "Додатковий абзац\nУ межах смуги оборони а (БРО Х):\nА2\n" + stripA + "\nТекст А\nУ межах БРО Х:\nОкремо",
    ], date);
    expect(value.text.split("\n")).toEqual([
      "Додатковий абзац", stripA, "Текст А", "БРО Х:", "А1", "А2", stripB, "БРО Х:", "Б1", "У межах БРО Х:", "Окремо",
    ]);
  });

  it("keeps free text following a period before the first named strip and flags the gap", () => {
    const result = mergeByCaption([
      period("А", "1") + "\nРучна примітка\nСмуга А\nОпис А",
      period("Б", "0") + "\n" + stripA + "\nОпис Б",
    ], date);
    expect(result.text).toContain("1 раз.\nРучна примітка\n" + stripA + "\nОпис А\nОпис Б");
    expect(result.warning).toContain("без заголовка смуги");
  });

  it("shows a single incomplete period if both sources lack a value", () => {
    const result = mergeByCaption([period("А", "не заповнено"), period("Б", "—")], date);
    expect(result.text.split(range)).toHaveLength(2);
    expect(result.text).not.toContain("не здійснювалися");
    expect(result.warning).toBeTruthy();
  });

  it("groups the same child caption from a separate paragraph or a parenthetical label", () => {
    const result = mergeByCaption([
      stripA + "\nБРО Х:\nА1\n" + stripB + "\nБРО Х:\nБ1",
      "У межах смуги оборони А (БРО Х):\nА2\nУ межах БРО Х смуги оборони Б:\nБ2",
    ], date);
    expect(result.text.split("\n")).toEqual([stripA, "БРО Х:", "А1", "А2", stripB, "БРО Х:", "Б1", "Б2"]);
  });

  it("recognizes inline notes on the event heading without moving them into the preceding strip", () => {
    const result = mergeByCaption([
      stripA + "\nА1\n" + event + " Запис 1",
      stripA + "\nА2\n" + event + " Запис 2",
    ], date);
    expect(result.text.split("\n")).toEqual([stripA, "А1", "А2", event, "Запис 1", "Запис 2"]);
  });

  it("does not drop coinciding entries or attach a later date block to the last strip", () => {
    const single = stripA + "\nЗапис\n" + event + "\nПримітка";
    expect(mergeByCaption([single, single], date).text).toBe(stripA + "\nЗапис\nЗапис\n" + event + "\nПримітка\nПримітка");
  });

  it("keeps single blocks in 3.4, 3.5, 5 and 6.2 and one shared list of issues in 8", async () => {
    const state = await batch();
    expect(part(state, "3.4").text).toBe("Абзац 1\nАбзац 2");
    expect(part(state, "3.5").text).toBe("Без змін.");
    expect(part(state, "5").text).toBe("Підготувати опис.");
    const result = part(state, "6.2");
    expect(result.summed).toBe(true);
    expect(result.text.match(/Всього: – 3 од\./gu)).toHaveLength(1);
    expect(result.text).toContain("Втрати ОВТ за період 18:01 год 16.12.2026 по 18:00 год 17.12.2026:\nДокумент 1\nДокумент 2");
    for (const id of ["3.2", "3.3", "3.4", "3.5", "5", "6.2"]) expect(part(state, id).text).not.toContain("РУБАК");
    expect(part(state, "8").text).toBe("Архів 1\nАрхів 2");
  });

  it("preserves separate identical detail records under one validated 6.2 heading", async () => {
    const state = await batch();
    state.sources[1].sections["6.2"] = state.sources[1].sections["6.2"].replace("Документ 2", "Документ 1");
    const section = part(state, "6.2");
    expect(section.text).toContain("Документ 1\nДокумент 1");
    expect(section.text.match(/Втрати ОВТ за період/gu)).toHaveLength(1);
  });

  it("preserves both incomplete numerical forms and flags them", async () => {
    const state = await batch();
    for (const s of state.sources) s.sections["6.2"] = "Облік 1";
    const result = part(state, "6.2");
    expect(result.summed).toBe(false);
    expect(result.text).toBe("Облік 1\n\nОблік 1");
    expect(result.warning).toBeTruthy();
  });

  it("retains a manual section and additions through replacement, reload and return to automatic text", async () => {
    const state = editSection(await batch(), "3.3", "Узгоджений текст.");
    state.additions["3.3"] = "Додано окремо.";
    const fresh = report(2);
    fresh.fingerprint = "updated";
    fresh.paragraphs[fresh.paragraphs.indexOf("А2")] = "Оновлено.";
    const next = await importPbdBatch(state, ["new.docx"], async () => fresh, 1);
    const restored = restorePbdSummary(encodePbdSummary(next));
    expect(restored.review).toEqual(["3.3"]);
    expect(part(restored, "3.3").text).toBe("Узгоджений текст.\nДодано окремо.");
    const auto = part(editSection(restored, "3.3", undefined), "3.3");
    expect(auto.text).toContain("А1\nОновлено.\n" + stripB);
    expect(auto.text.endsWith("Подія 2\nДодано окремо.")).toBe(true);
  });

  it("does not infer missing numbers, mix dates, or treat two periods in one report as two sources", () => {
    const a = period("А", "2");
    const b = period("Б", "3");
    for (const other of [b.replace("16.12", "15.12"), period("Б", "не заповнено"), period("Б", "Примітка"), ""]) {
      const result = mergeByCaption([a, other], date);
      expect(result.warning).toBeTruthy();
      expect(result.text).toBe([a, other].filter(Boolean).join("\n"));
    }
    expect(mergeByCaption([a + "\n" + b, ""], date).warning).toBeTruthy();
    expect(mergeByCaption([a, b], "2000-01-01").warning).toBeTruthy();
    expect(mergeByCaption([period("А", "0"), period("Б", "не здійснювалися.")], date).text)
      .toBe("Розвідка противника та виконання спланованих завдань " + range + " не здійснювалися.");
  });
});
