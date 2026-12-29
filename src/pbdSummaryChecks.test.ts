import { describe, expect, it } from "vitest";
import { anonymize } from "./anonEngine";
import {
  changeSources, editAddition, editSection, encodePbdSummary, generateParts, newPbdSummary,
  restorePbdSummary, summaryDocument, type PbdSummaryState, type SummarySource,
} from "./pbdSummaryModel";
import { locatePreviewRow, previewRequest, summaryFieldRequest } from "./pbdSummaryNavigation";

const heading = "У межах смуги оборони 000 обр ТрО (БРО 1 б):";
const other = "У межах БРО 33б 002 обр ТрО смуги оборони 002 обр ТрО:";
const intro = "ВИТРАТИ БОЄПРИПАСІВ, ІНЖЕНЕРНИХ ТА АВІАЦІЙНИХ ЗАСОБІВ УРАЖЕННЯ:";
const bk = "БК-ТЕСТ-001";
const label = "б\\к: " + bk;
const row = label + ": 1200г.";
const wrong = "В період з 18:01 год 10.12.2026 по 18:00 год 11.12.2026 запис.";
const fixed = "В період з 18:01 год 11.12.2026 по 18:00 год 12.12.2026 запис.";
function source(unit: string, detail: string, ledger: string): SummarySource {
  return { path: unit + ".docx", fileName: unit + ".docx", date: "2026-12-12", fingerprint: unit, unit,
    sections: { "3.3": detail, "7": ledger }, warnings: [] };
}
const batch = (...sources: SummarySource[]) => changeSources(newPbdSummary(), sources);
const part = (state: PbdSummaryState, id: string) => generateParts(state).find((p) => p.id === id)!;

