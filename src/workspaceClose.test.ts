import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCloseController, captureWorkspaceSaves, flushWorkspaceSaves, registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";

describe("saving all editor documents before close", () => {
  it("tracks the whole export dialog and write, prevents duplicate operations and waits across tabs", async () => {
    let choose!: () => void;
    let finish!: () => void;
    const dialog = new Promise<void>((resolve) => { choose = resolve; });
    const write = new Promise<void>((resolve) => { finish = resolve; });
    const pending = { current: null as Promise<void> | null };
    const duplicate = vi.fn(async () => undefined);
    const operation = trackWorkspaceOperation(pending, async () => { await dialog; await write; });
    expect(trackWorkspaceOperation(pending, duplicate)).toBe(operation);
    const unregister = registerWorkspaceFlush(async () => { await pending.current; });
    try {
      let closed = false;
      const closing = flushWorkspaceSaves().then(() => { closed = true; });
      await Promise.resolve();
      expect(closed).toBe(false);
      choose();
      await Promise.resolve();
      expect(closed).toBe(false);
      finish();
      await closing;
      expect(closed).toBe(true);
      expect(pending.current).toBeNull();
      expect(duplicate).not.toHaveBeenCalled();
    } finally { unregister(); }
  });
  it("rejects closing when one tracked write fails while another tab is still saving", async () => {
    let fail!: (error: Error) => void;
    let finish!: () => void;
    const failed = new Promise<void>((_resolve, reject) => { fail = reject; });
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    const first = { current: null as Promise<void> | null };
    const second = { current: null as Promise<void> | null };
    const operation = trackWorkspaceOperation(first, async () => failed);
    const other = trackWorkspaceOperation(second, async () => slow);
    const removeFirst = registerWorkspaceFlush(async () => { await first.current; });
    const removeSecond = registerWorkspaceFlush(async () => { await second.current; });
    try {
      const closing = flushWorkspaceSaves();
      const assertion = expect(closing).rejects.toThrow("Запис не завершено");
      fail(new Error("Запис не завершено"));
      await assertion;
      await expect(operation).rejects.toThrow("Запис не завершено");
      expect(second.current).toBe(other);
      finish();
      await other;
      await flushWorkspaceSaves();
    } finally { removeFirst(); removeSecond(); }
  });
  it("waits for every mounted document, including an inactive tab", async () => {
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    const first = vi.fn(async () => slow);
    const second = vi.fn(async () => undefined);
    const removeFirst = registerWorkspaceFlush(first);
    const removeSecond = registerWorkspaceFlush(second);
    try {
      let complete = false;
      const saving = flushWorkspaceSaves().then(() => { complete = true; });
      await Promise.resolve();
      expect(first).toHaveBeenCalledOnce();
      expect(second).toHaveBeenCalledOnce();
      expect(complete).toBe(false);
      finish();
      await saving;
      expect(complete).toBe(true);
    } finally { removeFirst(); removeSecond(); }
  });

  it("propagates a failed save so the window can stay open", async () => {
    const remove = registerWorkspaceFlush(async () => { throw new Error("Disk unavailable"); });
    try { await expect(flushWorkspaceSaves()).rejects.toThrow("Disk unavailable"); }
    finally { remove(); }
  });

  it("does not save a document after it has unregistered", async () => {
    const save = vi.fn(async () => undefined);
    registerWorkspaceFlush(save)();
    await flushWorkspaceSaves();
    expect(save).not.toHaveBeenCalled();
  });

  it("drains captured writers after unmount, including the last published payload", async () => {
    let payload = "before";
    const saved: string[] = [];
    const remove = registerWorkspaceFlush(async () => { saved.push(payload); });
    const drain = captureWorkspaceSaves();
    payload = "last publication before detach";
    remove();
    await flushWorkspaceSaves();
    expect(saved).toEqual([]);
    await drain();
    expect(saved).toEqual(["last publication before detach"]);
  });

  it("waits for every detached writer even when one of them fails", async () => {
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    const removeFailed = registerWorkspaceFlush(async () => { throw new Error("failed captured save"); });
    const removeSlow = registerWorkspaceFlush(async () => slow);
    const drain = captureWorkspaceSaves();
    removeFailed(); removeSlow();
    let settled = false;
    const operation = drain();
    void operation.then(() => { settled = true; }, () => { settled = true; });
    await Promise.resolve(); await Promise.resolve();
    expect(settled).toBe(false);
    finish();
    await expect(operation).rejects.toThrow("failed captured save");
    expect(settled).toBe(true);
  });
});

