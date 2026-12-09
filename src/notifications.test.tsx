import appSource from "./App.tsx?raw";
import editorSource from "./EditorApp.tsx?raw";
// Vitest intentionally stubs CSS imports, including ?raw; inspect the real stylesheet.
// @ts-expect-error Node is available in Vitest, not the browser application.
import { readFileSync } from "node:fs";
import { Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNotificationStore, notificationText, ToastMessage, ToastViewport, TransientNotification, type NotificationKind } from "./notifications";

let stores: ReturnType<typeof createNotificationStore>[];
const store = () => { const value = createNotificationStore(); stores.push(value); return value; };
beforeEach(() => { vi.useFakeTimers(); stores = []; });
afterEach(() => { stores.forEach((value) => value.dispose()); vi.useRealTimers(); });

describe("one transient notification queue", () => {
  it.each([["success", 5000], ["info", 5000], ["warning", 7000], ["error", 8000]] as const)("expires %s automatically after its own duration without manual dismissal", (kind, duration) => {
    const queue = store(); queue.publish(kind, "Результат операції");
    vi.advanceTimersByTime(duration - 1); expect(queue.getSnapshot()).toHaveLength(1);
    vi.advanceTimersByTime(1); expect(queue.getSnapshot()).toEqual([]);
  });
  it("deduplicates only active/queued messages and does not reset the current timeout on rerenders", () => {
    const queue = store(); const listener = vi.fn(); queue.subscribe(listener);
    expect(queue.publish("error", "  Помилка збереження  ")).toBe(true);
    const first = queue.getSnapshot();
    vi.advanceTimersByTime(7000);
    expect(queue.publish("error", "Помилка збереження")).toBe(false);
    expect(queue.getSnapshot()).toBe(first); expect(listener).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000); expect(queue.getSnapshot()).toEqual([]);
    expect(queue.publish("error", "Помилка збереження")).toBe(true);
    expect(queue.getSnapshot()).toHaveLength(1);
  });
  it("shows one message at a time and starts queued timers only when each becomes visible", () => {
    const queue = store(); queue.publish("success", "Збережено"); queue.publish("info", "Інформація"); queue.publish("error", "Помилка");
    expect(queue.getSnapshot().map((item) => item.message)).toEqual(["Збережено", "Помилка", "Інформація"]);
    vi.advanceTimersByTime(5000); expect(queue.getSnapshot()[0].message).toBe("Помилка");
    vi.advanceTimersByTime(7999); expect(queue.getSnapshot()[0].message).toBe("Помилка");
    vi.advanceTimersByTime(1); expect(queue.getSnapshot()[0].message).toBe("Інформація");
    vi.advanceTimersByTime(5000); expect(queue.getSnapshot()).toEqual([]);
  });
  it("bounds bursts to five records, preserving the visible message and newest operation", () => {
    const queue = store();
    for (let index = 0; index < 100; index += 1) queue.publish("success", "Операція " + index);
    expect(queue.getSnapshot()).toHaveLength(5);
    expect(queue.getSnapshot()[0].message).toBe("Операція 0");
    expect(queue.getSnapshot().at(-1)?.message).toBe("Операція 99");
    queue.publish("error", "Важлива помилка");
    expect(queue.getSnapshot()).toHaveLength(5);
    expect(queue.getSnapshot()[1].message).toBe("Важлива помилка");
    expect(vi.getTimerCount()).toBe(1);
  });
  it("does not notify unmounted subscribers or discard queued results when a page stops listening", () => {
    const queue = store(); const first = vi.fn(); const second = vi.fn();
    const unsubscribe = queue.subscribe(first); queue.publish("success", "Збережено"); unsubscribe();
    queue.subscribe(second); queue.publish("warning", "Перевірте дані");
    expect(first).toHaveBeenCalledOnce(); expect(second).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(5000); expect(second).toHaveBeenCalledTimes(2);
    expect(queue.getSnapshot()[0].message).toBe("Перевірте дані");
    queue.dispose(); expect(vi.getTimerCount()).toBe(0);
    expect(queue.publish("error", "Після завершення")).toBe(false);
    expect(queue.getSnapshot()).toEqual([]);
  });
  it("normalizes line endings, ignores blanks, bounds huge errors and never mutates snapshots", () => {
    const queue = store(); expect(queue.publish("info", " \n\t ")).toBe(false);
    queue.publish("error", "Рядок 1\r\nРядок 2");
    const first = queue.getSnapshot(); expect(first[0].message).toBe("Рядок 1\nРядок 2");
    queue.publish("error", "x".repeat(20_000)); expect(queue.getSnapshot()[1].message).toHaveLength(4000);
    expect(first).toHaveLength(1); expect(Object.isFrozen(first)).toBe(true); expect(Object.isFrozen(first[0])).toBe(true);
  });
});

describe("shared fixed notification surface", () => {
  it("renders operation bridges without inline content and extracts only React text", () => {
    expect(renderToStaticMarkup(<TransientNotification kind="error" message="Не збережено" />)).toBe("");
    expect(renderToStaticMarkup(<ToastViewport />)).toBe("");
    expect(notificationText(<Fragment>Файл <strong>збережено</strong>{" "}{42}{false}{null}</Fragment>)).toBe("Файл збережено 42");
  });
  it.each(["success", "error", "warning", "info"] as NotificationKind[])("renders %s as escaped text with no close button or focus transfer", (kind) => {
    const markup = renderToStaticMarkup(<ToastMessage notification={{ id: 1, kind, message: '<img src=x onerror="bad()">' }} />);
    expect(markup).toContain(kind === "error" ? 'role="alert"' : 'role="status"');
    expect(markup).toContain("&lt;img"); expect(markup).not.toContain("<img");
    expect(markup).not.toContain("<button"); expect(markup).not.toContain("autofocus");
  });
  it("mounts exactly one shared viewport for all app modes and keeps it outside document flow", () => {
    expect(appSource.match(/<ToastViewport\s*\/>/gu)).toHaveLength(1);
    expect(editorSource).not.toContain("<ToastViewport");
    const styles = readFileSync(new URL("./notifications.css", import.meta.url), "utf8");
    expect(styles).toMatch(/\.app-toast-viewport\s*\{[^}]*position:\s*fixed/u);
    expect(styles).toContain("prefers-reduced-motion");
  });
});
