import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorArchiveQueue } from "./editorArchiveQueue";

function deferred() {
  let resolve!: () => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("EditorArchiveQueue", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("debounces each file independently and forgets successful writes", async () => {
    const queue = new EditorArchiveQueue(vi.fn());
    const calls: string[] = [];
    const write = (name: string) => async () => { calls.push(name); };
    queue.enqueue("doc:2026-12-31", write("first"));
    queue.enqueue("doc:2027-01-01", write("next day"));
    await vi.advanceTimersByTimeAsync(600);
    queue.enqueue("doc:2026-12-31", write("last"));
    await vi.advanceTimersByTimeAsync(499);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual(["next day"]);
    await vi.advanceTimersByTimeAsync(600);
    expect(calls).toEqual(["next day", "last"]);
    await queue.flush();
    expect(calls).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("serializes a slow first write and supersedes even a ready snapshot", async () => {
    const queue = new EditorArchiveQueue(vi.fn(), 10);
    const first = deferred();
    const obsolete = vi.fn(async () => {});
    const current = vi.fn(async () => {});
    const another = vi.fn(async () => {});
    queue.enqueue("a", () => first.promise);
    await vi.advanceTimersByTimeAsync(10);
    queue.enqueue("a", obsolete);
    queue.enqueue("b", another);
    await vi.advanceTimersByTimeAsync(10);
    queue.enqueue("a", current);
    expect(another).not.toHaveBeenCalled();
    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(another).toHaveBeenCalledOnce();
    expect(obsolete).not.toHaveBeenCalled();
    expect(current).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10);
    expect(current).toHaveBeenCalledOnce();
  });

  it("waits for the latest edits even when multiple flush callers join a pending save", async () => {
    const first = deferred();
    const last = deferred();
    const queue = new EditorArchiveQueue(vi.fn());
    const finished = vi.fn();
    const stale = vi.fn(async () => {});
    const current = vi.fn(() => last.promise);
    queue.enqueue("a", () => first.promise);
    const a = queue.flush().then(finished);
    queue.enqueue("a", stale);
    const b = queue.flush().then(finished);
    queue.enqueue("a", current);
    expect(vi.getTimerCount()).toBe(0);
    expect(current).not.toHaveBeenCalled();
    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(current).toHaveBeenCalledOnce();
    expect(stale).not.toHaveBeenCalled();
    expect(finished).not.toHaveBeenCalled();
    last.resolve();
    await Promise.all([a, b]);
    expect(finished).toHaveBeenCalledTimes(2);
  });

  it("reports failures, continues with other files and retries a failed snapshot just once", async () => {
    const error = new Error("busy");
    const report = vi.fn();
    const queue = new EditorArchiveQueue(report);
    const fail = vi.fn<() => Promise<void>>().mockRejectedValue(error);
    const other = vi.fn(async () => {});
    queue.enqueue("a", fail);
    queue.enqueue("b", other);
    await queue.flush();
    expect(other).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith("a", error);
    expect(fail).toHaveBeenCalledOnce();
    await Promise.all([queue.flush(), queue.flush()]);
    await queue.flush();
    expect(fail).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledOnce();
  });

  it("drops obsolete retries before and after an active failure", async () => {
    const first = deferred();
    const queue = new EditorArchiveQueue(vi.fn(), 10);
    const old = vi.fn(() => first.promise);
    const failed = vi.fn<() => Promise<void>>().mockRejectedValue(new Error("busy"));
    const current = vi.fn(async () => {});
    queue.enqueue("a", old);
    await vi.advanceTimersByTimeAsync(10);
    queue.enqueue("a", failed);
    first.reject(new Error("unavailable"));
    await vi.advanceTimersByTimeAsync(10);
    queue.enqueue("a", current);
    await queue.flush();
    await queue.flush();
    expect(old).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledOnce();
    expect(current).toHaveBeenCalledOnce();
  });

  it("survives synchronous errors and failed error notifications", async () => {
    const queue = new EditorArchiveQueue(() => { throw new Error("notification unavailable"); });
    const failOnce = vi.fn<() => Promise<void>>().mockImplementationOnce(() => { throw new Error("busy"); }).mockResolvedValue(undefined);
    queue.enqueue("a", failOnce);
    await vi.advanceTimersByTimeAsync(1100);
    await queue.flush();
    await queue.flush();
    expect(failOnce).toHaveBeenCalledTimes(2);
  });
});
