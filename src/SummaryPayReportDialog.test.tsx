import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SummaryPayReportDialog } from "./SummaryPayReportDialog";
import { indexPaySources, newSummaryPay, payMonthRows } from "./summaryPayModel";
import { reportHeader } from "./summaryPayReport";
import type { PayBcsFile, PayReportSetup } from "./summaryPayTypes";

vi.mock("./EditorDialog", () => ({
  EditorDialog: ({ children, secondaryActions, submitLabel, submitDisabled, showSubmit }: {
    children: ReactNode; secondaryActions: ReactNode; submitLabel: string; submitDisabled: boolean; showSubmit?: boolean;
  }) => <form>{children}{secondaryActions}{showSubmit !== false && <button type="submit" disabled={submitDisabled}>{submitLabel}</button>}</form>,
}));

const month = "2026-12";
const units = ["Перша", "Друга", "Третя", "Четверта"];
const bcs: PayBcsFile = { kind: "bcs", date: month + "-05", fileName: "test.xlsx", warnings: [],
  people: units.map((unit) => ({ fullName: "МАКЕТ " + unit, rank: "Звання", position: "Посада", location: "ШТАБ", unit })) };
const header = { ...reportHeader({ independent: [], headers: {} }, ""), unitShortName: "Тест", militaryUnit: "Тест", unitFullNameGenitive: "Зразка" };
const setup = { combined: units.slice(0, 2), independent: [units[2]], headers: {
  battalion: header, "unit:Третя": { ...header, unitShortName: "Третя" },
} };
function render(settings?: PayReportSetup) {
  const state = { ...newSummaryPay(), month, files: [bcs], reportMonths: settings ? { [month]: settings } : undefined };
  const index = indexPaySources(state.files, month);
  return renderToStaticMarkup(<SummaryPayReportDialog state={state} rows={payMonthRows(state, index, month + "-31")}
    units={units} filter="" index={index} native busy={false} onClose={vi.fn()} onSave={vi.fn()} onPerson={vi.fn()} onExport={vi.fn()} />);
}

describe("Підрозділи для рапортів", () => {
  it("не експортує всі підрозділи до вибору", () => {
    const html = render();
    expect(html.match(/role="radiogroup"/gu)).toHaveLength(4);
    expect(html).toContain("Усі разом");
    expect(html).toContain("Усі окремо");
    expect(html).toContain("Не включати");
    expect(html).not.toContain('type="submit"');
  });

  it("показує точний склад спільного рапорту, окремий рапорт і готовність кожного файлу", () => {
    const html = render(setup);
    expect(html).toContain("<p>Перша, Друга</p>");
    expect(html).toContain("Готово · осіб 2");
    expect(html).toContain("Готово · осіб 1");
    expect(html).toContain("Зберегти всі · 2");
    expect(html).toContain("Зберегти поточний");
    const missing = render({ ...setup, headers: { battalion: header } });
    expect(missing).toContain("Заповніть реквізити · осіб 1");
    expect(missing).toMatch(/disabled="">Зберегти всі · 2/u);
    expect(missing).toContain('<button type="submit">Зберегти поточний</button>');
  });
});
