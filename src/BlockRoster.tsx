import { useMemo, useState } from "react";
import { ArrowRightLeft, Pencil, Plus, Users } from "lucide-react";
import { EditorDialog } from "./EditorDialog";
import type { BcsEditorData, EditorPersonnelRow } from "./bcsEditorData";
import { defaultBlockName, type StructureBlock } from "./structure";
import { attachmentLabel, registeredAttachment } from "./bcsAttachments";
import { rosterNameKey } from "./rosterIdentity";
import { battalionNames } from "./battalion";

export function rosterBlockName(block: StructureBlock) {
  const name = block.name.trim() || defaultBlockName(block.kind);
  const parent = block.battalionUnit && battalionNames.get(block.battalionUnit);
  if (!parent) return name;
  const label = rosterNameKey(parent) === rosterNameKey(name) ? parent : `${parent} · ${name}`;
  return block.battalionDisabled ? `${label} (поза БЧС)` : label;
}

export function blockChoices(blocks: StructureBlock[]) {
  const totals = new Map<string, number>();
  const labels = blocks.map(rosterBlockName);
  for (const label of labels) totals.set(label, (totals.get(label) ?? 0) + 1);
  return blocks.map((block, i) => ({
    value: block.id,
    label: totals.get(labels[i]) === 1 ? labels[i] : `${labels[i]} · ${defaultBlockName(block.kind)} №${i + 1}`,
  }));
}

export function assignmentChoices(blocks: StructureBlock[]) {
  return blockChoices(blocks.filter((block) => block.kind !== "unassigned"));
}

function matches(text: string, words: string[]) {
  const normalized = rosterNameKey(text);
  return words.every((word) => normalized.includes(word));
}

function RosterSearch({ value, label, onChange }: { value: string; label: string; onChange: (value: string) => void }) {
  return <label className="bcs-data-field"><input type="search" aria-label={label} placeholder={label} value={value}
    onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} /></label>;
}

function More({ count, onClick }: { count: number; onClick: () => void }) {
  return count > 0 ? <button type="button" className="bcs-data-button" onClick={onClick}>Показати ще ({count})</button> : null;
}

