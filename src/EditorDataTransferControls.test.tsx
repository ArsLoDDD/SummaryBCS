import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import EditorDataTransferControls from "./EditorDataTransferControls";

describe("explicit Data transfer controls", () => {
  it("shows only compact import/export actions, not a persistent explanatory banner", () => {
    const markup = renderToStaticMarkup(createElement(EditorDataTransferControls, { disabled: true, beforeTransfer: async () => undefined, afterTransfer: () => undefined }));
    expect(markup).toContain("Експортувати дані"); expect(markup).toContain("Імпортувати дані");
    expect(markup).not.toContain("Скинути дані");
    expect(markup.match(/disabled=""/gu)).toHaveLength(2);
    expect(markup).not.toContain("<p>"); expect(markup).not.toContain('role="alert"'); expect(markup).not.toContain('role="dialog"');
  });
  it("offers a separate reset action only in settings and starts with the dialog closed", () => {
    const markup = renderToStaticMarkup(createElement(EditorDataTransferControls, {
      showReset: true, beforeTransfer: async () => undefined, afterTransfer: () => undefined,
    }));
    expect(markup).toContain("Скинути дані");
    expect(markup).not.toContain("Скинути й почати");
    expect(markup).not.toContain('role="dialog"');
  });
});
