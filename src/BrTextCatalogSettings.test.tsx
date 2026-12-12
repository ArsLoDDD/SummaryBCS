import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import BcsWorkspace from "./BcsWorkspace";
import { BrTextCatalogSettingsView, type BrTextCatalogSettingsState } from "./BrTextCatalogSettings";
import type { BrLocalCatalog } from "./brLocalCatalog";

type ControlProps = { children?: ReactNode; disabled?: boolean; onClick?: () => void };
function elements(node: ReactNode): ReactElement<ControlProps>[] {
  const result: ReactElement<ControlProps>[] = [];
  Children.forEach(node, (child) => {
    if (!isValidElement<ControlProps>(child)) return;
    result.push(child); result.push(...elements(child.props.children));
  });
  return result;
}
function button(tree: ReactNode, label: string) {
  return elements(tree).find((element) => element.type === "button" && renderToStaticMarkup(element).includes(label));
}
function catalog(): BrLocalCatalog {
  const fileName = "Умовний довідник.xlsx"; const sheet = "Приклади";
  return { version: 1, fileName, entries: [2, 3].map((row) => ({
    id: JSON.stringify([fileName, sheet, `A${row}`, `B${row}`]), fileName, sheet, row,
    label: `Ручний приклад ${row}`, text: `Власний текст ${row}`, labelAddress: `A${row}`, textAddress: `B${row}`,
  })) };
}
function state(patch: Partial<BrTextCatalogSettingsState> = {}): BrTextCatalogSettingsState {
  return { catalog: null, status: "missing", native: true, saving: false, load: vi.fn(), chooseFile: vi.fn(), ...patch };
}

describe("shared BR text catalogue settings", () => {
  it("counts only present references, with a re-import hint for older catalogs", () => {
    const saved = catalog();
    const value = state({ catalog: saved, status: "ready" });
    const render = () => renderToStaticMarkup(BrTextCatalogSettingsView({ state: value }));
    expect(render()).toContain("оберіть файл повторно");
    saved.entries[0].pbdText = "Зразок";
    saved.entries[0].jbdText = "Зразок";
    saved.entries[1].jbdText = "Інший запис";
    const markup = render();
    expect(markup).toContain("ПБД 1 · ЖБД 2 · Приміток 0");
    expect(markup).not.toContain("оберіть файл повторно");
    expect(markup).not.toContain("Зразок");
  });
  it("shows the saved file/count and replaces it only through the explicit settings action", () => {
    const value = state({ catalog: catalog(), status: "ready" }); const tree = BrTextCatalogSettingsView({ state: value });
    const markup = renderToStaticMarkup(tree);
    expect(markup).toContain("Умовний довідник.xlsx"); expect(markup).toContain("БР 2");
    expect(value.chooseFile).not.toHaveBeenCalled(); expect(value.load).not.toHaveBeenCalled();
    expect(markup).not.toMatch(/Замінити Excel|Замінити таблицю/u);
    button(tree, "Змінити джерело")?.props.onClick?.(); expect(value.chooseFile).toHaveBeenCalledOnce();
    expect(markup).not.toContain("Власний текст"); expect(markup).not.toContain("<input");
  });
  it("offers one file action when no saved catalogue exists without retrying missing data", () => {
    const value = state(); const tree = BrTextCatalogSettingsView({ state: value }); const markup = renderToStaticMarkup(tree);
    expect(markup).toContain("Довідник не підключено"); expect(markup).not.toContain("Повторити відкриття");
    expect(value.load).not.toHaveBeenCalled();
    button(tree, "Підключити таблицю")?.props.onClick?.(); expect(value.chooseFile).toHaveBeenCalledOnce();
  });
  it("keeps file actions disabled during loading or saving, including direct callback invocation", () => {
    for (const patch of [{ status: "loading" as const }, { saving: true, status: "error" as const }]) {
      const value = state(patch); const tree = BrTextCatalogSettingsView({ state: value }); const markup = renderToStaticMarkup(tree);
      const controls = elements(tree).filter((element) => element.type === "button");
      expect(controls.every((element) => element.props.disabled)).toBe(true);
      controls.forEach((element) => element.props.onClick?.());
      expect(value.chooseFile).not.toHaveBeenCalled(); expect(value.load).not.toHaveBeenCalled();
      expect(markup).toContain('aria-busy="true"'); expect(markup).toContain('role="status"');
    }
  });
  it("retains the previous saved catalogue on error and retries only by an explicit action", () => {
    const value = state({ catalog: catalog(), status: "error" }); const tree = BrTextCatalogSettingsView({ state: value }); const markup = renderToStaticMarkup(tree);
    expect(markup).toContain("Умовний довідник.xlsx"); expect(markup).toContain("Раніше збережені дані не змінено");
    expect(value.load).not.toHaveBeenCalled();
    button(tree, "Повторити відкриття")?.props.onClick?.(); expect(value.load).toHaveBeenCalledOnce();
    expect(value.chooseFile).not.toHaveBeenCalled();
  });
  it("is inert outside the native provider and treats file names as plain text", () => {
    const saved = { ...catalog(), fileName: "<img onerror=example>.xlsx" };
    const value = state({ native: false, status: "error", catalog: saved }); const tree = BrTextCatalogSettingsView({ state: value }); const markup = renderToStaticMarkup(tree);
    expect(markup).toContain("&lt;img onerror=example&gt;.xlsx"); expect(markup).not.toContain("<img");
    expect(markup).toContain("доступне в десктопній програмі");
    elements(tree).filter((element) => element.type === "button").forEach((element) => { expect(element.props.disabled).toBe(true); element.props.onClick?.(); });
    expect(value.chooseFile).not.toHaveBeenCalled(); expect(value.load).not.toHaveBeenCalled();
  });
  it("renders the requested Data settings subtab without replacing the BCS workspace", () => {
    const markup = renderToStaticMarkup(createElement(BcsWorkspace, { variant: "editor", view: "data", dataTab: "settings" }));
    expect(markup).toContain('aria-label="Довідник задач БР, ПБД і ЖБД"');
    expect(markup).toContain('aria-label="Спільні реквізити документів"');
    expect(markup).not.toContain("Додати людину"); expect(markup).not.toContain('class="bcs-main-fields"');
    const people = renderToStaticMarkup(createElement(BcsWorkspace, { variant: "editor", view: "data", dataTab: "people" }));
    expect(people).toContain("Додати людину"); expect(people).not.toContain('aria-label="Довідник задач БР, ПБД і ЖБД"');
  });
});
