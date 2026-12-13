import { normalizedSlots, type StructureBlock } from "./structure";

interface Segment { block: StructureBlock; start: number; count: number }
interface Page { offset: number; count: number; segments: Segment[] }
export const BCS_PAGE_SIZE = 150;

/** Only the interactive grid is paged. Slot keys, totals and export use the full roster. */
export function bcsTablePages(blocks: readonly StructureBlock[]): Page[] {
  const pages: Page[] = [];
  let offset = 0;
  for (const block of blocks) {
    const slots = Math.min(2_000, normalizedSlots(block.slots));
    let start = 0;
    while (start < slots) {
      const count = Math.min(slots - start, BCS_PAGE_SIZE);
      let page = pages.at(-1);
      if (!page || page.count + count > BCS_PAGE_SIZE) {
        page = { offset, count: 0, segments: [] };
        pages.push(page);
      }
      page.segments.push({ block, start, count });
      page.count += count;
      offset += count;
      start += count;
    }
  }
  return pages;
}
