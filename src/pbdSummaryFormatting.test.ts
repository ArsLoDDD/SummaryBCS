import { describe, expect, it } from "vitest";
import { selectionStyle } from "./pbdSummaryEditorDom";
import {
  applyAlignment, applyStyle, paragraphs, replaceText, sliceParagraph, validFormat, type TextFormat,
} from "./pbdSummaryFormatting";
import {
  changeSources, editAddition, editSection, encodePbdSummary, newPbdSummary, restorePbdSummary,
  summaryDocument, type PbdSummaryState, type SummarySource,
} from "./pbdSummaryModel";

const source: SummarySource = {
  fileName: "А.docx", path: "/test/А.docx", unit: "Група А", fingerprint: "a", warnings: [],
  date: "2026-12-12", sections: { "9": "Початковий запис." },
};
const draft = () => changeSources(newPbdSummary(), [source]);
const reopen = (state: PbdSummaryState) => restorePbdSummary(encodePbdSummary(state));

describe("Manual character and paragraph formatting", () => {
  it("splits crossing styles, joins identical neighbours and clears only the selection", () => {
    const first = applyStyle(undefined, { from: 1, to: 5 }, { bold: true });
    const both = applyStyle(first, { from: 3, to: 6 }, { italic: true, underline: true });
    expect(both?.marks).toEqual([
      { from: 1, to: 3, bold: true },
      { from: 3, to: 5, bold: true, italic: true, underline: true },
      { from: 5, to: 6, italic: true, underline: true },
    ]);
    const merged = applyStyle(both, { from: 5, to: 6 }, { bold: true });
    expect(merged?.marks).toHaveLength(2);
    const cleared = applyStyle(merged, { from: 2, to: 4 }, null);
    expect(cleared?.marks).toEqual([
      { from: 1, to: 2, bold: true }, { from: 4, to: 6, bold: true, italic: true, underline: true },
    ]);
    expect(applyStyle(cleared, { from: 1, to: 1 }, null)).toEqual(cleared);
    expect(applyStyle(cleared, { from: 0, to: 6 }, null)).toBeUndefined();
    expect(first?.marks).toEqual([{ from: 1, to: 5, bold: true }]);
  });

  it("aligns a caret's paragraph and excludes the next one if the selection ends at its start", () => {
    const text = "А\nБ\nВ";
    const center = applyAlignment({ text }, { from: 0, to: 4 }, "center");
    expect(center?.align).toEqual({ 0: "center", 1: "center" });
    const right = applyAlignment({ text, format: center }, { from: 4, to: 4 }, "right");
    expect(right?.align).toEqual({ 0: "center", 1: "center", 2: "right" });
    expect(applyAlignment({ text, format: right }, { from: 0, to: text.length })).toBeUndefined();
  });

  it("tracks UTF-16 offsets, typing overrides and paragraph alignment through edits", () => {
    const text = "АБ\nВ";
    const format: TextFormat = { marks: [{ from: 0, to: 2, bold: true }], align: { 0: "center", 1: "right" } };
    const inserted = replaceText({ text, format }, { from: 1, to: 1 }, "🔹\n", { italic: true });
    expect(inserted.text).toBe("А🔹\nБ\nВ");
    expect(validFormat(inserted.text, inserted.format)).toBe(true);
    expect(paragraphs("9", inserted)).toEqual([
      { text: "А🔹", align: "center", runs: [{ text: "А", bold: true }, { text: "🔹", bold: true, italic: true }] },
      { text: "Б", align: "center", runs: [{ text: "Б", bold: true }] },
      { text: "В", align: "right" },
    ]);
    const removed = replaceText(inserted, { from: 0, to: 6 }, "");
    expect(paragraphs("9", removed)).toEqual([{ text: "В", align: "right" }]);
  });

  it("preserves the following paragraph's alignment when replacing complete lines", () => {
    const format: TextFormat = { marks: [], align: { 0: "center", 1: "right", 2: "left" } };
    const edited = replaceText({ text: "А\nБ\nВ", format }, { from: 0, to: 2 }, "Г\nД\n");
    expect(edited.text).toBe("Г\nД\nБ\nВ");
    expect(edited.format?.align).toEqual({ 0: "center", 1: "center", 2: "right", 3: "left" });
  });

  it("reports the caret style at paragraph starts and inside a run before plain text", () => {
    const blocks = paragraphs("9", {
      text: "Перший\nДругий запис",
      format: { marks: [{ from: 7, to: 13, bold: true }], align: { 1: "right" } },
    });
    for (const at of [7, 9, 13]) {
      expect(selectionStyle(blocks, { from: at, to: at })).toEqual({ bold: true, align: "right" });
    }
    expect(selectionStyle(blocks, { from: 14, to: 14 })).toEqual({ align: "right" });
  });

  it("shows only formatting common to the entire text selection", () => {
    const blocks = paragraphs("9", {
      text: "АБВ\nГ",
      format: {
        marks: [{ from: 0, to: 1, underline: true, bold: true }, { from: 1, to: 3, underline: true }],
        align: { 0: "center", 1: "left" },
      },
    });
    expect(selectionStyle(blocks, { from: 0, to: 1 })).toEqual({ bold: true, underline: true, align: "center" });
    expect(selectionStyle(blocks, { from: 0, to: 3 })).toEqual({ underline: true, align: "center" });
    expect(selectionStyle(blocks, { from: 0, to: 5 })).toEqual({ align: undefined });
  });

  it("does not serialize line breaks as visible text or lose marks across blank paragraphs", () => {
    const text = "А\n\nБ\nВ";
    const format = applyStyle(undefined, { from: 0, to: 4 }, { underline: true });
    const parts = paragraphs("8", { text, format });
    expect(parts).toEqual([
      { text: "А", runs: [{ text: "А", underline: true }] }, { text: "" },
      { text: "Б", runs: [{ text: "Б", underline: true }] }, { text: "В" },
    ]);
    expect(sliceParagraph(parts[2], 0, 1, "1. ")).toEqual({
      text: "1. Б", runs: [{ text: "1. " }, { text: "Б", underline: true }],
    });
  });

  it("rejects invalid markup, broken surrogate pairs, overlapping marks and invalid line indexes", () => {
    const text = "А🔹\nБ";
    const mark = { from: 1, to: 3, bold: false };
    expect(validFormat(text, { marks: [mark], align: { 1: "both" } })).toBe(true);
    for (const marks of [
      [mark, mark], [{ ...mark, from: 2 }], [{ ...mark, to: 2 }], [{ ...mark, from: -1 }],
      [{ ...mark, to: 6 }], [{ ...mark, bold: "true" }], [{ ...mark, html: "<b>" }], [{ from: 1, to: 3 }],
    ]) expect(validFormat(text, { marks, align: {} })).toBe(false);
    for (const align of [{ 2: "left" }, { 0: "top" }, { "-1": "center" }, { "01": "right" }]) {
      expect(validFormat(text, { marks: [], align })).toBe(false);
    }
  });
});

