import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PersonServiceFields } from "./PersonServiceFields";
import { emptyPerson, type PersonInput } from "./structure";
import type { ServiceEvent } from "./serviceHistory";

function render(fields: Partial<PersonInput>) {
  const onChange = vi.fn();
  const markup = renderToStaticMarkup(<PersonServiceFields
    person={{ ...emptyPerson("unit"), ...fields }} reportDate="2026-11-20" onChange={onChange} />);
  expect(onChange).not.toHaveBeenCalled();
  expect(markup).not.toContain("<form");
  return markup;
}

it("does not invent a start date, a location or prior events for an existing card", () => {
  const html = render({});
  expect(html).toContain("У штаті з");
  expect(html).toContain("Територіальне місце перебування");
  expect(html).toContain("Записів ще немає");
  expect(html).toContain("Додати подію");
  expect(html).not.toContain("Зараховано до штату");
  expect(html).not.toContain('value="2026-11-20"');
});

it("orders service records and the admission by date and time without changing the draft", () => {
  const serviceHistory: ServiceEvent[] = [
    { id: "one", source: "import", date: "2026-11-05", through: "2026-11-08", location: "ВІДП" },
    { id: "two", source: "bcs", date: "2026-11-12", time: "08:05", location: "НАВЧ", territory: "Місто А" },
    { id: "three", source: "manual", date: "2026-11-12", time: "13:30", note: "Прибув за місцем навчання" },
  ];
  const html = render({ serviceHistory, staffSince: "2026-11-02", territory: "Місто Б" });
  expect(html).not.toContain('role="alert"');
  expect(html).toContain('value="Місто Б"');
  const ordered = ["12.11.2026 13:30", "Вручну", "Прибув за місцем навчання", "12.11.2026 08:05",
    "НАВЧ", "Місто А", "05.11.2026 – 08.11.2026", "Імпорт", "ВІДП", "02.11.2026", "Зараховано до штату"];
  let cursor = 0;
  for (const item of ordered) {
    const index = html.indexOf(item, cursor);
    expect(index, item).toBeGreaterThan(cursor);
    cursor = index + item.length;
  }
  expect(serviceHistory.map(({ id }) => id)).toEqual(["one", "two", "three"]);
});

it("keeps long histories compact and shows the newest entries first", () => {
  const serviceHistory: ServiceEvent[] = Array.from({ length: 18 }, (_, i) => ({
    id: String(i), date: "2026-11-" + String(i + 1).padStart(2, "0"), note: "Прибуття", source: "manual",
  }));
  const html = render({ serviceHistory });
  expect(html).toContain("18.11.2026");
  expect(html).not.toContain("01.11.2026");
  expect(html).toContain("За день");
  expect(html).toContain("Показати ще");
  expect(html.match(/Редагувати подію за/g)).toHaveLength(6);
});

it("shows a validation error if two statuses cover one day", () => {
  const html = render({ serviceHistory: [
    { id: "a", source: "import", date: "2026-11-02", through: "2026-11-06", location: "НАВЧ" },
    { id: "b", source: "manual", date: "2026-11-06", location: "ВІДП" },
  ] });
  expect(html).toContain('role="alert"');
});
