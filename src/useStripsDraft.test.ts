import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleDraft } from "./useStripsDraft";
import { flushWorkspaceSaves } from "./workspaceClose";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";

describe("standalone editor draft queue", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("publishes only the final snapshot when closing during the debounce, without a later duplicate", async () => {
    const save = vi.fn<(payload: string) => Promise<void>>(async () => undefined);
    const queue = new WorkspaceSaveQueue(save);
    const first = scheduleDraft(queue, () => "earlier", vi.fn());
    await vi.advanceTimersByTimeAsync(50);
    first();
    const status = vi.fn();
    const last = scheduleDraft(queue, () => "last", status);
    try {
      expect(save).not.toHaveBeenCalled();
      await Promise.all([flushWorkspaceSaves(), flushWorkspaceSaves()]);
      expect(save).toHaveBeenCalledExactlyOnceWith("last");
      expect(status).toHaveBeenLastCalledWith("saved");
      await vi.advanceTimersByTimeAsync(1000);
      expect(save).toHaveBeenCalledOnce();
    } finally { last(); }
  });

  it("drains old and current writes in order, with no stale success indicator", async () => {
    let complete!: () => void;
    const save = vi.fn<(payload: string) => Promise<void>>(async () => undefined)
      .mockImplementationOnce(() => new Promise<void>((resolve) => { complete = resolve; }));
    const queue = new WorkspaceSaveQueue(save);
    const status = vi.fn();
    const first = scheduleDraft(queue, () => "A", status);
    await vi.advanceTimersByTimeAsync(250);
    first();
    const second = scheduleDraft(queue, () => "B", status);
    try {
      const close = flushWorkspaceSaves();
      await vi.advanceTimersByTimeAsync(0);
      expect(save).toHaveBeenCalledExactlyOnceWith("A");
      complete();
      await close;
      expect(save.mock.calls).toEqual([["A"], ["B"]]);
      expect(status.mock.calls).toEqual([["saving"], ["saving"], ["saved"]]);
    } finally { second(); }
  });

  it("keeps a failed save visible and allows a close retry to re-submit", async () => {
    const save = vi.fn(async () => undefined).mockRejectedValueOnce(new Error("disk error"));
    const status = vi.fn();
    const dispose = scheduleDraft(new WorkspaceSaveQueue(save), () => "latest", status);
    try {
      await expect(flushWorkspaceSaves()).rejects.toThrow("disk error");
      await vi.advanceTimersByTimeAsync(12_000);
      expect(status).toHaveBeenLastCalledWith("error");
      await flushWorkspaceSaves();
      expect(save).toHaveBeenCalledTimes(2);
      expect(status).toHaveBeenLastCalledWith("saved");
    } finally { dispose(); }
  });
});
