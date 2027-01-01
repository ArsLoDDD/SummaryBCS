import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PayRemoveRowDialog, PaySourcesDialog } from "./SummaryPayFiles";
import { SummaryPayGrid } from "./SummaryPayGrid";
import { SummaryPayCard } from "./SummaryPayCard";
import { changePayDays, indexPaySources, newSummaryPay, payMonthRows } from "./summaryPayModel";
import { removePayRow, restorePayRow, visiblePayUnits } from "./summaryPayRemoval";
import { payReportPreview } from "./summaryPayReport";
import { payPersonId, restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import { applyPayTable, preparePayTable } from "./summaryPayTable";
import { buildSharedTable, parseSharedTable } from "./summaryPayTransfer";
import type { SummaryPayState } from "./summaryPayTypes";

vi.mock("./EditorDialog", () => ({
  EditorDialog: ({ children, title, submitLabel, destructive, secondaryActions, submitDisabled }: {
    children: ReactNode; title: string; submitLabel: string; destructive: boolean; secondaryActions?: ReactNode; submitDisabled?: boolean;
  }) => <form><h3>{title}</h3>{children}{secondaryActions}
    <button type="submit" disabled={submitDisabled} data-danger={destructive}>{submitLabel}</button></form>,
}));
const first = "1 рота", second = "2 рота", month = "2026-12", day = (n: number) => month + "-" + String(n).padStart(2, "0");
const name = "ПРИКЛАД Марія", id = payPersonId(name);
const start = (): SummaryPayState => ({ ...newSummaryPay(), month });
const reload = (state: SummaryPayState) => restoreSummaryPay(JSON.parse(serializeSummaryPay(state)));
const index = (s: SummaryPayState) => indexPaySources(s.files, month, s.editorTables?.[month]);
const rows = (s: SummaryPayState) => payMonthRows(s, index(s), day(31));
const file = (unitName: string, date: string) => ({ unitName, month, people: [{
  fullName: name, rank: "", position: "", unitName: "ЕКІПАЖ", id: unitName, category: "regular" as const,
  includedInReport: true, discipline: "" as const, days: { [date]: "БР" as const },
}] });
const add = (state: SummaryPayState, unit: string, date: string) =>
  reload(applyPayTable(preparePayTable(state, file(unit, date)), new Set()));
const split = () => add(add(start(), first, day(1)), second, day(2));

describe("Видалення рядка виплат із підтвердженням", () => {
  it("removes only one unit, keeps its source for recovery and omits those days from both report and JSON", () => {
    const state = changePayDays(split(), id, day(1), day(1), "30Б", first);
    const original = structuredClone(state);
    const next = reload(removePayRow(state, rows(state)[0], first));
    expect(state).toEqual(original);
    expect(next.editorTables).toEqual(state.editorTables);
    expect(rows(next)).toHaveLength(1);
    expect(visiblePayUnits(index(next).units, rows(next), next.removedRows![month])).toEqual([second]);
    const repeated = preparePayTable(next, file(first, day(1)));
    expect(repeated.excel?.units).toEqual([second]);
    expect(repeated.skipped[0]).toContain("Видалені рядки");
    expect(rows(next)[0].cells[0]).toMatchObject({ active: false, removed: true });
    expect(rows(next)[0].cells[1]).toMatchObject({ active: true, unit: second, choice: "БР" });
    expect(() => changePayDays(next, id, day(1), day(1), "БР")).toThrow();
    const report = payReportPreview(next, rows(next), index(next), [first, second], [], "", ["10", "100"]);
    expect(report.people[0].days).toEqual({ [day(2)]: "БР" });
    expect(report.counts["10"].days).toBe(0);
    for (const v of [1, 2] as const) {
      const shared = parseSharedTable(JSON.stringify(buildSharedTable(next, rows(next), index(next), v)));
      expect(shared.people[0].calendar.slice(0, 2)).toEqual([null, second]);
      expect(shared.people[0].days).toEqual({ [day(2)]: "БР" });
    }
    expect(reload(restorePayRow(next, id, first))).toEqual(original);
    const final = reload(removePayRow(next, rows(next)[0], second));
    expect(rows(final)).toEqual([]);
    expect(rows(add(final, first, day(1)))).toEqual([]);
    expect(rows(restorePayRow(final, id, first))[0].cells[0].choice).toBe("30Б");
  });

  it("handles people supplied by BCS alone, leaving other people, months and files untouched", () => {
    const s = start();
    const other = "МАКЕТ Максим";
    s.files = [{ date: day(1), fileName: "test.xlsx", kind: "bcs", warnings: [], people: [name, other].map((fullName) =>
      ({ fullName, rank: "", position: "", unit: first, location: "ШТАБ" })) }];
    const next = reload(removePayRow(s, rows(s)[0], first));
    expect(next.files).toEqual(s.files);
    expect(visiblePayUnits(index(next).units, rows(next), next.removedRows![month])).toEqual([first]);
    expect(rows(next).map((row) => row.fullName)).toEqual([other]);
    expect(buildSharedTable(next, rows(next), index(next)).people.map((p) => p.fullName)).toEqual([other]);
    expect(payMonthRows({ ...next, month: "2027-01" })).toHaveLength(2);
    expect(() => removePayRow(next, rows(s)[0], first)).toThrow();
    expect(() => removePayRow(s, rows(s)[0], second)).toThrow();
  });

  it("offers deletion only in the card and confirms the clicked unit, not the last one", () => {
    const s = split(), [row] = rows(s);
    const grid = renderToStaticMarkup(<SummaryPayGrid month={month} rows={[row]} units={[first, second]} unit=""
      setUnit={vi.fn()} sources={new Set()} onPerson={vi.fn()} onCell={vi.fn()} />);
    expect(grid).not.toContain("Видалити рядок");
    expect(grid).not.toContain("lucide-trash");
    const confirm = vi.fn();
    expect(row.unit).toBe(second);
    for (const unit of [first, second]) {
      const card = renderToStaticMarkup(<SummaryPayCard row={row} rowUnit={unit} defaultStart={day(1)}
        units={[first, second]} onSave={vi.fn()} onClose={vi.fn()} onRemove={confirm} />);
      expect(card).toContain(">Видалити рядок</button>");
      expect(card).toContain("<strong>" + unit + "</strong>");
    }
    const dialog = renderToStaticMarkup(<PayRemoveRowDialog month={month} row={row} unit={first} onConfirm={confirm} onClose={vi.fn()} />);
    expect(confirm).not.toHaveBeenCalled();
    expect(dialog).toContain(name);
    expect(dialog).toContain(first);
    expect(dialog).toContain("2026");
    expect(dialog).toContain('data-danger="true"');
    expect(dialog).not.toContain(second);
    const fromReport = renderToStaticMarkup(<PayRemoveRowDialog month={month} row={row} onConfirm={confirm} onClose={vi.fn()} />);
    expect(fromReport.match(/type="radio"/gu)).toHaveLength(2);
    expect(fromReport).toContain('type="submit" disabled=""');
    expect(fromReport).not.toContain('checked=""');
    const next = removePayRow(s, row, first);
    const recovery = renderToStaticMarkup(<PaySourcesDialog files={[]} index={index(next)} onClose={vi.fn()} onRemove={vi.fn()}
      removed={{ month, rows: next.removedRows![month], restore: vi.fn() }} />);
    expect(recovery).toContain("Відновити");
    expect(recovery).toContain(name);
    expect(recovery).toContain(first);
  });

  it("validates removal records on reload", () => {
    for (const invalid of [{ wrong: { [id]: [first] } }, { [month]: { x: [first] } }, { [month]: { [id]: [first, first] } }]) {
      expect(() => restoreSummaryPay({ ...JSON.parse(serializeSummaryPay(start())), removedRows: invalid })).toThrow();
    }
  });
});
