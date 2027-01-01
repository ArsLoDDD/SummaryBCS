import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { makeSummaryReport, summaryReportName, type ReportPreview, type ReportSection } from "./summaryPayReport";
import type { PayApproval, PayReportHeader } from "./summaryPayTypes";

// Collect every destination before writing the first file. Cancelling a save
// dialog therefore leaves the entire batch untouched.
export async function savePayReports(month: string, items: { header: PayReportHeader; preview: ReportPreview }[],
  sections: ReportSection[], approvals?: PayApproval[]) {
  const reports = items.map(({ header, preview }) => makeSummaryReport(month, header, sections, preview, approvals));
  const targets: string[] = [];
  const used = new Set<string>();
  for (const [i, { header }] of items.entries()) {
    const selected = await save({
      title: items.length === 1 ? "Зберегти рапорт на ДВ" : `Рапорт ${i + 1} з ${items.length} · ${header.unitShortName}`,
      defaultPath: summaryReportName(month, header, sections), filters: [{ name: "Excel", extensions: ["xlsx"] }],
    });
    if (!selected) return [];
    const path = /\.xlsx$/iu.test(selected) ? selected : selected + ".xlsx";
    const key = path.normalize().replaceAll("\\", "/").toLowerCase();
    if (used.has(key)) throw new Error("Для двох рапортів вибрано один файл. Виберіть різні назви. Файлів не записано.");
    used.add(key);
    targets.push(path);
  }
  const saved: string[] = [];
  for (const [i, report] of reports.entries()) {
    try {
      saved.push(await invoke<string>("payments_export_report", { report, outputPath: targets[i] }));
    } catch (error) {
      if (reports.length === 1) throw error;
      throw new Error(`Збережено ${saved.length} з ${reports.length}. Помилка для «${report.unitShortName}». ${error instanceof Error ? error.message : error}`);
    }
  }
  return saved;
}
