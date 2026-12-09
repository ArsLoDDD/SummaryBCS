import { describe, expect, it, vi } from "vitest";
import { captureWorkspaceSaves, flushWorkspaceSaves, registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";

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
