import { renderToStaticMarkup } from "react-dom/server";
import { BrTextCatalogBrowser } from "./BrTextPicker";
import { startDocumentText } from "./documentTextFields";
import { newSpreadsheetPattern } from "./documentPlaceholders";
import { describe, expect, it } from "vitest";
import { appendReportText, reportCatalog } from "./ReportTextPicker";
import { catalogFromWorkbook } from "./brLocalCatalog";

const catalog = catalogFromWorkbook({ fileName: "Зразок.xlsx", cells: [
  ["Назва задачі", "Текст БР", "Текст ПБД", "Текст ЖБД", "Примітка"],
  ["Опис", "А", "Б", "В", "Примітка до рядка"],
  ["Опис", "Г", "", "Д"],
  ["Опис", "Е", "Є", ""],
].flatMap((row, i) => row.map((text, j) => ({ text, sheet: "Тексти", address: "ABCDE"[j] + (i + 1) }))) });

describe("manual report text insertion", () => {
  it("preserves the chosen column and source row even when labels repeat or cells are blank", () => {
    const before = structuredClone(catalog);
    const pbd = reportCatalog(catalog, "pbdText");
    const journal = reportCatalog(catalog, "jbdText");
    expect(pbd.entries.map(({ text, row }) => [text, row])).toEqual([["Б", 2], ["Є", 4]]);
    expect(journal.entries.map(({ text, row }) => [text, row])).toEqual([["В", 2], ["Д", 3]]);
    expect(journal.entries[0].note).toBe("Примітка до рядка");
    expect(catalog).toEqual(before);
  });
  it("does not erase or trim an existing note", () => {
    expect(appendReportText("", " А ")).toBe(" А ");
    expect(appendReportText("Б", "В")).toBe("Б\nВ");
    expect(appendReportText("Г\n", "Д")).toBe("Г\nД");
  });
});

it("includes standalone reference columns while excluding empty and unrelated cells", () => {
  const only = { ...catalog.entries[0], label: "Приклад", id: "ref", text: "", pbdText: "Довідка", jbdText: "" };
  const current = { ...catalog, reportEntries: [only] };
  expect(reportCatalog(current, "pbdText").entries.at(-1)).toMatchObject({ id: "ref", text: "Довідка" });
  expect(reportCatalog(current, "jbdText")).toEqual(reportCatalog(catalog, "jbdText"));
});

describe("спільний список задач", () => {
  it.each([["ПБД", "pbdText", "Б"], ["ЖБД", "jbdText", "В"]] as const)("показує лише потрібну колонку %s", (name, column, content) => {
    const html = renderToStaticMarkup(<BrTextCatalogBrowser inline documentLabel={name}
      catalog={reportCatalog(catalog, column)} disabled={false} loading={false} loadFailed={false} render={(fields) => fields} />);
    expect(html).toContain('aria-label="Знайти задачу"');
    expect(html).toContain("<h4>Текст " + name + "</h4>");
    expect(html).toContain('<pre class="br-catalog-body">' + content + '</pre>');
    expect(html).not.toContain("Текст БР");
    expect(html).not.toContain("Excel");
    expect(html).not.toContain('aria-haspopup="listbox"');
    expect(html).toContain("Примітка до рядка");
  });
  it("uses the report date for the preview and editable fields and respects longer report limits", () => {
    const date = "2024-02-29";
    const text = "01.02.2026 " + "Опис ".repeat(910) + "{{Чергування}}";
    const draft = startDocumentText(newSpreadsheetPattern(text, date), 8000, "", "", date);
    expect(draft.fill?.times?.date).toBe(date);
    expect(draft.text).toContain("29.02.2024");
    const html = renderToStaticMarkup(<BrTextCatalogBrowser inline documentLabel="ЖБД" selectedDate={date} textLimit={8000}
      catalog={{ fileName: "Демо", entries: [{ ...catalog.entries[0], text }] }} disabled={false} loading={false}
      loadFailed={false} onInsertText={() => {}} render={(fields) => fields} />);
    expect(html).toContain("29.02.2024");
    expect(html).not.toContain('disabled=""');
  });
  it("offers settings for a missing report column without showing another type", () => {
    const html = renderToStaticMarkup(<BrTextCatalogBrowser inline documentLabel="ПБД" catalog={{ fileName: "Пусто", entries: [] }}
      disabled={false} loading={false} loadFailed={false} onOpenSettings={() => {}} render={(fields) => fields} />);
    expect(html).toContain("Немає задач для ПБД");
    expect(html).toContain("Відкрити параметри");
  });
});
