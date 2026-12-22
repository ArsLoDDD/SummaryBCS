import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SummaryPayCard } from "./SummaryPayCard";
import type { PayCell, PayProfile, PayRow } from "./summaryPayTypes";

vi.mock("./EditorDialog", () => ({
  EditorDialog: ({ title, children, submitDisabled }: { title: string; children: ReactNode; submitDisabled: boolean }) =>
    <form><h1>{title}</h1>{children}<button type="submit" disabled={submitDisabled}>Зберегти</button></form>,
}));

const date = (day: number) => "2026-12-" + String(day).padStart(2, "0");
const unit = "Група А";
const cells: PayCell[] = Array.from({ length: 7 }, (_, index) => ({
  date: date(index + 1), active: true, unit, autoUnit: unit, pbd: [], automatic: index === 4 ? undefined : "30",
}));
const row: PayRow = {
  id: "test", fullName: "ПРИКЛАД Олена", rank: "сержант", unit, firstSeen: date(2), lastSeen: date(7), cells,
};

function render(profile?: PayProfile, person = row) {
  const onSave = vi.fn();
  const before = JSON.stringify({ profile, person });
  const html = renderToStaticMarkup(<SummaryPayCard
    row={person} profile={profile} units={[unit, "Група Б"]} defaultStart={date(1)}
    onSave={onSave} onClose={vi.fn()} />);
  expect(onSave).not.toHaveBeenCalled();
  expect(JSON.stringify({ profile, person })).toBe(before);
  return html;
}

describe("individual Summary pay periods", () => {
  it("shows shared admission separately from the first and last recorded appearance", () => {
    const html = render();
    expect(html).toContain("Спільна дата · 01.12.2026");
    expect(html).toContain("З першої згадки · 02.12.2026");
    expect(html).toContain("До останньої згадки · 07.12.2026");
    expect(html).toContain("Перша згадка в БЧС · 02.12.2026 · Остання 07.12.2026");
    expect(html).toContain('value="2026-12-01"');
    expect(html).not.toContain('value="2026-12-02"');
    expect(html).not.toContain('value="2026-12-07"');
    expect(html).toContain("Додати період у штаті");
    expect(html).toContain("Додати підрозділ на період");
    expect(html).not.toContain("Повернути спільну дату");
    expect(html).toContain("Днів із позначкою 6");
    expect(html).toContain("01.12.2026 – 04.12.2026");
    expect(html).toContain("06.12.2026 – 07.12.2026");
  });

  it("splits the review at unit changes, the last active day and re-entry", () => {
    const html = render({
      periods: [{ from: date(1), through: date(3) }, { from: date(7) }],
      units: [{ from: date(2), through: date(3), unit: "Група Б" }],
    });
    expect(html).toContain("Повернути спільну дату");
    expect(html).toContain('aria-label="Період у штаті 2, з"');
    expect(html).toContain('aria-label="Період у підрозділі 1, до включно"');
    expect(html).toContain("Днів із позначкою 4");
    const review = html.split("<summary>")[1];
    expect(review).toContain("02.12.2026 – 03.12.2026</span><span>Група Б");
    expect(review).toContain("07.12.2026</span><span>Група А");
    expect(review).not.toContain("04.12.2026");
    expect(review).not.toContain("06.12.2026");
  });

  it("keeps typed unit names and manual day overrides apart from automatic choices", () => {
    const person = { ...row, cells: [cells[0], { ...cells[1], manual: "ЛІК" as const }, cells[2]] };
    const html = render({ units: [{ from: date(1), unit: "Окрема група" }] }, person);
    expect(html).toContain('value="Окрема група"');
    expect(html).toContain("Вписати вручну");
    expect(html).toContain("Днів із позначкою 3");
    expect(html.match(/<li>/g)).toHaveLength(3);
    expect(html).not.toContain("Повернути спільну дату");
  });

  it("blocks an overlapping range instead of previewing double credit", () => {
    for (const key of ["periods", "units"]) {
      const entries = [{ from: date(1), through: date(2) }, { from: date(2) }];
      const html = render(key === "units" ? { units: entries.map((entry) => ({ ...entry, unit })) } : { periods: entries });
      expect(html).toContain('role="alert"');
      expect(html).toContain("перетинаються");
      expect(html).toContain('type="submit" disabled=""');
      expect(html).not.toContain("Звірка періодів");
    }
  });
});
