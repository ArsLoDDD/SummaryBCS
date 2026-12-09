// Vitest executes this regression check in Node; the browser app intentionally omits Node typings.
// @ts-expect-error Node's built-in module is available in the test runtime.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("./payments.css", import.meta.url), "utf8");

describe("payments sticky identity column", () => {
  it("keeps the person cell opaque when hovered over horizontally scrolled days", () => {
    expect(styles).toMatch(/\.payments-matrix tbody th\[scope="row"\]\s*\{[^}]*position:\s*sticky;[^}]*left:\s*0;[^}]*background:\s*#fff;/s);
    expect(styles).toMatch(/\.payments-matrix tbody tr:hover th\[scope="row"\],\s*\.payments-matrix tbody tr:hover td\s*\{\s*background-color:\s*#f6faff;\s*\}/s);
    expect(styles).not.toMatch(/tr:hover th\[scope="row"\][^{]*\{[^}]*background(?:-color)?:\s*(?:rgba\(|rgb\([^)]*\/|transparent)/s);
  });
});
