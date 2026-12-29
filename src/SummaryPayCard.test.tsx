import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SummaryPayCard } from "./SummaryPayCard";
import type { PayReportPerson } from "./summaryPayPerson";
import type { PayCell, PayProfile, PayRow } from "./summaryPayTypes";

vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return { ...actual, useLayoutEffect: actual.useEffect };
});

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

function render(profile?: PayProfile, person = row, reportPerson?: PayReportPerson) {
  const onSave = vi.fn();
  const before = JSON.stringify({ profile, person, reportPerson });
  const html = renderToStaticMarkup(<SummaryPayCard
    row={person} profile={profile} reportPerson={reportPerson} units={[unit, "Група Б"]} defaultStart={date(1)}
    onSave={onSave} onClose={vi.fn()} />);
  expect(onSave).not.toHaveBeenCalled();
  expect(JSON.stringify({ profile, person, reportPerson })).toBe(before);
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

  it("previews restored dates using the same imported and manual choices as the grid", () => {
    const imported = { ...cells[0], active: false, imported: "ЛІК" as const };
    const person = { ...row, cells: [imported, { ...imported, date: date(2), manual: "БР" as const }] };
    expect(render({ periods: [{ from: date(3) }] }, person)).toContain("Днів із позначкою 0");
    const review = render({ periods: [{ from: date(1) }] }, person).split("<summary>")[1];
    expect(review).toContain("<strong>ЛІК</strong>");
    expect(review).toContain("<strong>100</strong>");
    expect(review).not.toContain("<strong>30</strong>");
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

describe("Summary report details", () => {
  const sanction = { order: "Догана № 001", unit: "Група Б" };
  const report = { taxId: "000123", sanctions: { "2026-12": sanction } };
  it("keeps the ID across months but never infers a sanction from BCS or a previous month", () => {
    const bcs = { fullName: row.fullName, rank: row.rank, position: "", unit, location: "СЗЧ" };
    const html = render(undefined, { ...row, cells: [{ ...cells[0], bcs }] },
      { taxId: report.taxId, sanctions: { "2026-11": sanction } });
    expect(html).toContain('type="text" aria-label="ІПН для рапорту"');
    expect(html).toContain('value="000123"');
    expect(html).toContain("Стягнення з ненарахуванням");
    expect(html).toContain("Підпорядкований командиру · розділ III");
    expect(html).toContain("в розділі III замість розділу I");
    expect(html).not.toContain("Наказ про стягнення");
    expect(html).not.toContain('type="submit" disabled=""');
  });

  it("accepts an active reporting unit even on a day with no rate and preserves the original review", () => {
    const profile = { units: [{ from: date(5), through: date(5), unit: sanction.unit }] };
    const html = render(profile, row, report);
    expect(html).toContain('value="Догана № 001"');
    expect(html).toContain("Підрозділ, який подає стягнення");
    expect(html).toContain("Денний облік збережеться");
    expect(html).toContain("Днів із позначкою 6");
    expect(html).toContain('value="2026-12-01"');
    expect(html).toContain('value="2026-12-31"');
    expect(html).not.toContain('type="submit" disabled=""');
  });

  it("requires a new choice if the reporting unit is no longer active after editing service periods", () => {
    const profile = { periods: [{ from: date(2) }], units: [{ from: date(1), through: date(1), unit: sanction.unit }] };
    const html = render(profile, row, report);
    expect(html).toContain("Виберіть підрозділ з актуальних періодів обліку.");
    expect(html).toContain('type="submit" disabled=""');
    const inactive = render({ periods: [{ from: date(9) }] }, row, report);
    expect(inactive).toContain("У цьому періоді немає днів у підрозділі.");
    expect(inactive).toContain('type="submit" disabled=""');
  });

  it("requires the reporting unit to be active within the sanction itself", () => {
    const profile = { units: [{ from: date(3), through: date(4), unit: sanction.unit }] };
    const period = (from: number, through: number) => ({ sanctions: {
      "2026-12": { ...sanction, from: date(from), through: date(through) },
    } });
    const html = render(profile, row, period(4, 7));
    expect(html).toContain('aria-label="Стягнення до включно" min="2026-12-04" max="2026-12-31" value="2026-12-07"');
    expect(html).not.toContain('type="submit" disabled=""');
    expect(render(profile, row, period(5, 7))).toContain('type="submit" disabled=""');
    expect(render(profile, row, period(4, 4))).not.toContain('type="submit" disabled=""');
  });

  it("selects section III only for the explicitly marked month", () => {
    const selected = render(undefined, row, { attachedMonths: ["2026-12"] });
    const other = render(undefined, row, { attachedMonths: ["2026-11"] });
    expect(selected).toMatch(/checked=""\/>Підпорядкований командиру/u);
    expect(other).not.toContain('checked=""');
  });
});
