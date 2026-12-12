import { editableDocumentText } from "./editableDocumentText";
import { useEffect, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { EditorDialog } from "./EditorDialog";
import { notifyTransient } from "./notifications";
import DocumentTextEditor, { type PatternSource } from "./DocumentTextEditor";
import { newSpreadsheetPattern, spreadsheetPattern } from "./documentPlaceholders";
import { startDocumentText, missingFields } from "./documentTextFields";
import type { BcsEditorData } from "./bcsEditorData";
import {
  blockNumber, itemNumber, BR_SECTION_THREE_BLOCK_LIMIT, BR_SECTION_THREE_ITEM_LIMIT, BR_SECTION_THREE_TEXT_LIMIT,
  formatBrSectionThree, type BrSectionThreeBlock,
} from "./brSectionThree";
import "./br.css";
import "./BrSectionThreeFields.css";

export interface BrSectionThreeFieldsProps {
  blocks: readonly BrSectionThreeBlock[];
  disabled: boolean;
  onChange: (blocks: BrSectionThreeBlock[]) => boolean;
  personnel?: BcsEditorData;
  unitName?: string; office?: string;
  onBlockPending?: (pending: boolean) => void;
  textPicker?: BrSectionThreeTextPicker;
  active?: boolean;
}
export interface BrSectionThreeTextPicker {
  load: () => void;
  render: (props: { disabled: boolean; onSelect: (text: string, label?: string, sourceId?: string) => void }) => ReactNode;
}
export interface BrSectionThreeDraft {
  block: BrSectionThreeBlock;
  original: BrSectionThreeBlock | null;
}
const cloneBlock = (block: BrSectionThreeBlock): BrSectionThreeBlock => structuredClone(block);
const equalBlocks = (left: BrSectionThreeBlock, right: BrSectionThreeBlock) => left.id === right.id && left.text === right.text
  && left.items.length === right.items.length && left.items.every((item, index) => item.id === right.items[index].id && item.text === right.items[index].text && item.label === right.items[index].label
    && JSON.stringify(item.fill) === JSON.stringify(right.items[index].fill));

export function createBrSectionThreeDraft(block?: BrSectionThreeBlock, data?: BcsEditorData): BrSectionThreeDraft {
  if (!block) return { block: { id: globalThis.crypto.randomUUID(), text: "", items: [] }, original: null };
  const draft = cloneBlock(block);
  draft.items = draft.items.map((item) => ({
    ...item, ...editableDocumentText(item, BR_SECTION_THREE_TEXT_LIMIT, data),
  }));
  return { block: draft, original: cloneBlock(block) };
}
export function isBrSectionThreeDraftDirty(draft: BrSectionThreeDraft): boolean {
  return draft.original ? !equalBlocks(draft.block, draft.original) : draft.block.text.length > 0 || draft.block.items.length > 0;
}
/** Appends the exact selected text; a limit failure never truncates or changes the draft. */
export function appendBrSectionThreeItem(block: BrSectionThreeBlock, text: string, label?: string, unitName?: string, office?: string): BrSectionThreeBlock | null {
  if (block.items.length >= BR_SECTION_THREE_ITEM_LIMIT || text.length > BR_SECTION_THREE_TEXT_LIMIT) return null;
  const pattern = label ? newSpreadsheetPattern(text) : text;
  if (pattern.length > BR_SECTION_THREE_TEXT_LIMIT) return null;
  const value = startDocumentText(pattern, BR_SECTION_THREE_TEXT_LIMIT, unitName, office);
  const title = label?.trim().replace(/\s+/gu, " ");
  return { ...block, items: [...block.items, { id: globalThis.crypto.randomUUID(), ...value, ...(title && title.length <= 250 ? { label: title } : {}) }] };
}
export function moveBrItem(block: BrSectionThreeBlock, index: number, shift: -1 | 1): BrSectionThreeBlock {
  const to = index + shift;
  if (!block.items[index] || !block.items[to]) return block;
  const items = [...block.items];
  [items[index], items[to]] = [items[to], items[index]];
  return { ...block, items };
}
export function blockIssue(block: BrSectionThreeBlock): string {
  if (!block.text.trim()) return "Вкажіть назву блоку.";
  const empty = block.items.findIndex((item) => !item.text.trim());
  if (empty !== -1) return "Заповніть або приберіть порожній пункт " + (empty + 1) + ".";
  for (const [i, item] of block.items.entries()) {
    const missing = item.fill && missingFields(item.fill);
    if (missing?.length) return "У пункті " + (i + 1) + " заповніть поля «" + missing.join("», «") + "».";
    if (item.text.length > BR_SECTION_THREE_TEXT_LIMIT) return "Скоротіть текст пункту " + (i + 1) + ".";
  }
  return "";
}
/** Commit once, without discarding an edit that the owner rejects or replacing concurrent changes. */
export function commitBrSectionThreeDraft(blocks: readonly BrSectionThreeBlock[], draft: BrSectionThreeDraft, onChange: BrSectionThreeFieldsProps["onChange"]): boolean {
  if (!draft.original) {
    if (blocks.length >= BR_SECTION_THREE_BLOCK_LIMIT || blocks.some((block) => block.id === draft.block.id)) return false;
    return onChange([...blocks, cloneBlock(draft.block)]);
  }
  const current = blocks.find((block) => block.id === draft.original!.id);
  if (!current || !equalBlocks(current, draft.original)) return false;
  return onChange(blocks.map((block) => block.id === current.id ? cloneBlock(draft.block) : block));
}
function itemCountLabel(count: number): string {
  const last = count % 10; const lastTwo = count % 100;
  return `${count} ${last === 1 && lastTwo !== 11 ? "пункт" : last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14) ? "пункти" : "пунктів"}`;
}

/** Compact committed list; text editing remains inside an isolated draft dialog. */
export function BrSectionThreeBlockList({ blocks, disabled, onAdd, onEdit, onDelete }: {
  blocks: readonly BrSectionThreeBlock[]; disabled: boolean; onAdd: () => void;
  onEdit: (block: BrSectionThreeBlock) => void; onDelete: (block: BrSectionThreeBlock) => void;
}) {
  return <section className="br-section-three-fields" aria-label="Блоки розділу 3">
    <header><h3>Блоки розділу 3</h3><button type="button" className="crew-button" aria-label="Додати блок" disabled={disabled || blocks.length >= BR_SECTION_THREE_BLOCK_LIMIT}
      title={blocks.length >= BR_SECTION_THREE_BLOCK_LIMIT ? `Можна додати до ${BR_SECTION_THREE_BLOCK_LIMIT} блоків.` : undefined}
      onClick={() => { if (!disabled && blocks.length < BR_SECTION_THREE_BLOCK_LIMIT) onAdd(); }}><Plus size={15} aria-hidden="true" />Додати блок</button></header>
    {blocks.length > 0 && <ol className="br-section-three-list">{blocks.map((block, index) => {
      const number = blockNumber(index);
      return <li className="br-section-three-summary" key={block.id}>
        <button type="button" className="br-section-three-card-open" aria-label={`Редагувати блок ${number}`} disabled={disabled} onClick={() => { if (!disabled) onEdit(block); }}>
          <span className="br-section-three-number">{number}</span>
          <span className="br-section-three-summary-text"><strong>{block.text.trim() || "Без назви"}</strong><span>{itemCountLabel(block.items.length)}</span></span>
          <Pencil className="br-section-three-edit-hint" size={15} aria-hidden="true" />
        </button>
        <div className="br-section-three-summary-actions">
          <button type="button" className="crew-button icon danger br-section-three-quiet" aria-label={`Видалити блок ${number}`} title="Видалити блок" disabled={disabled} onClick={() => { if (!disabled) onDelete(block); }}><Trash2 size={15} aria-hidden="true" /></button>
        </div>
      </li>;
    })}</ol>}
  </section>;
}

/** Draft changes, including display fields, stay local until the block is saved. */
export function BrSectionThreeBlockFields({ block, blockIndex, disabled, onChange, onAddItem, onFocusItem, personnel, sources }: {
  personnel?: BcsEditorData; sources?: Record<string, PatternSource>;
  block: BrSectionThreeBlock; blockIndex: number; disabled: boolean; onChange: (block: BrSectionThreeBlock) => void; onAddItem?: () => void; onFocusItem?: (id: string) => void;
}) {
  const addManualItem = () => {
    if (disabled) return;
    const next = appendBrSectionThreeItem(block, ""); if (next) { onChange(next); onFocusItem?.(next.items.at(-1)!.id); }
  };
  return <div className="br-section-three-draft-fields">
    <label className="br-field"><span>Назва блоку</span><textarea aria-label="Назва блоку" rows={2} maxLength={BR_SECTION_THREE_TEXT_LIMIT}
      value={block.text} disabled={disabled} onChange={(event) => { if (!disabled) onChange({ ...block, text: event.target.value }); }} /></label>
    <div className="br-section-three-items-heading"><h4>Задачі{block.items.length > 0 && <span> · {block.items.length}</span>}</h4><div className="br-section-three-item-actions"><button type="button" className="crew-button primary" aria-label="Додати задачу" disabled={disabled || block.items.length >= BR_SECTION_THREE_ITEM_LIMIT}
      title={block.items.length >= BR_SECTION_THREE_ITEM_LIMIT ? `Можна додати до ${BR_SECTION_THREE_ITEM_LIMIT} пунктів у блок.` : undefined}
      onClick={() => { if (!disabled && block.items.length < BR_SECTION_THREE_ITEM_LIMIT) { if (onAddItem) onAddItem(); else addManualItem(); } }}><Plus size={15} aria-hidden="true" />Додати задачу</button>
      {onAddItem && <button type="button" className="crew-button br-section-three-quiet" aria-label="Порожній пункт" disabled={disabled || block.items.length >= BR_SECTION_THREE_ITEM_LIMIT} onClick={addManualItem}>Вписати вручну</button>}</div></div>
    {block.items.length > 0 && <div className="br-section-three-items">{block.items.map((item, index) => {
      const number = itemNumber(blockIndex, index);
      return <div className="br-section-three-item" role="group" aria-label={`Пункт ${number}`} key={item.id}>
        <div className="br-section-three-item-heading"><span title={item.label}>{number} {item.label || "Власний текст"}</span>
          {block.items.length > 1 && <>
            <button type="button" className="crew-button icon br-section-three-quiet" aria-label={'Перемістити вгору ' + number} disabled={disabled || index === 0}
              onClick={() => { if (!disabled && index > 0) onChange(moveBrItem(block, index, -1)); }}><ArrowUp size={15} /></button>
            <button type="button" className="crew-button icon br-section-three-quiet" aria-label={'Перемістити вниз ' + number} disabled={disabled || index === block.items.length - 1}
              onClick={() => { if (!disabled && index < block.items.length - 1) onChange(moveBrItem(block, index, 1)); }}><ArrowDown size={15} /></button>
          </>}
          <button type="button" className="crew-button icon danger br-section-three-quiet" aria-label={`Видалити пункт ${number}`} title="Видалити пункт" disabled={disabled}
          onClick={() => { if (!disabled) onChange({ ...block, items: block.items.filter((entry) => entry.id !== item.id) }); }}><Trash2 size={15} aria-hidden="true" /></button></div>
        <DocumentTextEditor id={"br-item-" + item.id} label={"Текст пункту " + number}
          value={item} max={BR_SECTION_THREE_TEXT_LIMIT} data={personnel} source={sources?.[item.id]} disabled={disabled}
          onChange={({ text, fill }) => {
            if (!disabled) onChange({ ...block, items: block.items.map((entry) =>
              entry.id === item.id ? { ...entry, text, fill } : entry) });
          }} /></div>;
    })}</div>}
    {block.items.length > 0 && <details className="br-block-result"><summary>Вигляд у документі</summary><pre>{formatBrSectionThree([block], blockIndex)}</pre></details>}
  </div>;
}

/** A single dialog subview; the reusable picker supplies literal text only. */
export function BrSectionThreeTextPickerView({ picker, disabled, onSelect, onManual, onBack }: {
  picker: BrSectionThreeTextPicker; disabled: boolean; onSelect: (text: string, label?: string, sourceId?: string) => void; onManual: () => void; onBack?: () => void;
}) {
  return <div className="br-section-three-picker">
    <div className="br-section-three-picker-body">{picker.render({ disabled, onSelect: (...args) => { if (!disabled) onSelect(...args); } })}</div>
    <div className="br-section-three-picker-actions">
      {onBack && <button type="button" className="crew-button br-section-three-quiet" onClick={onBack}>До блоку</button>}
      <button type="button" className="crew-button br-section-three-quiet" aria-label="Порожній пункт" disabled={disabled} onClick={() => { if (!disabled) onManual(); }}>Вписати вручну</button>
    </div>
  </div>;
}

/** Each editable block owns an independent set of field snapshots. */
export default function BrSectionThreeFields({ blocks, disabled, onChange, textPicker, active = true, personnel, unitName, office, onBlockPending }: BrSectionThreeFieldsProps) {
  const [sources, setSources] = useState<Record<string, PatternSource>>({});
  const [draft, setDraft] = useState<BrSectionThreeDraft | null>(null);
  const [discard, setDiscard] = useState(false);
  const [deleting, setDeleting] = useState<BrSectionThreeBlock | null>(null);
  const [picking, setPicking] = useState(false);
  const [focusId, setFocusId] = useState("");
  useEffect(() => {
    if (!focusId || !active || picking) return;
    const frame = requestAnimationFrame(() => {
      const input = document.getElementById("br-item-" + focusId);
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: "nearest" });
      setFocusId("");
    });
    return () => cancelAnimationFrame(frame);
  }, [active, picking, focusId]);
  const pending = !!draft && isBrSectionThreeDraftDirty(draft);
  useEffect(() => {
    onBlockPending?.(pending);
    return () => onBlockPending?.(false);
  }, [pending, onBlockPending]);
  const backToBlock = () => setPicking(false);
  const close = () => {
    if (discard) { setDiscard(false); return; }
    if (picking) { backToBlock(); return; }
    if (pending) { setDiscard(true); return; }
    setDraft(null);
  };
  const draftIndex = draft?.original ? Math.max(0, blocks.findIndex((block) => block.id === draft.original!.id)) : blocks.length;
  const cannotAdd = Boolean(draft && !draft.original && blocks.length >= BR_SECTION_THREE_BLOCK_LIMIT);
  const openPicker = () => {
    if (disabled || !draft || !textPicker || draft.block.items.length >= BR_SECTION_THREE_ITEM_LIMIT) return;
    setPicking(true);
    try { textPicker.load(); }
    catch { notifyTransient("error", "Не вдалося відкрити збережені тексти. Можна додати порожній пункт і ввести текст вручну."); }
  };
  const selectText = (text: string, label?: string, sourceId?: string) => {
    if (disabled || !draft || !picking) return;
    if (text.length > BR_SECTION_THREE_TEXT_LIMIT || spreadsheetPattern(text).length > BR_SECTION_THREE_TEXT_LIMIT) {
      notifyTransient("error", `Текст містить понад ${BR_SECTION_THREE_TEXT_LIMIT} символів і не доданий. Оберіть інший текст або введіть пункт вручну.`); return;
    }
    const next = appendBrSectionThreeItem(draft.block, text, label, unitName, office);
    if (!next) { notifyTransient("error", `Можна додати до ${BR_SECTION_THREE_ITEM_LIMIT} пунктів у блок.`); return; }
    const itemId = next.items.at(-1)!.id;
    if (sourceId) setSources((previous) => ({ ...previous, [itemId]: { id: sourceId, column: "text", original: text } }));
    setFocusId(itemId); setDraft({ ...draft, block: next }); backToBlock();
  };
  return <>
    <BrSectionThreeBlockList blocks={blocks} disabled={disabled || Boolean(draft || deleting)}
      onAdd={() => { setSources({}); setDraft(createBrSectionThreeDraft()); }} onEdit={(block) => { setSources({}); setDraft(createBrSectionThreeDraft(block, personnel)); }}
      onDelete={(block) => {
        if (block.text.length || block.items.length) { setDeleting(block); return; }
        onChange(blocks.filter((entry) => entry.id !== block.id));
      }} />
    {active && draft && <EditorDialog key={discard ? "discard" : picking ? "picker" : "edit"}
      title={discard ? "Відкинути незбережені зміни?" : picking ? `Додати задачу ${itemNumber(draftIndex, draft.block.items.length)}` : `${draft.original ? "Редагувати" : "Додати"} блок ${blockNumber(draftIndex)}`}
      className={`br-section-three-dialog${discard ? " editor-confirm-dialog" : picking ? " br-section-three-dialog-picker" : ""}`} onClose={close} submitLabel={discard ? "Відкинути" : "Зберегти блок"}
      showCancel={!picking} showSubmit={!picking} destructive={discard} submitDisabled={!discard && (disabled || cannotAdd)} onSubmit={(event) => {
        event.preventDefault(); event.stopPropagation();
        if (picking) return;
        if (discard) { setDiscard(false); setDraft(null); return; }
        if (disabled || cannotAdd) return;
        const issue = blockIssue(draft.block);
        if (issue) { notifyTransient("error", issue); return; }
        if (commitBrSectionThreeDraft(blocks, draft, onChange)) setDraft(null);
        else notifyTransient("error", "Не вдалося зберегти блок. Перевірте обсяг тексту та чи не змінено блок в іншому вікні.");
      }}>
      {discard ? <p>Зміни в цьому блоці ще не збережено. Відкинути їх?</p> : picking && textPicker
        ? <BrSectionThreeTextPickerView picker={textPicker} disabled={disabled || draft.block.items.length >= BR_SECTION_THREE_ITEM_LIMIT} onSelect={selectText} onManual={() => selectText("")} onBack={backToBlock} />
        : <BrSectionThreeBlockFields personnel={personnel} sources={sources} onFocusItem={setFocusId} block={draft.block} blockIndex={draftIndex} disabled={disabled} onAddItem={textPicker ? openPicker : undefined}
          onChange={(block) => setDraft((current) => current ? { ...current, block } : current)} />}
    </EditorDialog>}
    {active && deleting && <EditorDialog title="Видалити блок?" className="editor-confirm-dialog" destructive submitLabel="Видалити"
      submitDisabled={disabled} onClose={() => setDeleting(null)} onSubmit={(event) => {
        event.preventDefault(); event.stopPropagation();
        if (!disabled && onChange(blocks.filter((block) => block.id !== deleting.id))) setDeleting(null);
      }}><p>Блок та його пункти буде видалено. Нумерація інших блоків оновиться.</p></EditorDialog>}
  </>;
}
