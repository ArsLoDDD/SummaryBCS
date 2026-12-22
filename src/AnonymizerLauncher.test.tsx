import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isAnonymizerWindow, launchAnonymizer } from "./AnonymizerLauncher";
import SummaryApp from "./SummaryApp";

afterEach(() => { vi.unstubAllGlobals(); });

describe("separate anonymizer window", () => {
  it("adds an independent action and leaves the active document tab unchanged", () => {
    const html = renderToStaticMarkup(<SummaryApp />);
    expect(html).toContain('role="tab" aria-selected="true">БЧС</button>');
    expect(html).toContain('</nav><button class="summary-anonymizer-open"');
    expect(html).toContain("Знеособлення документів");
  });

  it("opens a local native tool without sending the current document or a URL", async () => {
    const invoke = vi.fn(async () => undefined);
    const currentWindow = { label: "main" };
    vi.stubGlobal("window", {
      __TAURI_INTERNALS__: { metadata: { currentWindow }, invoke },
      location: { hash: "#anonymizer" },
    });
    expect(isAnonymizerWindow()).toBe(false);
    await launchAnonymizer();
    expect(invoke).toHaveBeenCalledOnce();
    expect(invoke.mock.calls[0]).toMatchObject({ 0: "open_anonymizer", 1: {} });
    currentWindow.label = "anonymizer";
    expect(isAnonymizerWindow()).toBe(true);
  });

  it("opens the browser preview on the original origin without forwarding query or opener state", async () => {
    const open = vi.fn();
    const location = new URL("http://localhost:1421/index.html?file=test#original");
    vi.stubGlobal("window", { location, open });
    expect(isAnonymizerWindow()).toBe(false);
    await launchAnonymizer();
    expect(open).toHaveBeenCalledExactlyOnceWith("http://localhost:1421/index.html#anonymizer", "_blank", "noopener,noreferrer");
    expect(location.hash).toBe("#original");
    location.hash = "#anonymizer";
    expect(isAnonymizerWindow()).toBe(true);
  });
});
