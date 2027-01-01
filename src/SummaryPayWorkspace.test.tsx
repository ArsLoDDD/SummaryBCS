import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PayBatchDialog } from "./SummaryPayFiles";
import { PayCellDialog, SummaryPayGrid } from "./SummaryPayGrid";
import { SummaryPayTableDialog } from "./SummaryPayTableDialog";
import { preparePayTable } from "./summaryPayTable";
import SummaryPayWorkspace from "./SummaryPayWorkspace";
import { changePayDays, indexPaySources, newSummaryPay, payMonthRows, setPayProfile } from "./summaryPayModel";
import { payPersonId, paySourceKey } from "./summaryPayStorage";
import type { PayBcsFile, PayFile } from "./summaryPayTypes";

vi.mock("./EditorDialog", () => ({
  EditorDialog: ({ children, showSubmit, submitLabel }: { children: ReactNode; showSubmit?: boolean; submitLabel: string }) =>
    <form>{children}{showSubmit !== false && <button type="submit">{submitLabel}</button>}</form>,
}));

const month = "2026-11";
const name = "ОСОБА Тестова";
const bcs = (day: string, unit: string, location: string): PayBcsFile => ({
  kind: "bcs", fileName: day + ".xlsx", date: month + "-" + day, warnings: [],
  people: [{ fullName: name, rank: "солдат", position: "Посада", unit, location }],
});
const files: PayFile[] = [
  bcs("10", "Перша", "ВІДП"), bcs("11", "Друга", "ШТАБ"),
  { kind: "pbd", date: month + "-11", fileName: "11.docx", warnings: [],
    facts: [{ fullName: name, date: month + "-11", reason: "Підтверджений запис ПБД", status: "БР" }] },
];
const state = setPayProfile({ ...newSummaryPay(), month, files }, payPersonId(name), {
  periods: [{ from: month + "-10", through: month + "-12" }],
});
const index = indexPaySources(files);
const rows = payMonthRows(state, index, month + "-30");

function grid(unit: string, data = rows) {
  return renderToStaticMarkup(<SummaryPayGrid month={month} rows={data} units={index.units} unit={unit}
    setUnit={vi.fn()} sources={new Set(files.map(paySourceKey))} onCell={vi.fn()} onPerson={vi.fn()} />);
}

