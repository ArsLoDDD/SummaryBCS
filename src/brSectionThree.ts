import { restoreDocumentFill, type FieldText } from "./documentTextFields";

export const BR_SECTION_THREE_BLOCK_LIMIT = 30;
export const BR_SECTION_THREE_ITEM_LIMIT = 30;
export const BR_SECTION_THREE_TEXT_LIMIT = 4000;

export interface BrSectionThreeItem extends FieldText { id: string; label?: string }
export interface BrSectionThreeBlock { id: string; text: string; items: BrSectionThreeItem[] }

export const blockNumber = (index: number) => `3.${index + 1}`;
export const itemNumber = (blockIndex: number, itemIndex: number) => `${blockNumber(blockIndex)}.${itemIndex + 1}`;

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const validText = (value: unknown): value is string => typeof value === "string" && value.length <= BR_SECTION_THREE_TEXT_LIMIT && [...value].every((char) => {
  const code = char.codePointAt(0)!;
  return (code >= 32 || code === 9 || code === 10 || code === 13)
    && !(code >= 0xd800 && code <= 0xdfff) && code !== 0xfffe && code !== 0xffff;
});

/** A single optional draft field; no assumptions about what the author writes. */
export function restoreBrSectionThree(value: unknown): BrSectionThreeBlock[] | undefined {
  if (value === undefined) return undefined;
  const fail = (): never => { throw new Error("Некоректні блоки або пункти розділу 3. Попередні дані не змінено."); };
  if (!Array.isArray(value) || value.length > BR_SECTION_THREE_BLOCK_LIMIT) return fail();
  const ids = new Set<string>();
  function entry(raw: unknown): BrSectionThreeItem {
    if (!isRecord(raw) || typeof raw.id !== "string" || !/^[\w-]{1,128}$/u.test(raw.id) || ids.has(raw.id) || !validText(raw.text)) return fail();
    ids.add(raw.id);
    return { id: raw.id, text: raw.text };
  }
  return Array.from(value, (raw) => {
    if (!isRecord(raw) || !Array.isArray(raw.items) || raw.items.length > BR_SECTION_THREE_ITEM_LIMIT) return fail();
    const block = entry(raw);
    const items = Array.from(raw.items, (value) => {
      const item = entry(value);
      if (!isRecord(value)) return fail();
      if (value.fill !== undefined) item.fill = restoreDocumentFill(value.fill, item.text, BR_SECTION_THREE_TEXT_LIMIT);
      if (value.label === undefined) return item;
      if (!validText(value.label) || value.label.length > 250) return fail();
      return { ...item, label: value.label };
    });
    return { ...block, items };
  });
}

export function formatBrSectionThree(blocks: readonly BrSectionThreeBlock[], offset = 0): string {
  const line = (number: string, text: string) => text.length ? `${number}. ${text}` : `${number}.`;
  return blocks.flatMap((block, index) => [
    line(blockNumber(index + offset), block.text),
    ...block.items.map((item, itemIndex) => line(itemNumber(index + offset, itemIndex), item.text)),
  ]).join("\n");
}
