import { useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from "lucide-react";
import type { BcsEditorData } from "./bcsEditorData";
import { BATTALION_UNITS } from "./battalion";
import { canMoveBattalionBlock, canMoveBattalionPerson, moveBattalionBlock, moveBattalionPerson } from "./battalionOrder";
import { defaultBlockName, orderedPersonSlots, personHasAnyData, personKey } from "./structure";
import { EditorDialog } from "./EditorDialog";
import CustomSelect from "./CustomSelect";

type Direction = 1 | -1;

function OrderArrows({ label, canMove, move }: {
  label: string; canMove: (delta: Direction) => boolean; move: (delta: Direction) => void;
}) {
  return <div className="battalion-order-arrows">
    <button type="button" aria-label={`Перемістити ${label} вгору`} title="Вгору" disabled={!canMove(-1)}
      onClick={() => move(-1)}><ArrowUp size={17} /></button>
    <button type="button" aria-label={`Перемістити ${label} вниз`} title="Вниз" disabled={!canMove(1)}
      onClick={() => move(1)}><ArrowDown size={17} /></button>
  </div>;
}

/** Stage all swaps locally. Cancel, Escape and closing never publish a partial move. */
export default function BattalionOrderDialog({ data, initialUnit, onSave, onCancel }: {
  data: BcsEditorData; initialUnit: string;
  onSave: (next: BcsEditorData, selected: string) => void; onCancel: () => void;
}) {
  const [original] = useState(data);
  const [pending, setPending] = useState(data);
  const [unit, setUnit] = useState(initialUnit);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const moved = useRef<HTMLDivElement>(null);
  const blocks = pending.blocks.filter((item) => item.battalionUnit === unit);
  const stale = original !== data;
  const changed = original !== pending;
  const options = BATTALION_UNITS.map(({ id, name }) => ({ value: id, label: name }));
  useLayoutEffect(() => {
    moved.current?.scrollIntoView?.({ block: "nearest" });
  }, [pending]);

  return <EditorDialog title="Порядок підрозділів і людей" className="battalion-order-dialog"
    onClose={onCancel} submitLabel="Зберегти порядок" submitDisabled={!changed || stale}
    onSubmit={(event) => { event.preventDefault(); if (changed && !stale) onSave(pending, unit); }}>
    <div className="battalion-order-top">
      <div className="bcs-data-field"><span>Основний підрозділ</span>
        <CustomSelect portal ariaLabel="Підрозділ для впорядкування" value={unit} options={options}
          onChange={(next) => { setUnit(next); setExpanded(null); setHighlight(null); setNotice(""); }} />
      </div>
      <p>Стрілки змінюють порядок блоків. У розгорнутому блоці можна міняти місцями людей з однаковим індексом посади або без індексу.</p>
      {stale && <p role="alert">Дані вже змінилися. Закрийте це вікно й відкрийте його знову.</p>}
      <span className="battalion-order-announcement" aria-live="polite">{notice}</span>
    </div>
    <div className="battalion-order-list" key={unit}>
      {blocks.map((block, ordinal) => {
        const open = expanded === block.id;
        const name = block.name.trim() || defaultBlockName(block.kind);
        const marker = "block-" + block.id;
        return <section key={block.id} className="battalion-order-item">
          <div className="battalion-order-row" ref={highlight === marker ? moved : undefined} data-moved={highlight === marker}>
            <button type="button" className="battalion-order-expand" aria-expanded={open}
              aria-label={`${open ? "Згорнути" : "Розгорнути"} ${name}`} onClick={() => setExpanded(open ? null : block.id)}>
              {open ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
              <span>{ordinal + 1}. {name}</span>
            </button>
            <OrderArrows label={`блок «${name}»`} canMove={(delta) => canMoveBattalionBlock(pending, block.id, delta, blocks)}
              move={(delta) => {
                setPending(moveBattalionBlock(pending, block.id, delta, blocks));
                setHighlight(marker);
                setNotice(`${name}. Місце ${ordinal + 1 + delta} з ${blocks.length}.`);
              }} />
          </div>
          {open && orderedPersonSlots(block, pending.peopleBySlot).map((index, row, order) => {
            const key = personKey(block.id, index);
            const person = pending.peopleBySlot[key];
            const used = person && personHasAnyData(person);
            const label = used ? person.fullName.trim() || `картка на місці ${row + 1}` : "Вільне місце";
            return <div key={key} className="battalion-order-row battalion-order-person" data-moved={highlight === key}
              ref={highlight === key ? moved : undefined}>
              <span className="battalion-order-index">{row + 1}</span>
              <span>{used ? [person.rank, label].filter(Boolean).join(" ") : <em>{label}</em>}</span>
              {used && <OrderArrows label={label} canMove={(delta) => canMoveBattalionPerson(pending, block.id, index, delta, order)}
                move={(delta) => {
                  setPending(moveBattalionPerson(pending, block.id, index, delta));
                  setHighlight(personKey(block.id, order[row + delta]));
                  setNotice(`${label}. Місце ${row + 1 + delta} з ${block.slots}.`);
                }} />}
            </div>;
          })}
        </section>;
      })}
    </div>
  </EditorDialog>;
}
