import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PbdCrewOverviewDialog } from "./PbdCrewOverviewDialog";
import type { PersonnelRow } from "./pbdPersonnelOverview";

// Keep the local filters across server renders, replacing only the DOM controls.
const hooks = vi.hoisted(() => ({ state: [] as string[], index: 0 }));
const selects = new Map<string, (value: string) => void>();
vi.mock("react", async (actual) => ({
  ...await actual<typeof import("react")>(),
  useState(initial: string) {
    const i = hooks.index++;
    return [hooks.state[i] ?? initial, (next: string) => { hooks.state[i] = next; }];
  },
}));
function captureSearch(node: ReactNode): void {
  if (Array.isArray(node)) return node.forEach(captureSearch);
  if (!isValidElement<{ children?: ReactNode; onChange: (event: { target: { value: string } }) => void }>(node)) return;
  if (node.type === "input") selects.set("Пошук", (value) => node.props.onChange({ target: { value } }));
  else captureSearch(node.props.children);
}
vi.mock("./EditorDialog", () => ({
  EditorDialog: ({ title, children }: { title: string; children: ReactNode }) => {
    captureSearch(children);
    return <div>{title}{children}</div>;
  },
}));
vi.mock("./CustomSelect", () => ({
  default: ({ ariaLabel, onChange }: { ariaLabel: string; onChange: (id: string) => void }) => {
    selects.set(ariaLabel, onChange);
    return null;
  },
}));

const date = "2026-12-11";
const source = {
  date, fingerprint: "original", fileName: "file.docx", unit: "Підрозділ А", warnings: [],
  sections: { "3.3": [
    "На КСП «Джерело» залучені:",
    "Позмінне управління боєм здійснюють:",
    "-сержант ТЕСТЕНКО Макет Прикладович в період з 08:00 год 11.12.2026 по 11:00 год 11.12.2026;",
  ].join("\n") },
};
const person: PersonnelRow = {
  fullName: "ПРИКЛАД Мар’яна Іванівна", rank: "сержант", section: "3.3", category: "Охорона КСП",
  position: "Зразок", unit: source.unit, crew: "", periods: ["08:00 – 11:00"],
  basis: [{ date, status: "БР30", reason: "Перше пояснення" }],
};
const rows: PersonnelRow[] = [
  person,
  { ...person, category: "Екіпажі", crew: "Тест", fullName: "Приклад Мар'яна Іванівна", basis: [
    { date: "2026-12-10", status: "БР", reason: "Інше пояснення" },
    { date, status: null, reason: "Перевірте період" },
  ] },
  { ...person, category: "Підписанти", section: "Підпис", position: "", periods: [], basis: [] },
  { ...person, category: "Екіпажі", crew: "Інший", fullName: "", rank: "", periods: [], basis: [] },
];
function render(records = rows) {
  hooks.index = 0;
  return renderToStaticMarkup(<PbdCrewOverviewDialog rows={records} date={date} sources={[source]} onClose={() => {}} />);
}
beforeEach(() => { hooks.state = []; selects.clear(); });

describe("PBD personnel overview", () => {
  it("groups tasks, counts a repeated name once and associates each basis with its own date and reason", () => {
    const html = render();
    expect(html).toContain("ПІБ без повторів · 1");
    expect(html).toContain("Записів · 4 з 4");
    expect(html.match(/scope="rowgroup"/gu)).toHaveLength(3);
    expect(html).toMatch(/Охорона КСП.*КСП «Зразок».*08:00 – 11:00.*30 000 грн.*11.12.2026.*Перше пояснення/u);
    expect(html).toMatch(/Екіпаж «Тест».*Позиція «Зразок».*100 000 грн.*10.12.2026.*Інше пояснення.*Уточнити.*11.12.2026.*Перевірте період/u);
    expect(html).toContain("ПІБ не розпізнано");
  });

  it("matches multiple terms across a name, a long role and the location in the same record", () => {
    const records = [...rows, { ...person, category: "Охорона під час виконання завдання" }];
    render(records);
    selects.get("Пошук")!("мАР'Яна завдання ЗРАЗОК");
    const html = render(records);
    expect(html).toContain("Записів · 1 з 5");
    expect(html).toContain("Охорона під час виконання завдання");
    expect(html).not.toContain("Охорона КСП");
  });

  it("shows one reason for both calendar dates when a shift crosses midnight", () => {
    const fact = person.basis[0];
    const html = render([{ ...person, basis: [{ ...fact, date: "2026-12-10" }, fact, fact] }]);
    expect(html.match(/30 000 грн/gu)).toHaveLength(1);
    expect(html.match(/<time /gu)).toHaveLength(2);
    expect(html).toMatch(/10.12.2026.*11.12.2026.*Перше пояснення/u);
  });

  it("combines filters without inferring entitlement for a mere mention or an unknown crew member", () => {
    render();
    selects.get("Попередня підстава")!("review");
    expect(render()).toContain("Записів · 2 з 4");
    selects.get("Категорія")!("Підписанти");
    expect(render()).toContain("За вибраними умовами записів не знайдено");
    selects.get("Попередня підстава")!("mention");
    const html = render();
    expect(html).toContain("Лише згадка");
    expect(html).not.toContain("грн");
    expect(html).toContain("Записів · 1 з 4");
  });

  it.each(["Виконавці документа", "Інші згадки", "Плани на наступну добу"])("labels %s as mentions when there is no evidence", (category) => {
    const html = render([{ ...person, category, basis: [] }]);
    expect(html).toContain("Лише згадка");
    expect(html).not.toContain("грн");
  });

  it("switches between the edited summary and an original without mixing their rows", () => {
    render();
    selects.get("Категорія")!("Підписанти");
    selects.get("Джерело даних про особовий склад")!("original");
    const original = render();
    expect(original).toContain("Управління боєм КСП");
    expect(original).toContain("ТЕСТЕНКО Макет Прикладович");
    expect(original).toContain("КСП «Джерело»");
    expect(original).not.toContain("Зразок");
    selects.get("Джерело даних про особовий склад")!("");
    expect(render()).toContain("КСП «Зразок»");
  });
});