export function MovePersonDialog({ data, row, onClose, onMove }: {
  data: BcsEditorData; row: EditorPersonnelRow; onClose: () => void; onMove: (blockId: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(40);
  const words = rosterNameKey(query).split(" ");
  const attached = registeredAttachment(row);
  const choices = assignmentChoices(attached ? data.blocks.filter((block) =>
    block.kind === "crew" || block.kind === "attached" || block.id === row.block.id) : data.blocks);
  const returnToBlock = attached && row.block.kind === "crew"
    && !data.blocks.some((block) => block.kind === "attached" && block.battalionUnit === row.block.battalionUnit)
    && matches("Прикомандировані", words);
  const current = choices.find(({ value }) => value === row.block.id);
  const options = choices.filter(({ value, label }) => value !== row.block.id && matches(label, words));
  return <EditorDialog title="Перемістити людину" onClose={onClose} showSubmit={false} onSubmit={(event) => event.preventDefault()}>
    <section className="bcs-roster">
      <div><strong>{row.person.fullName || `Місце ${row.index + 1}`}</strong> · {current?.label ?? rosterBlockName(row.block)}</div>
      <RosterSearch value={query} label="Куди перемістити? Пошук підрозділу" onChange={(value) => { setQuery(value); setLimit(40); }} />
      <div className="bcs-roster-list">
        {returnToBlock && <button type="button" className="bcs-roster-choice" onClick={() => onMove(null)}>
          <span>Прикомандировані</span><span>Вивести з екіпажу</span></button>}
        {options.slice(0, limit).map(({ value, label }) => <button key={value} type="button" className="bcs-roster-choice"
          onClick={() => onMove(value)}><span>{label}</span><span>Перемістити</span></button>)}
        {!returnToBlock && !options.length && <p>{query ? "Немає інших підрозділів за цим запитом." : "Спочатку додайте інший підрозділ у «Даних»."}</p>}
        <More count={options.length - limit} onClick={() => setLimit(limit + 40)} />
      </div>
    </section>
  </EditorDialog>;
}

export default function BlockRoster({ block, rows, blocks, onEdit, onTransfer, onMove, onExclude }: {
  block: StructureBlock; rows: EditorPersonnelRow[]; blocks: StructureBlock[];
  onEdit: (row?: EditorPersonnelRow) => void;
  onTransfer: (row: EditorPersonnelRow, destination: string) => void;
  onMove: (row: EditorPersonnelRow) => void;
  onExclude: (row: EditorPersonnelRow) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(40);
  const labels = useMemo(() => new Map(blockChoices(blocks).map(({ value, label }) => [value, label])), [blocks]);
  const members = rows.filter((row) => row.block.id === block.id);
  const words = rosterNameKey(query).split(" ");
  const shown = adding ? rows.filter(({ person, block: source }) => source.id !== block.id
    && (block.kind === "crew" || block.kind === "attached" || (!person.attachedFrom && source.kind !== "attached")) &&
    (!query || matches([person.fullName, person.callsign, person.rank, person.position, person.attachedFrom, labels.get(source.id)].join(" "), words))) : members;
  return <section className="bcs-roster bcs-data-wide" aria-label="Особовий склад підрозділу">
    <header><strong>Особовий склад · {members.filter(({ person }) => !person.excludeFromCounts).length}</strong>
      {block.kind !== "unassigned" && <><button type="button" className="bcs-data-button" aria-expanded={adding}
        onClick={() => { setAdding(!adding); setQuery(""); setLimit(40); }}><Users size={16} />{adding ? "Показати склад" : "Додати зі списку"}</button>
      <button type="button" className="bcs-data-button" onClick={() => onEdit()}><Plus size={16} />Нова людина</button></>}
    </header>
    {block.battalionDisabled && <small className="bcs-data-excluded">Цей основний підрозділ вимкнено. Його склад зберігається в довіднику та не потрапляє в поточний БЧС.</small>}
    {adding && <RosterSearch label="Пошук за ПІБ, позивним або підрозділом" value={query} onChange={(value) => { setQuery(value); setLimit(40); }} />}
    <div className="bcs-roster-list">
      {!shown.length && <p>{adding ? "Немає інших людей за цим запитом." : "У підрозділі ще немає людей."}</p>}
      {shown.slice(0, limit).map((row) => {
        const name = row.person.fullName.trim() || `Місце ${row.index + 1}`;
        const identity = <span><strong>{name}</strong><small>{[row.person.rank, row.person.position, attachmentLabel(row.person), row.person.excludeFromCounts && "Не враховано в чисельності", adding && labels.get(row.block.id)].filter(Boolean).join(" · ")}</small></span>;
        if (adding) return <button type="button" key={row.key} className="bcs-roster-choice" onClick={() => onTransfer(row, block.id)}>{identity}<span>Перевести сюди</span></button>;
        return <div className="bcs-roster-person" key={row.key}>
          {identity}
          <button className="bcs-data-icon-button" type="button" title="Редагувати" aria-label={`Редагувати ${name}`} onClick={() => onEdit(row)}><Pencil size={16} /></button>
          <button className="bcs-data-button" type="button" aria-label={`Перемістити ${name}`} onClick={() => onMove(row)}><ArrowRightLeft size={15} />Перемістити</button>
          <button className="bcs-data-button bcs-data-delete" type="button" aria-label={`Виключити ${name}`} onClick={() => onExclude(row)}>Виключити</button>
        </div>;
      })}
      <More count={shown.length - limit} onClick={() => setLimit(limit + 40)} />
    </div>
    <small>{adding && "Людина перейде сюди з попереднього підрозділу."} Зміни застосуються після збереження підрозділу.</small>
  </section>;
}
