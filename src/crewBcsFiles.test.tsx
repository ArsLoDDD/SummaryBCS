import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CrewSummaryTable } from "./CrewBcsSummaryWorkspace";
import SummaryApp from "./SummaryApp";
import { addCrewFiles, crewBcsFileDate, crewSummaryName, crewSummaryOutput } from "./crewBcsFiles";
import { mergeCrewWorkbooks, type CrewWorkbook } from "./crewBcsSummary";

const path = "C:\\Вхідні\\БЧС Екіпажі А 25.12.2026.xlsx";
const row = ["А", "Тип", "Код", "Приклад", "", "Один", "", "", "БГ", "", "", "", ""];
const workbook: CrewWorkbook = { footerLabel: "А", sections: [
  { title: "Смуга 1", compact: false, rows: [row, row.map((s) => s === "Один" ? "Два" : s)] },
  { title: "Інші", compact: true, rows: [["А", "Тип", "Три", "Не БГ", "", "Тест"]] },
] };

describe("Файли БЧС екіпажів у Summary", () => {
  it("previews and exports imported personnel only on request in both layouts", () => {
    const withNames = { ...workbook, sections: [
      { ...workbook.sections[0], personnel: [["сол. ЗРАЗОК А.Б.", "сол. ПРИКЛАД Г.Д."], []] },
      { ...workbook.sections[1], personnel: [["кап. ТЕСТ О.М."]] },
    ] };
    const files = [{ path, workbook }, { path: "new.xlsx", workbook: withNames }];
    expect(JSON.stringify(mergeCrewWorkbooks(files).sections)).not.toContain("ЗРАЗОК");
    const report = mergeCrewWorkbooks(files, null, "", true);
    expect(report).toMatchObject({ duplicates: 3, active: 2, compact: 1, warnings: [] });
    expect(report.sections.map((section) => section.personnel)).toEqual(withNames.sections.map((section) => section.personnel));
    const [full, compact] = report.sections.map((section) => renderToStaticMarkup(<CrewSummaryTable section={section} />));
    expect(full.match(/<th /g)).toHaveLength(14);
    expect(full).toContain("<div>сол. ЗРАЗОК А.Б.</div><div>сол. ПРИКЛАД Г.Д.</div>");
    expect(compact.match(/<th /g)).toHaveLength(7);
    expect(compact).toContain("кап. ТЕСТ О.М.");
  });
  it("identifies a single report day, ignoring directory names and repeated paths", async () => {
    const load = vi.fn(async () => workbook);
    const files = await addCrewFiles([], [path, path.replaceAll("\\", "/").toLowerCase(), "/тест 25.12.2026 (1).XLSX"], load);
    expect(load).toHaveBeenCalledTimes(2);
    expect(await addCrewFiles(files, [path], load)).toBe(files);
    expect(files.map((f) => f.date)).toEqual(["2026-12-25", "2026-12-25"]);
    expect(crewBcsFileDate("/21.12.2026/БЧС 2026-12-25.xlsx")).toBe("2026-12-25");
    expect(crewBcsFileDate("/21.12.2026/Без дати.xlsx")).toBe("");
    expect(() => crewBcsFileDate("БЧС 29.02.2026.xlsx")).toThrow(/Некоректна дата/);
  });
  it("rejects mixed dates, temp files and incorrect formats before reading any of the batch", async () => {
    const load = vi.fn(async () => workbook);
    await expect(addCrewFiles([], [path, "Б 21.12.2026.xlsx"], load)).rejects.toThrow(/21\.12\.2026.*25\.12\.2026/);
    await expect(addCrewFiles([], ["~$А.xlsx"], load)).rejects.toThrow(/XLSX/);
    await expect(addCrewFiles([], ["А.docx"], load)).rejects.toThrow(/XLSX/);
    expect(load).not.toHaveBeenCalled();
    const files = await addCrewFiles([], [path], load);
    await expect(addCrewFiles(files, ["Б.xlsx", "В.xlsx"], async (p) => {
      if (p === "В.xlsx") throw new Error("Пошкоджено");
      return workbook;
    })).rejects.toThrow(/В.xlsx.*Пошкоджено/);
    expect(files).toHaveLength(1);
  });
  it("uses a safe summary filename and protects the source workbook", async () => {
    const files = await addCrewFiles([], [path], async () => workbook);
    expect(crewSummaryName("А/Б", "2026-12-25")).toBe("Зведений БЧС Екіпажі А-Б 25.12.2026.xlsx");
    expect(new TextEncoder().encode(crewSummaryName("Я".repeat(250), "2026-12-25")).length).toBeLessThanOrEqual(255);
    expect(() => crewSummaryOutput(path.slice(0, -5).toUpperCase(), files)).toThrow(/іншим ім’я/);
    expect(crewSummaryOutput("Вихід", files)).toBe("Вихід.xlsx");
  });
  it("shows the new BCS tab, both tables and vertical merges in the preview", () => {
    const app = renderToStaticMarkup(<SummaryApp />);
    expect(app).toContain(">Зведення БЧС екіпажів</button>");
    const report = mergeCrewWorkbooks([{ path, workbook }]);
    const [full, compact] = report.sections.map((section) => renderToStaticMarkup(<CrewSummaryTable section={section} />));
    expect(full.match(/<th /g)).toHaveLength(13);
    expect(full).toMatch(/rowSpan="2"/i);
    expect(full.match(/>Приклад</g)).toHaveLength(1);
    expect(compact.match(/<th /g)).toHaveLength(6);
    expect(compact).toContain(">Три<");
  });
});
