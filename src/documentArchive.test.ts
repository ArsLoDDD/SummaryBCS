import { describe, expect, it } from "vitest";
import { createPbdWorkspace, openPbdDate } from "./pbdModel";
import { brArchiveDate, changedJournalDays, type JournalInputs } from "./documentArchive";
import { createBrDocument } from "./brModel";
import { createJournalSheet, editJournalSheet } from "./journalSheet";

const date = "2026-12-31";
const next = "2027-01-01";
describe("background archive", () => {
  it("replaces the last automatic value with the template without publishing neighboring empty days", () => {
    const { days } = openPbdDate(createPbdWorkspace(date), next, "");
    const initial = { days: { ...days, [date]: { ...days[date], values: { equipment_losses_details: "Запис" } } } };
    const zeroes = { days: { ...days, [date]: { ...days[date], values: { own_personnel_total: "0" } } } };
    for (const [before, current] of [[initial, { days }], [initial, zeroes], [undefined, zeroes]] as const) {
      const changes = changedJournalDays(before, current);
      expect(changes.map((d) => d.date)).toEqual([date]);
      expect(changes[0].fields).toMatchObject({ "1": "Без змін.", "10.1": "Відсутні." });
    }
  });
  it("does not publish empty days on navigation and only regenerates changed dates", () => {
    const { days } = openPbdDate(createPbdWorkspace(date), next, "");
    const initial = { days };
    expect(changedJournalDays(undefined, initial)).toEqual([]);
    const revised = { days: { ...days, [date]: { ...days[date], values: { assault_actions: "Рядок" } } } };
    const edited = changedJournalDays(initial, revised);
    expect(edited.map((item) => item.date)).toEqual([date]);
    expect(edited[0].fields["6.2"]).toBe("Рядок");
    expect(changedJournalDays(revised, revised)).toEqual([]);
    const notes = { ...revised, entries: [{ id: "a", date: next, text: "Додаток" }] };
    expect(changedJournalDays(revised, notes).map((item) => item.date)).toEqual([next]);
  });
  it("preserves manual fields across automatic updates and refreshes editable note sets", () => {
    const source = createJournalSheet(date);
    const sheet = editJournalSheet(undefined, { ...source, fields: { ...source.fields, "5": "Вручну" } }, source);
    const prior: JournalInputs = { days: {}, sheets: { [date]: sheet }, entries: [{ id: "a", date, text: "ABC" }] };
    const [day] = changedJournalDays(undefined, prior);
    expect(day.fields).toMatchObject({ "5": "Вручну", "6.2": "ABC" });
    const [now] = changedJournalDays({ ...prior, sheets: { [date]: day } }, { ...prior, entries: [{ id: "a", date, text: "XYZ" }] });
    expect(now.fields).toMatchObject({ "5": "Вручну", "6.2": "XYZ" });
  });
  it("respects the date in the document and falls back to creation in Kyiv only for a missing date", () => {
    const doc = createBrDocument({ fileName: "Sample.docx", bytes: [80, 75, 3, 4],
      paragraphs: [{ id: "p:0", text: "ABC" }] }, new Date("2026-12-31T23:00:00Z"));
    expect(brArchiveDate(doc)).toBe(next);
    doc.fieldValues["{{Дата документа}}"] = "31.12.2026";
    expect(brArchiveDate(doc)).toBe(date);
    doc.fieldValues["{{Дата документа}}"] = "31.02.2026";
    expect(brArchiveDate(doc)).toBeUndefined();
  });
});
