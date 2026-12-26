import { describe, expect, it, vi } from "vitest";
import {
  changeSources, editSection, encodePbdSummary, generateParts, importPbdBatch, newPbdSummary,
  renameSource, restorePbdSummary, summaryDocument, summaryFileName, type PbdSummaryState,
} from "./pbdSummaryModel";
import type { ImportedPbdText } from "./pbdSummaryParse";

function report(unit: string, problem: string, date = "11.12.2026"): ImportedPbdText {
  return {
    fileName: `ПБД_${unit}_${date}.docx`,
    fingerprint: [unit, problem, date].join("-"),
    paragraphs: [
      "Окремий адресат",
      `ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ №123 командира ${unit}, КСП – Офіс, 18:00 год ${date}.`,
      "2.1. Зміни в складі та положенні:", "Без змін.",
      "3.2. За свої війська", "№\tА\tБ\tВ\tГ\tД", "1\tБланки\t\t3\t4\t",
      "8. ПРОБЛЕМНІ ПИТАННЯ:", problem, "9. ІНШІ ПИТАННЯ:", "Перевірка бланків.",
      "", "Окрема посада", "", "Окреме звання\tОкремий ПІДПИС", date,
      "", "Надруковано один примірник.", "АРМ № 77777", "Виконав і надрукував окремий автор", date,
    ],
  };
}

const a = report("Рота 2", "Папір.");
const b = report("Рота 10", "Картриджі.");
const batch = () => importPbdBatch(newPbdSummary(), ["b.docx", "a.docx"], async (path) => path === "a.docx" ? a : b);
function section(state: PbdSummaryState, id: string) {
  return generateParts(state).find((part) => part.id === id)!;
}