describe("bounded native window close", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  function make(save: () => Promise<void>, destroy = vi.fn(async (): Promise<void> => {})) {
    const publish = vi.fn();
    const acknowledge = vi.fn(async (): Promise<void> => {});
    const guard = createCloseController(save, destroy, publish, acknowledge);
    const event = { preventDefault: vi.fn() };
    return { guard, event, publish, destroy, acknowledge };
  }
  it("prevents each native default and coalesces repeated requests while saving and closing", async () => {
    const save = vi.fn(async () => undefined);
    const { guard, event, destroy, publish, acknowledge } = make(save);
    acknowledge.mockImplementationOnce(() => new Promise(() => {})).mockRejectedValueOnce("IPC unavailable");
    guard.request(event); guard.request(event);
    expect(acknowledge).toHaveBeenCalledTimes(2);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    guard.request(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(3);
    expect(acknowledge).toHaveBeenCalledTimes(3);
    expect(save).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
    expect(publish.mock.calls.map(([s]) => s.phase)).toEqual(["saving", "closing"]);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("keeps an endless save bounded and requires a separate user choice to discard changes", async () => {
    const { guard, event, destroy, publish } = make(() => new Promise(() => {}));
    guard.request(event);
    guard.discard();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ phase: "failed", step: "saving" }));
    guard.request(event);
    expect(destroy).not.toHaveBeenCalled();
    guard.discard(); guard.discard();
    await vi.advanceTimersByTimeAsync(0);
    expect(destroy).toHaveBeenCalledOnce();
  });
  it("never destroys a window after a late save, whether timed out, cancelled, or unmounted", async () => {
    for (const action of ["timeout", "cancel", "dispose"] as const) {
      let finish!: () => void;
      const { guard, event, destroy } = make(() => new Promise<void>((resolve) => { finish = resolve; }));
      guard.request(event);
      await vi.advanceTimersByTimeAsync(0);
      if (action === "timeout") await vi.advanceTimersByTimeAsync(10_000);
      else guard[action]();
      finish();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(destroy).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    }
  });
  it("allows cancel and retry without auto-discarding after a rejected or synchronous failure", async () => {
    const save = vi.fn(async () => undefined).mockRejectedValueOnce("Помилка запису").mockImplementationOnce(() => { throw new Error("Перевірте файл"); });
    const { guard, event, publish, destroy } = make(save);
    guard.request(event);
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenLastCalledWith({ phase: "failed", step: "saving", detail: "Помилка запису" });
    guard.cancel();
    expect(publish).toHaveBeenLastCalledWith(null);
    guard.request(event);
    await vi.advanceTimersByTimeAsync(0);
    expect(destroy).not.toHaveBeenCalled();
    guard.retry(); guard.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(3);
    expect(destroy).toHaveBeenCalledOnce();
  });
  it("handles a stuck or rejected destroy call without repeating a completed save", async () => {
    const save = vi.fn(async () => undefined);
    const destroy = vi.fn(async (): Promise<void> => {}).mockImplementationOnce(() => new Promise(() => {})).mockRejectedValueOnce("Відмова");
    const { guard, event, publish } = make(save, destroy);
    guard.request(event);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ phase: "failed", step: "closing" }));
    guard.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(publish).toHaveBeenLastCalledWith({ phase: "failed", step: "closing", detail: "Відмова" });
    guard.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(destroy).toHaveBeenCalledTimes(3);
    expect(save).toHaveBeenCalledOnce();
  });
});
