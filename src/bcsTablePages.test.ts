import { describe, expect, it } from "vitest";
import { bcsTablePages, BCS_PAGE_SIZE } from "./bcsTablePages";
import { createBlock, personKey } from "./structure";

describe("interactive roster pages", () => {
  it("keeps a group together when it fits, without changing its real slot addresses", () => {
    const blocks = [135, 20, 5, 300, 7].map((slots) => ({...createBlock("crew"), slots}));
    const pages = bcsTablePages(blocks);
    expect(pages.map((p) => p.count)).toEqual([135, 25, 150, 150, 7]);
    expect(pages.map((p) => p.offset)).toEqual([0, 135, 160, 310, 460]);
    const keys = pages.flatMap(({segments}) => segments.flatMap(({block, start, count}) =>
      Array.from({length: count}, (_, i) => personKey(block.id, start + i))));
    expect(keys).toEqual(blocks.flatMap((block) => Array.from({length: block.slots}, (_, i) => personKey(block.id, i))));
  });
  it("bounds rendered controls on 20,000 slots", () => {
    for (const slots of [10, 2000]) {
      const pages = bcsTablePages(Array.from({ length: 20000 / slots }, () => ({ ...createBlock("crew"), slots })));
      expect(pages.reduce((n, page) => n + page.count, 0)).toBe(20000);
      expect(pages.every((page) => page.count <= BCS_PAGE_SIZE)).toBe(true);
    }
  });
});