describe("PBD source batch", () => {
  it("sorts initial units numerically, appends new sources, and preserves manual order", async () => {
    const state = await batch();
    expect(state.sources.map((s) => s.unit)).toEqual(["Рота 2", "Рота 10"]);
    const reversed = changeSources(state, [...state.sources].reverse());
    const read = vi.fn(async () => report("Рота 1", "Конверти."));
    const next = await importPbdBatch(reversed, ["C:\\Звіти\\А.docx", "c:/звіти/а.DOCX"], read);
    expect(read).toHaveBeenCalledOnce();
    expect(next.sources.map((s) => s.unit)).toEqual(["Рота 10", "Рота 2", "Рота 1"]);
    expect(section(next, "8").text).toBe("Картриджі.\nПапір.\nКонверти.");
    expect(section(next, "2.1").text).toBe("Без змін.");
    expect(section(next, "9").text.match(/Перевірка бланків/gu)).toHaveLength(3);
  });

  it("keeps the default numerical order when the files are added one at a time", async () => {
    const first = await importPbdBatch(newPbdSummary(), ["b.docx"], async () => b);
    const second = await importPbdBatch(first, ["a.docx"], async () => a);
    expect(second.sources.map((s) => s.unit)).toEqual(["Рота 2", "Рота 10"]);
  });

  it("rejects repeated bytes, paths, and variations of an existing unit name", async () => {
    const state = await batch();
    await expect(importPbdBatch(state, ["copy.docx"], async () => a)).rejects.toThrow(/уже додано/u);
    await expect(importPbdBatch(state, ["a.docx"], async () => report("Рота 3", "Зміна"))).rejects.toThrow(/уже додано/u);
    for (const name of ["роТА2", "РОТА № 2", "Рота. 2"]) {
      await expect(importPbdBatch(state, ["new.docx"], async () => report(name, "Інше"))).rejects.toThrow(/уже враховано/u);
    }
    expect(() => renameSource(state, 1, "Рота 2")).toThrow();
    expect(() => renameSource(state, 0, " ")).toThrow();
  });

  it("rejects a mixed-date batch as a whole and never changes the working draft on failure", async () => {
    const state = await batch();
    const before = encodePbdSummary(state);
    await expect(importPbdBatch(state, ["c.docx", "d.docx"], async (path) =>
      path === "c.docx" ? report("Рота 3", "Архів") : report("Рота 4", "Справи", "12.12.2026")))
      .rejects.toThrow(/12\.12\.2026.*11\.12\.2026/u);
    await expect(importPbdBatch(state, ["a.docx"], async () => report("Рота 2", "Інше", "10.12.2026"), 0)).rejects.toThrow();
    await expect(importPbdBatch(state, ["c.docx"], async () => ({ ...a, paragraphs: ["Чужий формат"] }))).rejects.toThrow(/c\.docx/u);
    await expect(importPbdBatch(state, ["c.docx"], async () => { throw new Error("Файл недоступний"); })).rejects.toThrow(/Файл недоступний/u);
    expect(encodePbdSummary(state)).toBe(before);
  });

  it("keeps notes tied to their day after removing every file and reopening the app", async () => {
    const current = await batch();
    current.additions["8"] = "Внесено вчора.";
    const empty = restorePbdSummary(encodePbdSummary(changeSources(current, [])));
    await expect(importPbdBatch(empty, ["new.docx"], async () => report("А", "Запис", "12.12.2026"))).rejects.toThrow(/11\.12\.2026/u);
    const sameDay = await importPbdBatch(empty, ["old.docx"], async () => a);
    expect(sameDay.additions["8"]).toBe("Внесено вчора.");
    expect(sameDay.heldDate).toBeUndefined();
    expect(newPbdSummary(empty.header).additions).toEqual({});
  });

  it("imports classic Word reports and restores the parsed content without a second read", async () => {
    const fileName = a.fileName.replace(/docx$/u, "DOC");
    const state = await importPbdBatch(newPbdSummary(), [fileName], async () => ({ ...a, fileName }));
    expect(state.sources[0]).toMatchObject({ fileName, date: "2026-12-11" });
    expect(restorePbdSummary(encodePbdSummary(state)).sources[0].sections["8"]).toBe("Папір.");
  });

  it("cleans legacy source fragments on reopening without touching edits to section 9", async () => {
    const state = editSection(await batch(), "9", "Уточнення редактора [6.2]");
    const source = state.sources[0];
    const caption = "Втрати ОВТ Рота 2 за період 18:01 год 10.12.2026 по 18:00 год 11.12.2026:";
    source.sections["6.2"] = caption + "\n-Відсутні.";
    source.sections["9"] += "\n[Заголовок]\nКомандиру відділу (через групу бойового управління штабу)\n[6.2]\n" + caption + "\n-Відсутні.";
    const restored = restorePbdSummary(encodePbdSummary(state));
    expect(restored.sources[0].sections["9"]).toBe("Перевірка бланків.");
    expect(restored.sources[0].sections["6.2"]).toBe(source.sections["6.2"]);
    expect(section(restored, "9").text).toBe("Уточнення редактора [6.2]");
    expect(restorePbdSummary(encodePbdSummary(restored))).toEqual(restored);
  });

  it("rejects temporary files, other extensions and invalid replacements before invoking Word", async () => {
    const read = vi.fn(async () => a);
    for (const path of ["~$a.docx", "~$звід.doc", "інший.docm", "таблиця.xlsx"]) {
      await expect(importPbdBatch(newPbdSummary(), [path], read)).rejects.toThrow();
    }
    await expect(importPbdBatch(newPbdSummary(), ["new.docx"], read, 0)).rejects.toThrow();
    await expect(importPbdBatch(await batch(), ["a.docx", "b.docx"], read, 1)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
});

describe("Editable consolidated document", () => {
  it("lets users edit the template introductions independently of imported text", async () => {
    const state = await batch();
    expect(summaryDocument(state).lines.map((l) => l.text)).not.toContain("Доукомплектування особовим складом:");
    state.introductions["8"] = "Звернення:";
    state.introductions["7"] = "";
    const restored = restorePbdSummary(encodePbdSummary(state));
    const lines = summaryDocument(restored).lines.map((l) => l.text);
    expect(lines).toContain("Звернення:");
    expect(lines).not.toContain("Доукомплектування особовим складом:");
    expect(lines).not.toContain(newPbdSummary().introductions["7"]);
    expect(lines).toContain("Картриджі.");
    expect(lines.join(" ")).not.toContain("КОМАНДИРА ,");
  });

  it("keeps additions on refresh and flags only manually replaced text affected by a revision", async () => {
    let state = await batch();
    state.additions["8"] = "Доповнення батальйону.";
    state = editSection(editSection(editSection(state, "8", "Уточнено."), "9", "Погоджено."), "10", "Огляд.");
    const next = await importPbdBatch(state, ["a.docx"], async () => report("Рота 2", "Оновлено."), 0);
    expect(next.review).toEqual(["8"]);
    expect(section(next, "8").auto).toContain("Оновлено.");
    expect(section(next, "8").text).toBe("Уточнено.\nДоповнення батальйону.");
    const reset = editSection(next, "8", undefined);
    expect(reset.review).toEqual([]);
    expect(section(reset, "8").text).toBe("Оновлено.\nКартриджі.\nДоповнення батальйону.");
    expect(section(reset, "10").text).toBe("Огляд.");
    expect(next.sources).toHaveLength(2);
    expect(state.sources[0].sections["8"]).toBe("Папір.");
  });

  it("rebuilds labels and content after a rename or removal without clearing local notes", async () => {
    const state = await batch();
    state.additions["8"] = "Загальне доповнення.";
    const named = renameSource(state, 1, "  Друга група  ");
    const reduced = changeSources(named, named.sources.slice(1));
    expect(section(reduced, "2").auto).toContain("Друга група");
    expect(section(reduced, "8").text).toBe("Картриджі.\nЗагальне доповнення.");
    expect(section(state, "8").text).toContain("Картриджі.");
    expect(section(editSection(reduced, "8", ""), "8").text).toBe("Загальне доповнення.");
  });

  it("keeps unrecognized numeric forms separate and flags missing text instead of inventing zeroes", async () => {
    const state = await batch();
    const custom = changeSources(state, state.sources.map((s, i) => ({
      ...s, sections: { ...s.sections, "1": "Облік № " + (i + 1), "8": i ? "не заповнено" : "Папір." },
    })));
    const form = section(custom, "1");
    expect(form.summed).toBe(false);
    expect(form.warning).toBeTruthy();
    expect(form.text).toBe("Рота 2:\nОблік № 1\n\nРота 10:\nОблік № 2");
    expect(section(custom, "8").text).toBe("Папір.");
    expect(section(custom, "8").warning).toBeTruthy();
    expect(custom.sources[1].sections["8"]).toBe("не заповнено");
  });

  it("keeps six columns and trailing tabs while consolidating table headers and ordinals", async () => {
    const { lines } = summaryDocument(await batch());
    const rows = lines.filter((line) => line.kind === "row").map((line) => line.text);
    expect(rows).toEqual([a.paragraphs[5], a.paragraphs[6], b.paragraphs[6].replace(/^1/u, "2")]);
  });

  it("retains interior paragraph breaks, section numbering and editable captions from the form", async () => {
    const state = editSection(await batch(), "8", "Абзац А\n\nАбзац Б");
    state.introductions["8"] = "Потреби:";
    const { lines } = summaryDocument(state);
    expect(lines).toContainEqual({ kind: "subheading", text: "2.1 Зміни в складі та положенні:" });
    const start = lines.findIndex((l) => l.kind === "heading" && l.text.startsWith("8."));
    expect(lines.slice(start + 1, start + 5)).toEqual([
      { kind: "lead", text: state.introductions["8"] },
      { kind: "body", text: "Абзац А" },
      { kind: "body", text: "" },
      { kind: "body", text: "Абзац Б" },
    ]);
  });

  it("uses one number sign for each numeric field, with or without a pasted prefix", async () => {
    const state = await batch();
    Object.assign(state.header, { number: " № № 045/а", fileNumber: "№ 5-Б", workstation: "№001" });
    const { lines } = summaryDocument(state);
    expect(lines.find((l) => l.kind === "title")?.text).toContain("№045/а");
    const imprint = lines.find((l) => l.kind === "imprint")!.text;
    expect(imprint).toContain("справи №5-Б");
    expect(imprint).toContain("АРМ № 001");
    expect(imprint).not.toMatch(/№\s*№/u);
  });

  it("produces one dated header, ten main sections, two signers and one imprint without source metadata", async () => {
    const state = await batch();
    Object.assign(state.header, {
      recipient: "Канцелярії", number: "№ 45/а", shortName: "Група/А", battalion: "Групи А", regiment: "Управління",
      commanderRank: "Звання А", commanderName: "Підпис А", chiefRole: "В. о. керівника", chiefRank: "Звання Б",
      chiefName: "Підпис Б", author: "Автор А", workstation: "888", fileNumber: "5", reference: "Текст примітки",
    });
    state.additions = { "8": "Додано вручну.", "10": "Примітка до огляду." };
    const { lines } = summaryDocument(state);
    const byKind = (kind: string) => lines.filter((line) => line.kind === kind).map((line) => line.text);
    expect(byKind("recipient")).toEqual(["КАНЦЕЛЯРІЇ"]);
    expect(byKind("title")).toEqual([expect.stringMatching(/№45\/а.*Групи А Управління.*18:00 11\.12\.2026/u)]);
    expect(byKind("heading").map((text) => Number(text.split(".")[0]))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(byKind("body")).toEqual(expect.arrayContaining(["Папір.", "Картриджі.", "Додано вручну.", "Примітка до огляду."]));
    expect(byKind("position")).toEqual(["Командир Групи А Управління", "В. о. керівника"]);
    expect(byKind("signature")).toEqual(["Звання А\tПідпис А", "Звання Б\tПідпис Б"]);
    expect(byKind("date")).toEqual(["11.12.2026", "11.12.2026."]);
    expect(byKind("imprint")).toEqual([expect.stringMatching(/№5.*Текст примітки.*888.*Автор А.*11\.12\.2026/su)]);
    expect(JSON.stringify(lines)).not.toMatch(/Окрем|окремий|77777|№123|\.docx/u);
    expect(summaryFileName(state)).toMatch(/^11_12_26_.*Група_А\.docx$/u);
    expect(newPbdSummary(state.header)).toEqual({ ...newPbdSummary(), header: { ...state.header, number: "" } });
  });
});

describe("PBD draft payload for the encrypted workspace", () => {
  it("restores manual edits, warnings, additions and reviewer flags exactly", async () => {
    const state = renameSource(editSection(await batch(), "8", "Уточнення."), 0, "Група Б");
    state.additions["9"] = "Рядок\nДодаток";
    expect(state.review).toEqual(["8"]);
    expect(restorePbdSummary(encodePbdSummary(state))).toEqual(state);
  });

  it("cannot save malformed pasted text over a readable draft", async () => {
    const current = await batch();
    const saved = encodePbdSummary(current);
    expect(() => encodePbdSummary({ ...current, additions: { "8": "Недопустимий\u0000символ" } })).toThrow();
    expect(() => encodePbdSummary({ ...current, header: { ...current.header, author: "Т".repeat(1001) } })).toThrow();
    expect(restorePbdSummary(saved)).toEqual(current);
  });

  it("rejects invalid JSON, bad headers, unknown sections, control characters and inconsistent saved sources", async () => {
    const s = await batch();
    const [first, second] = s.sources;
    expect(() => restorePbdSummary("{")).toThrow();
    for (const bad of [
      { version: 2 }, { header: {} }, { additions: { "11": "Зайве" } }, { review: ["8"] },
      { overrides: { "1": "Текст\u0000" } }, { sources: [{ ...first, date: "2026-02-30" }] },
      ...[{ unit: first.unit }, { fingerprint: first.fingerprint }, { date: "2026-12-12" }, { sections: { "1": false } }]
        .map((patch) => ({ sources: [first, { ...second, ...patch }] })),
    ]) expect(() => restorePbdSummary(JSON.stringify({ ...s, ...bad }))).toThrow();
  });
});
