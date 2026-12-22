import { describe, expect, it } from "vitest";
import { buildPbdSectionFacts, createPbdSectionFacts } from "./pbdSectionFacts";
import {
  changeSources, editSection, encodePbdSummary, generateParts, importPbdBatch, newPbdSummary,
  restorePbdSummary, summaryDocument, type PbdSummaryState,
} from "./pbdSummaryModel";
import { normalizePbdOperations } from "./pbdStripCaptions";
import { activityResultStart, dateMismatches, isSharedCaption, mergeByCaption, mergeComposition, sharedText } from "./pbdSummarySections";
import template from "./pbdTemplate.json";

const date = "2026-12-17";
const header = (id: string) => template.paragraphs.find((row) => row.startsWith(id + "."))!;
const range = "за період з 18:01 год 16.12.2026 по 18:00 год 17.12.2026";
const period = (unit: string, value: string) =>
  "Розвідка противника та виконання спланованих завдань " + unit + " " + range + " " + value;
const strikeCaption = "Вогневе ураження по противнику та виконання спланованих завдань";
const strike = (unit: string, value: string) =>
  "Вогневе ураження противника та виконання спланованих завдань " + unit + " " + range + " " + value;
const negative = "не здійснювалися.";
const assault = (unit: string) => "Штурмові дії " + unit + " по противнику не проводились.";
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
    expect(merged.warning).toContain("за замовчуванням");
    expect(merged.warning).toContain("Рота А (розвідка)");
    expect(merged.warning).toContain("Рота Б (вогневе ураження)");
    expect(merged.text.split("\n")).toEqual([
      "Вступ", strikeCaption + " Група В:",
      "Штурмові дії Рота А Група В по противнику —.",
      period("Рота А Група В", negative), strike("Рота А Група В", negative), "",
      "Штурмові дії Рота Б Група В по противнику —.",
      period("Рота Б Група В", "здійснено 3 розвідувальні вильоти."), strike("Рота Б Група В", negative),
      stripA, "А1", "А2", "Первинний запис", office, rotation, "Запис 1", guardTeam,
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
    expect(issue.details).toMatchObject([
      { unit: "Рота Б", line: old.replace("було проведено:", "без змін."), lineNumber: 2 },
      { unit: "Рота Б", line: old, lineNumber: 3 },
    ]);
    expect(issue.details?.[0].message).toContain("16.12.2026–17.12.2026");
    expect(issue.text.match(/було проведено:/gu)).toHaveLength(2);
    expect(issue.text).toContain("16.12.2026 Група В було проведено:\nРота Б:\nДругий");
    expect(issue.text).toContain("17.12.2026 Група В було проведено:\nРота А:\nПерший");
    expect(mergeByCaption([companyEvent("Рота АБ")], date, { units }).text).toBe(companyEvent("Рота АБ"));
  });

  it("points to the raw source line even when blank fields were omitted by the merge", () => {
    const old = companyEvent(units[0]).replace("16.12", "15.12");
    const raw = ["не заповнено", "", stripA, old, old].join("\r\n");
    const result = mergeByCaption([stripA + "\n" + old + "\n" + old], date, { units, sourceLines: [raw] });
    expect(result.details).toEqual(dateMismatches(raw, date, units[0]));
    expect(result.details?.map((item) => item.lineNumber)).toEqual([4, 5]);
    expect(dateMismatches(raw.replaceAll("15.12", "16.12"), date, units[0])).toEqual([]);
    expect(dateMismatches(raw, "", units[0])).toEqual([]);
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

describe("company activity paragraphs at the start of 3.3", () => {
  const battalion = "222 ББпС";
  const regiment = "000 оп БпС";
  const units = ["10 РУБАК", "11 РУБАК"];
  const options = { units, battalion, regiment };
  const [a, b] = units.map((name) => name + " " + battalion);
  const title = [strikeCaption, battalion, regiment].join(" ") + ":";
  const fourRecon = "здійснено 4 розвідувальні вильоти.";
  const fourStrike = "здійснено 4 ударних вильоти.";
  const first = [assault(a), period(a, fourRecon), stripA, "A"].join("\n");
  const second = [assault(b), strike(b, fourStrike).replace("противника", "по противнику")
    .replace("18:01", "18:00").replaceAll(" год", ""), stripA, "Б"].join("\n");

  it("uses one battalion caption and three lines per source, with only the result in bold", () => {
    const merged = mergeByCaption([first, second], date, options);
    const lines = merged.text.split("\n");
    expect(lines).toEqual([
      title,
      assault(a), period(a, fourRecon), strike(a, negative), "",
      assault(b), period(b, negative), strike(b, fourStrike),
      stripA, "A", "Б",
    ]);
    expect(lines.filter(isSharedCaption)).toEqual([title, stripA]);
    const bold = lines.flatMap((line) => {
      const from = activityResultStart(line);
      return from === undefined ? [] : [line.slice(from)];
    });
    expect(bold).toEqual([fourRecon, negative, negative, fourStrike]);
    expect(activityResultStart("Передмова " + negative)).toBeUndefined();
    expect(activityResultStart("  " + period(a, negative))).toBe(2 + period(a, "").length);
    expect(merged.warning).toContain("за замовчуванням");
    expect(merged.warning).not.toContain("нестандартні");
  });

  it("respects a short manually supplied caption without repeating the full heading", () => {
    const intro = "Виконання спланованих завдань " + battalion + " " + regiment + ":";
    const result = mergeByCaption([first, second], date, { ...options, intro });
    expect(result.text.split("\n").slice(0, 2)).toEqual([intro, assault(a)]);
    expect(isSharedCaption(intro)).toBe(true);
  });

  it("honours source order, edited names and a supplied heading without recounting later paragraphs", () => {
    const later = period(b, "99");
    const source = second + "\n" + later;
    const result = mergeByCaption([source, first], date, {
      ...options, intro: "Вступ\n" + title, units: [b, "12 РУБАК"],
    });
    expect(result.text.split("\n")).toEqual([
      "Вступ", title, assault(b), period(b, negative), strike(b, fourStrike), "",
      assault("12 РУБАК " + battalion), period("12 РУБАК " + battalion, fourRecon), strike("12 РУБАК " + battalion, negative),
      stripA, "Б", later, "A",
    ]);
  });

  it.each([
    [0, negative, negative],
    [1, "здійснено 1 розвідувальний виліт.", "здійснено 1 ударний виліт."],
    [4, fourRecon, fourStrike],
    [5, "здійснено 5 розвідувальних вильотів.", "здійснено 5 ударних вильотів."],
    [11, "здійснено 11 розвідувальних вильотів.", "здійснено 11 ударних вильотів."],
    [21, "здійснено 21 розвідувальний виліт.", "здійснено 21 ударний виліт."],
    [112, "здійснено 112 розвідувальних вильотів.", "здійснено 112 ударних вильотів."],
  ])("renders explicit values for both kinds (%s) with the matching plural", (n, recon, strikeText) => {
    const value = [assault(a), strike(a, String(n)), period(a, String(n))].join("\n");
    const merged = mergeByCaption([value], date, { ...options, units: [units[0]] });
    expect(merged.warning).toBe("");
    expect(merged.text).toBe([title, assault(a), period(a, recon), strike(a, strikeText)].join("\n"));
  });

  it("retains free text and flags missing openings without inventing a result", () => {
    const merged = mergeByCaption(["Текст вручну.\n" + stripA, ""], date, options);
    expect(merged.warning).toContain("Звірте");
    expect(merged.text).toBe("Текст вручну.\n" + stripA);
    expect(mergeByCaption(["", ""], date, options).text).toBe("");
  });

  it("retains incomplete, conflicting and nonstandard data without inventing zeroes", () => {
    for (const row of [
      "", period(a, "0").replace("2026 0", "20260"), period(a, "За попередніми даними " + negative), period(a, "не заповнено"), strike(a, "—"), period(a, "Уточнити."),
      period(a, "2") + "\n" + period(a, "4"), strike(a, fourRecon),
      period(a, "1").replace("16.12", "15.12"), period(a, "2") + "\nОпис вручну.",
    ]) {
      const merged = mergeByCaption([[assault(a), row].join("\n"), ""], date, options);
      expect(merged.warning).toContain("10 РУБАК");
      expect(merged.warning).toContain("11 РУБАК");
      expect(merged.text).not.toContain(range + " " + negative);
      expect(merged.warning).not.toContain("за замовчуванням");
      expect(merged.text).toContain(row.includes("Опис вручну.") ? "Опис вручну." : row);
    }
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
    expect(section.warning).toContain("за замовчуванням");
    expect(section.text.split("\n")).toEqual([
      strikeCaption + ":",
      assault("1 РУБАК"), period("1 РУБАК", "здійснено 1 розвідувальний виліт."), strike("1 РУБАК", negative), "",
      assault("2 РУБАК"), period("2 РУБАК", "здійснено 2 розвідувальні вильоти."), strike("2 РУБАК", negative),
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
      "Додатковий абзац", "У межах БРО Х смуги оборони А:", "А1", "А2", "У межах БРО Х смуги оборони Б:", "Б1", stripA, "Текст А", "У межах БРО Х:", "Окремо",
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
    expect(result.text.split("\n")).toEqual(["У межах БРО Х смуги оборони А:", "А1", "А2", "У межах БРО Х смуги оборони Б:", "Б1", "Б2"]);
  });

  it("preserves complete headings in document order, even for the same parent strip", () => {
    const bracketed = "У межах смуги оборони 000 обр ТрО (БРО 1 б):";
    const full = "У межах БРО 33б 000 обр ТрО смуги оборони 000 обр ТрО:";
    const first = "Із стартової позиції «А».";
    const next = "Зі стартової позиції «Б».";
    const merged = mergeByCaption([
      [bracketed, first, stripA, "Рядок", full, next].join("\n"),
      ["У межах смуги оборони 000 обр ТрО:", "БРО 1б:", "Запис 1", "БРО 33б 000 обр ТрО:", "Запис 2"].join("\n"),
    ], date);
    expect(merged.text.split("\n")).toEqual([
      bracketed, "Зі стартової позиції «А».", "Запис 1", stripA, "Рядок", full, next, "Запис 2",
    ]);
    expect(merged.text.split("\n").filter(isSharedCaption)).toEqual([bracketed, stripA, full]);
  });

  it("resolves a brigade from the standalone name, keeping an explicit different brigade", () => {
    const title = "У межах БРО 33б 012 обр ТрО смуги оборони 012 обр ТрО:";
    const second = "У межах БРО 33б 012 обр ТрО смуги оборони 013 омбр:";
    const rows = "БРО 33б 012 обр ТрО:\nОдин\nУ межах смуги оборони 013 омбр:\nБРО 33б 012 обр ТрО:\nДва";
    expect(mergeByCaption([rows], date).text.split("\n")).toEqual([title, "Один", second, "Два"]);
    expect(normalizePbdOperations(rows).split("\n")).toEqual([title, "Один", second, "Два"]);
    expect(normalizePbdOperations("БРО 5 б 023 омбр:\nіз стартової позиції «Б».")).toBe(
      "У межах БРО 5 б 023 омбр смуги оборони 023 омбр:\nзі стартової позиції «Б».");
    expect(normalizePbdOperations("Примітка. Із стартової позиції «Б».")).toBe("Примітка. Зі стартової позиції «Б».");
    expect(normalizePbdOperations("Запис із приміткою. Із іншої позиції.")).toBe("Запис із приміткою. Із іншої позиції.");
  });

  it("does not treat the previous standalone brigade as the parent of another", () => {
    const raw = "БРО 22б 001 обр ТрО:\nА\nБРО 33б 002 омбр:\nБ";
    const expected = "У межах БРО 22б 001 обр ТрО смуги оборони 001 обр ТрО:\nА\nУ межах БРО 33б 002 омбр смуги оборони 002 омбр:\nБ";
    expect(mergeByCaption([raw], date).text).toBe(expected);
    expect(normalizePbdOperations(raw)).toBe(expected);
    expect(normalizePbdOperations(expected)).toBe(expected);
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
    expect(part(state, "3.3").text.split(stripA)[1]).not.toContain("РУБАК");
    for (const id of ["3.2", "3.4", "3.5", "5", "6.2"]) expect(part(state, id).text).not.toContain("РУБАК");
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
