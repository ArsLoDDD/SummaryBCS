import { expect, it } from "vitest";
import { WordPreviewQueue } from "./wordPreviewQueue";

it("does not build obsolete Word previews while another render is busy", async () => {
  const queue = new WordPreviewQueue();
  const calls: number[] = [];
  let release!: () => void;
  const slow = queue.enqueue(() => new Promise<void>((resolve) => {
    calls.push(0);
    release = resolve;
  }));
  const edits = Array.from({ length: 100 }, (_, i) => queue.enqueue(async () => { calls.push(i + 1); }));
  expect(calls).toEqual([0]);
  release();
  await Promise.all([slow, ...edits]);
  expect(calls).toEqual([0, 100]);
});

it("reports a failed preview and still runs the next one", async () => {
  const queue = new WordPreviewQueue();
  const first = queue.enqueue(async () => { throw new Error("invalid file"); });
  let rendered = false;
  const last = queue.enqueue(async () => { rendered = true; });
  await expect(first).rejects.toThrow("invalid file");
  await last;
  expect(rendered).toBe(true);
});
