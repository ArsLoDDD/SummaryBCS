import type { Options } from "docx-preview";
import type { ReactNode } from "react";
import "./pbdPreviewPages.css";

// Respect the document's own style/section breaks. Last-rendered hints
// belong to a previous layout and can insert a blank sheet before the imprint.
export const pbdPreviewOptions = {
  inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true,
  renderHeaders: true, renderFooters: true, renderAltChunks: false, useBase64URL: true,
} satisfies Partial<Options>;

// docx-preview ignores Word's bottom alignment and injects margin-bottom:auto
// after the app CSS. Position only the dedicated final sheet, even in WebViews
// without :has(), leaving its original page height and print margins intact.
export function alignPbdImprint(staging: HTMLElement) {
  const page = staging.querySelector<HTMLElement>(".docx-wrapper > section.docx:last-of-type");
  const article = page?.querySelector<HTMLElement>(":scope > article:only-child");
  if (!page || !article?.querySelector(".docx_pbdimprint, .docx_imprint")) return;
  article.style.marginBottom = "0";
  page.style.justifyContent = "flex-end";
}

export function PbdTextPages({ pages: [body, imprint], fontSize }: {
  pages: [ReactNode, ReactNode]; fontSize: number;
}) {
  return <>
    <pre className="pbd-text-page" style={{ fontSize }}>{body}</pre>
    {imprint && <pre className="pbd-text-page pbd-text-imprint" aria-label="Остання сторінка · Вихідні дані"
      style={{ fontSize: fontSize * 0.8 }}>{imprint}</pre>}
  </>;
}

// Each preview owns one active request. React calls the returned cleanup on
// another click (even on the same issue), a document change, or unmount.
export function highlightPbdRow(row: HTMLElement) {
  row.classList.add("ps-highlight");
  row.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  const clear = () => row.classList.remove("ps-highlight");
  const timer = window.setTimeout(clear, 2500);
  return () => { window.clearTimeout(timer); clear(); };
}

export function previewRows(area: HTMLElement, word: boolean) {
  const elements = Array.from(area.querySelectorAll<HTMLElement>(word ? "article p, article tr" : "pre > span"));
  const rows = elements.map((el) => el.tagName === "TR"
    ? Array.from(el.children, (cell) => cell.textContent).join("\t") : el.textContent ?? "");
  return { elements, rows };
}

export function PbdEditorTextPages({ pages, fontSize }: { pages: [string, string]; fontSize: number }) {
  const spans = (page: string) => page.split("\n").map((line, i) =>
    <span key={i} style={{ display: "block" }}>{line || "\u00a0"}</span>);
  return <PbdTextPages pages={[spans(pages[0]), spans(pages[1])]} fontSize={fontSize} />;
}
