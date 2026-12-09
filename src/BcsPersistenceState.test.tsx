import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BcsPersistenceState } from "./BcsWorkspace";

function render(blocked: boolean, warningCount = 0, busy = false) {
  return renderToStaticMarkup(createElement(BcsPersistenceState, { status: blocked ? "error" : "saved", blocked, warningCount, busy, onRetry: () => undefined, onWarnings: () => undefined }));
}

describe("compact BCS persistence state", () => {
  it("keeps a compact blocked state and recovery action without a persistent error banner", () => {
    const markup = render(true);
    expect(markup).toContain("Збереження зупинено");
    expect(markup).toContain("Повторити відкриття");
    expect(markup).not.toContain('role="alert"');
    expect(markup).not.toContain("bcs-storage-warning");
    expect(markup).not.toContain("Автозбереження зупинено, щоб зберегти початковий файл");
    expect(render(true, 0, true)).toContain('disabled=""');
  });
  it("retains import-warning details behind an explicit compact action", () => {
    const markup = render(false, 3);
    expect(markup).toContain("Зміни збережено");
    expect(markup).toContain("Зауваження імпорту: 3");
    expect(markup).not.toContain("Повторити відкриття");
    expect(markup).not.toContain("<details");
    expect(markup).not.toContain("<ul");
  });
});