describe("Виплати у Summary", () => {
  it("starts without a demo roster and accepts both document types", () => {
    const html = renderToStaticMarkup(<SummaryPayWorkspace active />);
    expect(html).toContain("Облік виплат за місяць");
    expect(html).toContain("БЧС у XLSX та ПБД у DOCX");
    expect(html).toContain("Імпорт виплат");
    expect(html).toContain("Експорт таблиці");
    expect(html).toContain("Перетягніть сюди таблиці виплат");
    expect(html).not.toContain("sp-grid");
  });

  it("previews the selected table month, skipped people and opt-in replacements", () => {
    const person = { id: "a", fullName: name, rank: "", position: "", unitName: "", category: "regular" as const,
      includedInReport: true, discipline: "" as const, days: { [month + "-11"]: "30" as const } };
    const plan = preparePayTable({ ...state, month: "2026-12" }, { month, unitName: "Друга", people: [
      person, { ...person, id: "b", fullName: "ДРУГА Особа", discipline: "АЛКО" },
    ] }, month + "-30");
    const html = renderToStaticMarkup(<SummaryPayTableDialog fileName="Виплати.xlsx" plan={plan} onClose={vi.fn()} onApply={vi.fn()} />);
    expect(html).toContain("Виплати.xlsx");
    expect(html).toContain("Після підтвердження відкриється");
    expect(html).toContain("ДРУГА Особа");
    expect(html).toContain("100 → 30");
    expect(html).not.toContain('checked=""');
  });

  it("shows one row per active unit but counts each person and date only once", () => {
    const html = grid("");
    expect(html).not.toContain("sp-section-toggle");
    expect(html.match(/aria-label="Картка /gu)).toHaveLength(2);
    expect(html).toContain("Усі <b>1</b>");
    expect(html.match(/class="sp-headcount">1</gu)).toHaveLength(2);
    expect(html.match(/<td [^>]*sp-locked/gu)).toHaveLength(57);
    expect(html).toContain("Зміна підрозділу");
    expect(html).toContain("з 11.11.2026 до 12.11.2026");
    expect(html).toContain("Зміни складу <b>1</b>");
    expect(html.match(/>ВІДП<\/button>/gu)).toHaveLength(1);
    expect(html.match(/class="sp-total sp-high">1<\/td>/gu)).toHaveLength(1);
    const first = grid("Перша");
    expect(first.match(/<td [^>]*sp-locked/gu)).toHaveLength(29);
    expect(first).toContain('class="sp-headcount">0</small>');
    expect(first).toContain('class="sp-total sp-high">0</td>');
    expect(grid("Друга")).not.toContain(">ВІДП</button>");
  });

  it("shows an unresolved day once without assigning it to either neighbouring unit", () => {
    const missing = [{ ...rows[0], cells: rows[0].cells.map((cell) => cell.date === month + "-11"
      ? { ...cell, unit: "", bcs: undefined, issue: "Уточніть підрозділ" } : cell) }];
    const html = grid("", missing);
    expect(html.match(/aria-label="Картка /gu)).toHaveLength(3);
    expect(html).toContain("Підрозділ не вказано · 1");
    expect(html.match(/>100<\/button>/gu)).toHaveLength(1);
    expect(html.match(/<td [^>]*sp-locked/gu)).toHaveLength(87);
    for (const company of ["Перша", "Друга"]) {
      expect(grid(company, missing)).not.toMatch(/Підрозділ не вказано|>100<\/button>|Уточніть підрозділ/u);
    }
  });

  it("separates two people's imported periods by company even when one returns to the first company", () => {
    const imported = [name, "ЗРАЗОК Тест"].map((fullName, i) => ({
      id: payPersonId(fullName), fullName, rank: "", position: "", unit: "Перша",
      calendar: ["Перша", "Друга", i ? "Друга" : "Перша", ...Array(27).fill(null)],
      days: { [month + "-01"]: "БР" as const, [month + "-02"]: "30" as const, [month + "-03"]: "30Б" as const },
    }));
    const table = payMonthRows({ ...newSummaryPay(), month, editorTables: { [month]: imported } });
    expect(table).toHaveLength(2);
    const html = grid("", table);
    expect(html).toContain("Усі <b>2</b>");
    expect(html).toContain("Зміни складу <b>2</b>");
    expect(html.match(/aria-label="Картка /gu)).toHaveLength(4);
    const groups = html.split('class="sp-group"').slice(1);
    const first = groups.find((part) => part.includes("Перша · 2"))!;
    const second = groups.find((part) => part.includes("Друга · 2"))!;
    expect(first).toContain("Періодів у підрозділі · 2");
    expect(first.match(/>100<\/button>/gu)).toHaveLength(2);
    expect(first).not.toContain(">30</button>");
    expect(second.match(/>30<\/button>/gu)).toHaveLength(2);
    expect(second).not.toContain(">100</button>");
    for (const part of [first, second]) expect(part.match(/>10<\/button>/gu)).toHaveLength(1);
  });

  it("keeps one inactive card when the person is outside service for the whole month", () => {
    const inactive = setPayProfile(state, payPersonId(name), { periods: [{ from: "2026-12-01" }] });
    const table = payMonthRows(inactive, index, month + "-30");
    const html = grid("", table);
    expect(html.match(/aria-label="Картка /gu)).toHaveLength(1);
    expect(html.match(/<td [^>]*sp-locked/gu)).toHaveLength(30);
    expect(html.match(/class="sp-headcount">1</gu)).toHaveLength(2);
    expect(html).not.toContain("Підрозділ не вказано");
    expect(grid("Друга", table)).not.toContain("Картка " + name);
  });

  it("clears the cell and review flags when a saved day falls outside service, then restores the edit", () => {
    const id = payPersonId(name);
    const date = month + "-10";
    const edited = changePayDays(state, id, date, date, "30Б");
    const moved = setPayProfile(edited, id, { periods: [{ from: month + "-11", through: month + "-12" }] });
    const changed = payMonthRows(moved, index, month + "-30");
    const html = grid("", changed);
    const day = html.match(/<td title="10\.11\.2026[^>]*>.*?<\/td>/u)?.[0];
    expect(day).toContain("Поза штатом");
    expect(day).toContain('disabled=""></button>');
    expect(day).not.toMatch(/sp-issue|sp-manual|sp-tone|sp-switched|sp-sanction-day|Перевірте|ВІДП/u);
    expect(html).toContain("Перевірити <b>0</b>");
    expect(html).toContain("Ручні зміни <b>0</b>");
    expect(html).toContain("Зміни складу <b>0</b>");
    expect(html).toContain('class="sp-total">0</td>');
    expect(grid("Перша", changed)).not.toContain("Картка " + name);
    const back = setPayProfile(moved, id, state.profiles[id]);
    const restored = grid("", payMonthRows(back, index, month + "-30"));
    expect(restored).toContain("sp-manual");
    expect(restored).toContain(">10</button>");
    expect(restored).toContain('class="sp-total">1</td>');
  });

  it("marks just the covered active cells, including blank days, and preserves the original choices", () => {
    const sanction = { from: month + "-11", through: month + "-12", unit: "Друга", order: "Наказ № 7" };
    const table = payMonthRows({ ...state, reportPeople: { [payPersonId(name)]: { sanctions: { [month]: sanction } } } },
      index, month + "-30");
    const html = grid("", table);
    expect(html.match(/>СТ<\/button>/gu)).toHaveLength(2);
    expect(html).toContain(">ВІДП</button>");
    expect(html).not.toContain(">100</button>");
    expect(html).toContain("Стягнення · без нарахування · Друга · збережена позначка · 100");
    expect(html).toContain("З пропусками <b>0</b>");
    expect(html.match(/class="sp-total sp-high">0<\/td>/gu)).toHaveLength(2);
    expect(grid("Перша", table)).not.toContain("sp-sanction-day");
    expect(table[0].cells[10].choice).toBe("БР");
    const dialog = renderToStaticMarkup(<PayCellDialog row={table[0]} cell={table[0].cells[10]}
      onClose={vi.fn()} onSave={vi.fn()} onPerson={vi.fn()} />);
    expect(dialog).toContain("Стягнення · 11.11.2026 – 12.11.2026");
    expect(dialog).toContain("Наказ № 7");
    expect(dialog).toContain("Днів без нарахування у вибраному періоді · 1");
    expect(grid("", [{ ...table[0], sanction: undefined }])).toContain(">100</button>");
  });

  it("shows a full-month sanction once per active day across transfers without touching inactive dates", () => {
    const table = [{ ...rows[0], sanction: { unit: "Перша", order: "Наказ № 8" } }];
    expect(grid("", table).match(/>СТ<\/button>/gu)).toHaveLength(3);
    expect(grid("Перша", table).match(/>СТ<\/button>/gu)).toHaveLength(1);
    expect(grid("Друга", table).match(/>СТ<\/button>/gu)).toHaveLength(2);
    expect(grid("", table).match(/<td [^>]*sp-locked/gu)).toHaveLength(57);
  });

  it("shows a review dot only for an active day in the visible unit", () => {
    const flagged = [{ ...rows[0], cells: rows[0].cells.map((cell) => cell.date === month + "-11"
      ? { ...cell, issue: "Звірити джерела" } : cell) }];
    expect(grid("", flagged)).toContain("sp-issue");
    expect(grid("Друга", flagged)).toContain("Перевірити <b>1</b>");
    expect(grid("Перша", flagged)).not.toMatch(/sp-issue|Звірити джерела/u);
  });

  it("exposes the evidence for an automatic entry and a way to undo an override", () => {
    const html = renderToStaticMarkup(<PayCellDialog row={rows[0]} cell={rows[0].cells[10]}
      onClose={vi.fn()} onSave={vi.fn()} onPerson={vi.fn()} />);
    expect(html).toContain("Друга · ШТАБ · Посада");
    expect(html).toContain("Підтверджений запис ПБД");
    expect(html).toContain("За джерелами · <b>100</b>");
    expect(html).toContain("Скинути ручні правки");
  });

  it("requires opting in to replace the saved file and offers no import of an exact duplicate", () => {
    const html = renderToStaticMarkup(<PayBatchDialog items={[
      { file: files[0], fileName: files[0].fileName, replaces: "попередній.xlsx" },
      { file: files[2], fileName: files[2].fileName, duplicate: true },
    ]} onClose={vi.fn()} onApply={vi.fn()} />);
    expect(html).toContain("Замінити попередній.xlsx");
    expect(html).toContain("Вже є");
    expect(html.match(/type="checkbox"/gu)).toHaveLength(1);
    expect(html).not.toContain('checked=""');
    expect(html).not.toContain('type="submit"');
  });
});

describe("Черговість у таблиці виплат", () => {
  const entry = (fullName: string, unit: string, section: string) => ({
    fullName, unit, section, rank: "солдат", position: "Посада", location: "ШТАБ",
  });
  const a = entry("ЯВІР Тест", "Штаб", "Ядро");
  const b = entry("ОСОБА Тест", "Штаб", "Ядро");
  const c = entry("АБЕТКА Тест", "Штаб", "Група А");
  const d = entry("МАКЕТ Тест", "Перша", "Управління");
  const records: PayBcsFile[] = [
    { ...bcs("11", "", ""), people: [a, c, d, { ...b, unit: "Перша", section: "Екіпаж" }] },
    { ...bcs("10", "", ""), people: [a, b, c, d] },
  ];
  const source = indexPaySources(records, month);
  const monthly = payMonthRows({ ...newSummaryPay(), month, files: records }, source, month + "-30");
  function renderGrid(unit: string) {
    return renderToStaticMarkup(<SummaryPayGrid month={month} rows={monthly} units={source.units} unit={unit}
      setUnit={vi.fn()} sources={new Set(records.map(paySourceKey))} onCell={vi.fn()} onPerson={vi.fn()} />);
  }
  function view(unit: string) {
    return renderGrid(unit).split("<tbody>")[1].split("</tbody>")[0].split("<tr").slice(1).map((row) =>
      row.includes('scope="rowgroup"') ? row.split("<span>")[1].split("</span>")[0].replace(/<[^>]+>/gu, "")
        : row.split("<strong>")[1].split("</strong>")[0]);
  }

  it("shows main headings, child headings and the right staff order for each company after a transfer", () => {
    expect(renderGrid("")).toContain('role="switch" aria-checked="true"');
    expect(view("")).toEqual(["Штаб · 3", "Ядро · 2", a.fullName, b.fullName, "Група А · 1", c.fullName,
      "Перша · 2", "Управління · 1", d.fullName, "Екіпаж · 1", b.fullName]);
    expect(view("Штаб")).toEqual(["Штаб · 3", "Ядро · 2", a.fullName, b.fullName, "Група А · 1", c.fullName]);
  });

  it("keeps people in order with their main unit and counts when child headings are hidden", () => {
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => key === "summary.payments.showSections" ? "false" : null } });
    try {
      const html = renderGrid("");
      expect(html).toContain('role="switch" aria-checked="false"');
      expect(html).not.toContain('class="sp-section"');
      expect(html).not.toContain("Ядро");
      expect(view("")).toEqual(["Штаб · 3", a.fullName, b.fullName, c.fullName, "Перша · 2", d.fullName, b.fullName]);
      expect(view("Штаб")).toEqual(["Штаб · 3", a.fullName, b.fullName, c.fullName]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
