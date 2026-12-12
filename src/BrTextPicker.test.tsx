import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BrTextCatalogBrowser, filterBrTextOptions, BrReferenceText, type BrTextCatalogProps } from "./BrTextPicker";
import { catalogFromWorkbook } from "./brLocalCatalog";

const source = catalogFromWorkbook({ fileName: "Довідник.xlsx", cells: [
  { sheet: "Аркуш", address: "A1", text: "Коротка назва" },
  { sheet: "Аркуш", address: "B1", text: "Текст" },
  { sheet: "Аркуш", address: "A2", text: "звичайний запис" },
  { sheet: "Аркуш", address: "B2", text: "Дослівний текст {{Поле}}" },
  { sheet: "Аркуш", address: "A3", text: "<b>Текстовий запис</b>" },
  { sheet: "Аркуш", address: "B3", text: "Ще один запис" },
] });

function render(overrides: Partial<BrTextCatalogProps> = {}) {
  const onOpenSettings = vi.fn(); const onInsertText = vi.fn();
  const html = renderToStaticMarkup(<BrTextCatalogBrowser inline catalog={source} disabled={false} loading={false}
    loadFailed={false} onOpenSettings={onOpenSettings} onInsertText={onInsertText}
    {...overrides} render={(fields) => fields} />);
  expect(onOpenSettings).not.toHaveBeenCalled(); expect(onInsertText).not.toHaveBeenCalled();
  return html;
}

describe("visible BR text catalog", () => {
  it("shows saved entries directly without opening an Excel chooser or a dropdown", () => {
    const html = render();
    expect(html).toContain("Звичайний запис");
    expect(html).toContain("&lt;B&gt;Текстовий запис&lt;/b&gt;");
    expect(html).toContain('<span class="br-catalog-row-number">1.</span>');
    expect(html).toContain('<span class="br-catalog-row-number">2.</span>');
    expect(html).toContain('aria-label="Знайти задачу"');
    expect(html).not.toMatch(/Замінити Excel|Підключити Excel|Відкрити параметри/u);
    expect(html).not.toContain('aria-haspopup="listbox"');
    expect(html).toContain("Дослівний текст");
  });
  it("distinguishes first connection, in-progress load and read failure", () => {
    const missing = render({ catalog: null });
    expect(missing).toContain("Відкрити параметри");
    expect(missing).toContain("Дані → Параметри");
    expect(missing).not.toMatch(/Замінити Excel|Підключити Excel/u);
    const loading = render({ catalog: null, loading: true });
    expect(loading).toContain("Завантажуємо готові тексти");
    expect(loading).not.toContain("Відкрити параметри");
    const failure = render({ catalog: null, loadFailed: true });
    expect(failure).toContain("Не вдалося відкрити список");
    expect(failure).toContain("Відкрити параметри");
  });
});

it("filters the whole catalog by words across title and text, and escapes reference columns", () => {
  const row = { ...source.entries[0], pbdText: "<em>Приклад</em>", jbdText: "Цитата {{Маркер}}", note: "Нотатка" };
  expect(filterBrTextOptions([row, ...source.entries.slice(1)], "  запис  ДОСЛІВНИЙ ")).toEqual([row]);
  expect(filterBrTextOptions([row], "Нотатка")).toEqual([]);
  const markup = renderToStaticMarkup(<BrReferenceText entry={row} />);
  expect(markup).toContain("&lt;em&gt;Приклад&lt;/em&gt;");
  expect(markup).toContain("Цитата {{Маркер}}");
  expect(markup).toContain("Нотатка");
});
