import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { newSummaryPay } from "./summaryPayModel";
import { savePayReports } from "./summaryPayExport";
import { reportHeader, type ReportPreview } from "./summaryPayReport";
import { restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: vi.fn() }));
const month = "2026-12";
const setup = { independent: ["Третя"], combined: ["Перша", "Друга"], headers: {} };
function target(unit: string, day: string) {
  const header = { ...reportHeader(setup, unit), unitFullNameGenitive: "Підрозділу", militaryUnit: "Тест" };
  const preview: ReportPreview = {
    people: [{ id: "test", fullName: "МАКЕТ Тест", rank: "", position: "", taxId: "", category: "regular",
      discipline: "", includedInReport: true, days: { [month + "-" + day]: "30" } }],
    counts: { "30": { days: 1, people: 1 }, "10": { days: 0, people: 0 }, "100": { days: 0, people: 0 }, sanctions: { days: 0, people: 0 } },
    units: [unit], checks: [], missingTax: [],
  };
  return { header, preview };
}
const reports = [target("Спільний", "01"), target("Третя", "02")];
describe("Вибір підрозділів та збереження рапортів", () => {
  beforeEach(() => vi.resetAllMocks());
  it("keeps both explicit selections including empty, without changing older setups", () => {
    for (const selection of [setup, { ...setup, combined: [] }, { independent: ["Третя"], headers: {} }]) {
      const state = { ...newSummaryPay(), month, reportMonths: { [month]: selection } };
      expect(restoreSummaryPay(JSON.parse(serializeSummaryPay(state))).reportMonths).toEqual(state.reportMonths);
    }
    for (const combined of [["Третя"], ["Перша", "Перша"], [" "], [1]]) {
      const invalid = { ...newSummaryPay(), month, reportMonths: { [month]: { ...setup, combined } } };
      expect(() => restoreSummaryPay({ ...invalid, dictionary: [] })).toThrow();
    }
  });
  it("exports separate workbooks with their own header and person days", async () => {
    vi.mocked(save).mockResolvedValueOnce("a").mockResolvedValueOnce("b.xlsx");
    vi.mocked(invoke).mockResolvedValueOnce("a.xlsx").mockResolvedValueOnce("b.xlsx");
    expect(await savePayReports(month, reports, ["30"])).toEqual(["a.xlsx", "b.xlsx"]);
    expect(invoke).toHaveBeenCalledTimes(2);
    reports.forEach(({ header, preview }, i) => expect(invoke).toHaveBeenNthCalledWith(i + 1, "payments_export_report", {
      outputPath: i ? "b.xlsx" : "a.xlsx",
      report: expect.objectContaining({ unitShortName: header.unitShortName, people: preview.people }),
    }));
  });
  it("does not write any file on cancellation, repeated destinations or invalid headers", async () => {
    vi.mocked(save).mockResolvedValueOnce("a").mockResolvedValueOnce(null);
    expect(await savePayReports(month, reports, ["30"])).toEqual([]);
    vi.mocked(save).mockResolvedValueOnce("a").mockResolvedValueOnce("A.XLSX");
    await expect(savePayReports(month, reports, ["30"])).rejects.toThrow(/один файл/u);
    await expect(savePayReports(month, [reports[0], target("", "04")], ["30"])).rejects.toThrow(/назви/u);
    expect(invoke).not.toHaveBeenCalled();
  });
  it("identifies the failing unit and how many reports were saved", async () => {
    vi.mocked(save).mockResolvedValueOnce("a").mockResolvedValueOnce("b");
    vi.mocked(invoke).mockResolvedValueOnce("a.xlsx").mockRejectedValueOnce(new Error("Помилка запису"));
    await expect(savePayReports(month, reports, ["30"])).rejects.toThrow(/1 з 2.*Третя.*Помилка запису/u);
  });
});