describe("Checks in the merged PBD", () => {
  it("keeps weight in a de-identified source but publishes only the same name in the summary", () => {
    const original = [heading, "б\\к: Модель-37: 1200г.", intro, "Модель-37 – 1 шт."];
    const file = anonymize([{ name: "Тест.docx", kind: "pbd", sheets: [original.map((p) => [p])], warnings: [] }], []).files[0];
    const lines = file.sheets[0].flat();
    expect(lines[1]).toBe(row);
    expect(lines[3]).toBe(bk + " – 1 шт.");
    const state = batch(source("А", lines.slice(0, 2).join("\n"), lines.slice(2).join("\n")));
    expect(part(state, "3.3").text).toContain(label + ".");
    expect(part(state, "7").details).toEqual([]);
    expect(JSON.stringify(summaryDocument(state))).not.toContain("1200г");
    expect(state.sources[0].sections["3.3"]).toContain(row);
  });

  it("keeps contrary discrepancies visible even if the total happens to agree", () => {
    const a = source("Група А", [heading, row].join("\n"), bk + " – 2 шт.");
    const b = source("Група Б", [other, row, row].join("\n"), bk + " – 1 шт.");
    const state = batch(a, b);
    const seven = part(state, "7");
    expect(seven.expenseStatus).toContain("не виявлено");
    expect(seven.warning).toContain("вихідних ПБД");
    expect(seven.details?.map((d) => d.unit)).toEqual([a.unit, b.unit]);
    expect(seven.details?.[0].message).toMatch(/1 шт.*2 шт/u);
    expect(seven.details?.[1].message).toMatch(/2 шт.*1 шт/u);
    expect(part(changeSources(state, [a]), "7").details).toHaveLength(1);
  });

  it("rechecks edits and additions, restores drafts and removes only the suffix across differently styled runs", () => {
    const s = batch(source("Група А", heading + "\n" + row, bk + " – 1 шт."));
    const extra = row + " Далі";
    // A weight is only a recognized suffix at the end of a labelled entry.
    const addition = extra.replace(". Далі", "; Далі");
    const state = editAddition(s, "3.3", addition, {
      marks: [{ from: 0, to: addition.indexOf("1200"), bold: true },
        { from: addition.indexOf("1200"), to: addition.length, italic: true }], align: { 0: "right" },
    });
    expect(part(state, "7").details).toMatchObject([{ section: "7", message: expect.stringMatching(/2 шт.*1 шт/u) }]);
    const corrected = editSection(state, "7", bk + " – 2 шт.");
    const restored = restorePbdSummary(encodePbdSummary(corrected));
    expect(part(restored, "7").details).toEqual([]);
    expect(summaryDocument(restored).lines).toContainEqual({
      kind: "body", text: label + "; Далі", align: "right",
      runs: [{ text: label, bold: true }, { text: "; Далі", italic: true }],
    });
    expect(part(editSection(restored, "7", undefined), "7").details).toHaveLength(1);
  });

  it("repairs a saved split heading while keeping subsequent formatting and the original editable draft", () => {
    const legacy = "У межах смуги оборони 000 обр ТрО:\nБРО 1 б:\nІз стартової позиції «Тест».";
    const state = editSection(newPbdSummary(), "3.3", legacy, {
      marks: [{ from: legacy.indexOf("Із "), to: legacy.length, italic: true }], align: { 2: "right" },
    });
    const lines = summaryDocument(state).lines;
    expect(lines).toContainEqual({ kind: "unit", text: heading });
    const text = "Зі стартової позиції «Тест».";
    expect(lines).toContainEqual({ kind: "body", text, align: "right", runs: [{ text, italic: true }] });
    expect(state.overrides["3.3"]).toBe(legacy);
  });

  it("reports the actual source line, and highlights the right occurrence inside section 3.3", () => {
    const s = batch(source("Група А", [heading, "", wrong, wrong].join("\n"), "Відсутні."));
    const activity = part(s, "3.3");
    expect(activity.details?.map((r) => [r.unit, r.lineNumber])).toEqual([["Група А", 3], ["Група А", 4]]);
    expect(activity.details?.[0].message).toContain("11.12.2026–12.12.2026");
    const doc = summaryDocument(s);
    const focus = previewRequest(doc, activity, activity.details![1])!;
    const rows = [wrong, focus.heading, heading, wrong, wrong, focus.until!, wrong];
    expect(locatePreviewRow(rows, focus)).toEqual({ index: 4, exact: true });
    expect(locatePreviewRow(rows.slice(0, 4).concat(focus.until!, wrong), focus)).toEqual({ index: 1, exact: false });
    expect(part(editSection(s, "3.3", activity.auto + "\nДопис"), "3.3").details).toHaveLength(2);
    const updated = editSection(s, "3.3", activity.auto.replaceAll(wrong, fixed));
    expect(part(updated, "3.3").details).toEqual([]);
    expect(part(editAddition(updated, "3.3", wrong), "3.3").details).toHaveLength(1);
  });

  it("зіставляє пропущені й підставлені значення зі своїми абзацами у 3.3", () => {
    const state = batch(source("Група А", [
      "Штурмові дії Група А по противнику не проводились.",
      "Розвідка противника та виконання спланованих завдань Група А за період з 18:01 год 11.12.2026 по 18:00 год 12.12.2026 не здійснювалися.",
      heading, "Перший запис не заповнено.", "Другий запис не заповнено.",
    ].join("\n"), "Відсутні."));
    const activity = part(state, "3.3");
    const doc = summaryDocument(state);
    const rows = doc.lines.map((line) => line.text);
    expect(activity.details).toHaveLength(3);
    for (const issue of activity.details!) {
      const target = locatePreviewRow(rows, previewRequest(doc, activity, issue)!);
      expect(target.exact).toBe(true);
      expect(rows[target.index]).toBe(issue.line);
    }
    expect(activity.details![0].message).toContain("замовчуванням");
  });

  it("показує правильний блок підписанта й окрему останню сторінку без переносів Word", () => {
    const state = batch(source("Група А", heading, "Відсутні."));
    state.header.chiefRole = state.header.commanderRole = "Роль";
    const doc = summaryDocument(state);
    const rows = doc.lines.map((line) => line.text.replaceAll("\n", ""));
    expect(locatePreviewRow(rows, summaryFieldRequest(doc, "chiefRank")!).index).toBe(rows.lastIndexOf("Роль"));
    expect(locatePreviewRow(rows, summaryFieldRequest(doc, "commanderName")!).index).toBe(rows.indexOf("Роль"));
    expect(locatePreviewRow(rows, summaryFieldRequest(doc, "author")!).index).toBe(rows.length - 1);
  });

  it("знаходить окремий рядок кожного підрозділу при однакових помилках у п. 7", () => {
    const state = batch(...["А", "Б"].map((unit) => source(unit, heading + "\n" + row, bk + " – 2 шт.")));
    const ledger = part(state, "7");
    expect(ledger.details?.filter((item) => item.unit).map((item) => item.targetLine)).toEqual([1, 2]);
  });

  it("locates an expense missing in section 7 in the renumbered and cleaned detail", () => {
    const state = batch(source("Група", heading + "\n08:30 (12.12.2026), запис; " + row, "Відсутні."));
    const issue = part(state, "7").details![0];
    expect(issue).toMatchObject({ section: "3.3", unit: "Група", lineNumber: 2 });
    const doc = summaryDocument(state);
    const focus = previewRequest(doc, part(state, issue.section), issue)!;
    const rows = doc.lines.map((l) => l.text);
    const found = locatePreviewRow(rows, focus);
    expect(found.exact).toBe(true);
    expect(rows[found.index]).toBe("1) 08:30 (12.12.2026), запис; " + label + ".");
  });
});
