import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import EditorApp from "./EditorApp";

describe("editor document navigation", () => {
  it("keeps the existing workspaces and adds separate manual BR and JBD tabs", () => {
    const markup = renderToStaticMarkup(createElement(EditorApp));
    const labels = [...markup.matchAll(/<button role="tab"[^>]*>([^<]+)<\/button>/gu)].map((match) => match[1]);
    expect(labels).toEqual(["БЧС", "План польотів", "БР", "ПБД", "ЖБД", "Виплати", "Дані"]);
    expect(markup).toContain('aria-label="Розділи редактора"');
  });

  it("mounts the journal on demand instead of rendering a second placeholder", () => {
    const markup = renderToStaticMarkup(createElement(EditorApp));
    expect(markup).not.toContain("Шаблон ЖБД ще не додано.");
    expect(markup).toContain("Запис у ЖБД");
    expect(markup).not.toContain("Новий запис ЖБД");
  });
});
