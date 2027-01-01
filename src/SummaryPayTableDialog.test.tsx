import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SummaryPayTableDialog } from "./SummaryPayTableDialog";
import { newSummaryPay } from "./summaryPayModel";
import { preparePayTable, type PayTablePlan } from "./summaryPayTable";

vi.mock("./EditorDialog", () => ({
  EditorDialog: ({ children, submitDisabled, submitLabel }: { children: ReactNode; submitDisabled: boolean; submitLabel: string }) =>
    <form>{children}<button type="submit" disabled={submitDisabled}>{submitLabel}</button></form>,
}));

const month = "2026-12";
const name = "ПРИКЛАД Олена";
const date = month + "-10";
const difference = { id: "test", name, date, current: "30", incoming: "30", currentUnit: "Рота А", incomingUnit: "Рота Б" } as const;
function render(conflicts: PayTablePlan["conflicts"], shared = false) {
  const person = { id: "test", fullName: name, rank: "", position: "", unitName: "Рота Б", category: "regular" as const,
    discipline: "" as const, includedInReport: true, days: { [date]: "30" as const } };
  const source = preparePayTable({ ...newSummaryPay(), month }, { month, unitName: person.unitName, people: [person] });
  const plan = { ...source, shared, conflicts, added: [], updated: 0, filled: 0 };
  return renderToStaticMarkup(<SummaryPayTableDialog fileName="Виплати.xlsx" plan={plan} onClose={vi.fn()} onApply={vi.fn()} />);
}

describe("Вибір підрозділу за спірні дні у виплатах", () => {
  it("offers two distinct units even for identical rates and lets the recipient keep every current day", () => {
    const html = render([difference, { ...difference, date: month + "-11", incoming: "БР" }]);
    expect(html).toContain('role="radiogroup" aria-label="ПРИКЛАД Олена · 10.12.2026"');
    expect(html).toContain("Рота А · 30");
    expect(html).toContain("Рота Б · 30");
    expect(html).toContain("Рота Б · 100");
    for (const index of [0, 1]) {
      const radios = html.match(new RegExp('<input type="radio" name="unit-' + index + '"[^>]*>', "gu"))!;
      expect(radios).toHaveLength(2);
      expect(radios[0]).toContain("checked");
      expect(radios[1]).not.toContain("checked");
    }
    expect(html).toContain("Взяти з файлу");
    expect(html).toContain('<button type="submit">Підтвердити вибір</button>');
  });

  it("requires a parent unit for a legacy file without a reporting company", () => {
    const plan = preparePayTable({ ...newSummaryPay(), month }, { month, unitName: "", people: [{
      id: "test", fullName: name, rank: "", position: "", unitName: "Екіпаж Ранок", category: "regular",
      discipline: "", includedInReport: true, days: { [date]: "30" },
    }] });
    const html = renderToStaticMarkup(<SummaryPayTableDialog fileName="Виплати.xlsx" plan={plan} onClose={vi.fn()} onApply={vi.fn()} />);
    expect(html).toContain("Назва підрозділу для імпорту виплат");
    expect(html).toContain("Оберіть або введіть підрозділ");
    expect(html).toContain('<button type="submit" disabled="">Імпортувати</button>');
    expect(html).not.toContain("Екіпаж Ранок");
  });

  it("retains opt-in replacement for ordinary and shared-table differences", () => {
    for (const html of [render([{ id: "test", name, date, current: "30", incoming: "БР" }]), render([difference], true)]) {
      expect(html).toContain("Замінити всі розбіжності");
      expect(html).not.toContain('type="radio"');
      expect(html).not.toContain("checked");
    }
  });
});