describe("Formatted PBD drafts and Word export payloads", () => {
  it("passes each company's generated 3.3 results to Word as separate bold fragments", () => {
    const recon = "Розвідка противника та виконання спланованих завдань";
    const strike = "Вогневе ураження противника та виконання спланованих завдань";
    const period = " за період з 18:01 год 11.12.2026 по 18:00 год 12.12.2026 ";
    const reports = ["А", "Б"].map((letter, i) => {
      const unit = "Група " + letter;
      const opening = [
        "Штурмові дії " + unit + " по противнику не проводились.",
        recon + " " + unit + period + (i ? "0" : "4"),
        strike + " " + unit + period + (i ? "4" : "0"),
      ];
      return { ...source, unit, path: letter + ".docx", fingerprint: letter, sections: { "3.3": opening.join("\n") } };
    });
    const state = changeSources(newPbdSummary(), reports);
    const results = summaryDocument(reopen(state)).lines.filter((l) => l.text.includes(period));
    expect(results.map((l) => l.runs?.filter((r) => r.bold).map((r) => r.text))).toEqual([
      ["здійснено 4 розвідувальні вильоти."], ["не здійснювалися."],
      ["не здійснювалися."], ["здійснено 4 ударних вильоти."],
    ]);
    for (const [i, line] of results.entries()) {
      expect(line.kind).toBe("body");
      expect(line.text).toContain(reports[Math.floor(i / 2)].unit);
      expect(line.runs?.map((r) => r.text).join("")).toBe(line.text);
    }
  });

  it("inherits the 3.3 result style, allows manual suppression and restores it on clear", () => {
    const intro = "Розвідка противника та виконання спланованих завдань Групи А за період з 18:01 год 11.12.2026 по 18:00 год 12.12.2026 ";
    const result = "не здійснювалися.";
    const text = intro + result;
    const standard = [{ text: intro }, { text: result, bold: true }];
    expect(paragraphs("3.3", { text })[0].runs).toEqual(standard);
    expect(paragraphs("9", { text })).toEqual([{ text }]);
    const range = { from: intro.length, to: text.length };
    const manual = applyStyle(undefined, range, { bold: false, italic: true });
    const edited = reopen(editSection(draft(), "3.3", text, manual));
    const line = (s: PbdSummaryState) => summaryDocument(s).lines.find((item) => item.text === text);
    expect(line(edited)?.runs).toEqual([{ text: intro }, { text: result, bold: false, italic: true }]);
    const reset = reopen(editSection(edited, "3.3", text, applyStyle(manual, range, null)));
    expect(reset.formats).toBeUndefined();
    expect(line(reset)?.runs).toEqual(standard);
  });

  it("preserves manual edits and independent notes on source replacement and resets just the override", () => {
    const override: TextFormat = { marks: [{ from: 0, to: 4, bold: true }], align: { 0: "right" } };
    const note: TextFormat = { marks: [{ from: 0, to: 2, italic: true }], align: { 0: "left" } };
    const edited = editSection(draft(), "9", "Звіт А.", override);
    const annotated = editAddition(edited, "9", "Ще запис.", note);
    const fresh = { ...source, fingerprint: "b", sections: { "9": "Новий запис." } };
    const updated = reopen(changeSources(annotated, [fresh]));
    expect(updated.review).toEqual(["9"]);
    expect(updated.formats).toEqual({ overrides: { "9": override }, additions: { "9": note } });
    const lines = summaryDocument(updated).lines;
    expect(lines).toContainEqual({
      kind: "body", text: "Звіт А.", align: "right", runs: [{ text: "Звіт", bold: true }, { text: " А." }],
    });
    const extra = { kind: "body", text: "Ще запис.", align: "left", runs: [{ text: "Ще", italic: true }, { text: " запис." }] };
    expect(lines).toContainEqual(extra);
    const restored = reopen(editSection(updated, "9", undefined));
    expect(restored.review).toEqual([]);
    expect(restored.formats).toEqual({ additions: { "9": note } });
    expect(summaryDocument(restored).lines).toContainEqual({ kind: "body", text: "Новий запис." });
    expect(summaryDocument(restored).lines).toContainEqual(extra);
    const plain = reopen(editAddition(restored, "9", "Без стилю."));
    expect(plain.formats).toBeUndefined();
    expect(summaryDocument(plain).lines).toContainEqual({ kind: "body", text: "Без стилю." });
  });

  it("slices 2.2 at a unit label without shifting styles past the separator", () => {
    const label = source.unit + ":";
    const text = label + "   Перший запис.";
    const format: TextFormat = {
      marks: [{ from: 0, to: text.indexOf(" запис"), italic: true, bold: false }], align: { 0: "center" },
    };
    const lines = summaryDocument(reopen(editSection(draft(), "2.2", text, format))).lines;
    expect(lines).toContainEqual({
      kind: "unit", text: label, align: "center", runs: [{ text: label, italic: true, bold: false }],
    });
    expect(lines).toContainEqual({
      kind: "body", text: "Перший запис.", align: "center",
      runs: [{ text: "Перший", italic: true, bold: false }, { text: " запис." }],
    });
  });

  it("keeps the 7 introduction plain when appending a formatted empty-list message", () => {
    const state = draft();
    const prefix = state.introductions["7"] + " ";
    const text = "  Відсутні  ";
    const format = applyStyle(undefined, { from: 0, to: text.length }, { underline: true });
    const lines = summaryDocument(reopen(editSection(state, "7", text, format))).lines;
    expect(lines).toContainEqual({
      kind: "body", text: prefix + "Відсутні", runs: [{ text: prefix }, { text: "Відсутні", underline: true }],
    });
  });

  it("preserves all six tab-separated cells and stylings even across an empty cell", () => {
    const text = "1\tА\t\tБ\tГ\tД";
    const format = applyStyle(undefined, { from: 2, to: 6 }, { italic: true });
    const lines = summaryDocument(reopen(editAddition(draft(), "3.2", text, format))).lines;
    expect(lines).toContainEqual({
      kind: "row", text, runs: [{ text: "1\t" }, { text: "А\t\tБ", italic: true }, { text: "\tГ\tД" }],
    });
  });

  it("edits Windows text from a legacy draft and exports formatted lines without carriage returns", () => {
    const text = "Перший\r\nДругий";
    const restored = reopen(editSection(draft(), "9", text));
    expect(restored.overrides["9"]).toBe("Перший\nДругий");
    const format = applyStyle(undefined, { from: text.indexOf("Другий"), to: text.length }, { italic: true });
    expect(paragraphs("9", { text, format })).toEqual([
      { text: "Перший" }, { text: "Другий", runs: [{ text: "Другий", italic: true }] },
    ]);
  });

  it("rejects stale or orphaned format ranges on save and restore while accepting old drafts", () => {
    const legacy = editSection(draft(), "9", "А");
    expect(reopen(legacy)).toEqual(legacy);
    const bad = { marks: [{ from: 0, to: 2, bold: true }], align: {} };
    for (const formats of [{ overrides: { "9": bad } }, { additions: { "9": { marks: [], align: {} } } }]) {
      const state = { ...legacy, formats };
      expect(() => encodePbdSummary(state)).toThrow();
      expect(() => restorePbdSummary(JSON.stringify(state))).toThrow();
    }
  });
});
