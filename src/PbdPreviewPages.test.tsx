import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createPbdWorkspace, pbdDocumentPages } from "./pbdModel";
import { newPbdSummary, summaryDocument } from "./pbdSummaryModel";
import { PbdTextPages } from "./PbdPreviewPages";
import { PbdSummaryPreview } from "./PbdSummaryPreview";

const start = "Надруковано один примірник.";
const date = "2026-12-26";
const pagesOf = (markup: string) => [...markup.matchAll(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gu)].map((match) => match[1]);

describe("ПБД · окремий аркуш вихідних даних", () => {
  it("завершує обидві форми тими самими шістьма рядками без додаткового тексту", () => {
    const day = createPbdWorkspace(date, "Тест").days[date];
    Object.assign(day.values, { signer_given_name: "Макет", signer_surname: "ТЕСТЕНКО-014" });
    const state = newPbdSummary();
    state.heldDate = date;
    state.header.author = "Макет ТЕСТЕНКО-014";
    const lines = summaryDocument(state).lines;
    expect(lines.at(-1)?.kind).toBe("imprint");
    const lastPages = [pbdDocumentPages(day)[1], lines.at(-1)!.text];
    for (const page of lastPages) {
      expect(page.split("\n").map((row) => row.trimEnd())).toEqual([
        start, "Прим. № _____ – до справи №________",
        "Пункт 1.1 Переліку відомостей ЗСУ, що становлять службову інформацію (ПСІ-2026)",
        "АРМ №____________________________", "Виконав і надрукував Макет ТЕСТЕНКО-014", "26.12.2026",
      ]);
    }
  });

  it("keeps the editor signature on the body page even if the report quotes the imprint", () => {
    const day = createPbdWorkspace(date, "Підрозділ А").days[date];
    Object.assign(day.values, { signer_position: "Посада підписанта", signer_given_name: "Макет", signer_surname: "Приклад",
      other_issues: start + "\nТекст питання.", arm_number: "009" });
    const html = renderToStaticMarkup(<PbdTextPages pages={pbdDocumentPages(day)} fontSize={16} />);
    const pages = pagesOf(html);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain(start + "\nТекст питання.");
    expect(pages[0]).toContain("Посада підписанта");
    expect(pages[1]).not.toContain("Посада підписанта");
    expect(pages[1].trim().split("\n").map((line) => line.trim())).toEqual([
      start, expect.stringContaining("до справи"), expect.stringContaining("ПСІ-2026"),
      expect.stringMatching(/АРМ №\s*009/u), expect.stringMatching(/Виконав і надрукував.*Макет ПРИКЛАД/u), "26.12.2026",
    ]);
  });

  it("uses the Summary imprint kind and preserves individual formatted rows for warning navigation", () => {
    const imprint = start + "\nПрим. № 1\nАРМ № 002\nВиконав і надрукував Макет\n26.12.2026";
    const html = renderToStaticMarkup(<PbdSummaryPreview native={false} report={{ lines: [
      { kind: "body", text: start, runs: [{ text: start, bold: true }] },
      { kind: "signature", text: "Тестовий підпис" }, { kind: "date", text: "26.12.2026" },
      { kind: "imprint", text: imprint },
    ] }} />);
    const pages = pagesOf(html);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain("font-weight:bold");
    expect(pages[0]).toContain("Тестовий підпис");
    expect(pages[0].match(/display:block/gu)).toHaveLength(3);
    expect(pages[1].replace(/<[^>]+>/gu, "")).toEqual(imprint);
  });

  it("does not append a blank page to a partial report", () => {
    const html = renderToStaticMarkup(<PbdSummaryPreview native={false} report={{ lines: [{ kind: "body", text: start }] }} />);
    expect(pagesOf(html)).toHaveLength(1);
  });
});
