import { useState } from "react";
import { Pencil, Plus, Search, Trash2, UserRoundPlus } from "lucide-react";
import { battalionNames } from "./battalion";
import { registeredAttachment } from "./bcsAttachments";
import type { EditorPersonnelRow } from "./bcsEditorData";
import { blockChoices, rosterBlockName } from "./BlockRoster";
import CustomSelect, { type CustomSelectOption } from "./CustomSelect";
import { EditorDialog } from "./EditorDialog";
import { rosterNameKey } from "./rosterIdentity";
import type { StructureBlock } from "./structure";

type UnitOption = CustomSelectOption<string>;
type Filter = "all" | "crew" | "block" | "missing";

function matches(row: EditorPersonnelRow, words: string[]) {
  const { block, person } = row;
  const text = rosterNameKey([person.fullName, person.attachedFrom, person.callsign, person.rank,
    person.position, rosterBlockName(block), person.location].join(" "));
  return words.every((word) => text.includes(word));
}

export function AttachmentAssignment({ blocks, unitOptions, unit, crew, onUnit, onCrew }: {
  blocks: StructureBlock[]; unitOptions: UnitOption[]; unit?: string; crew: string;
  onUnit: (unit: string) => void; onCrew: (crew: string) => void;
}) {
  const options = blockChoices(blocks.filter((b) => b.kind === "crew" && b.battalionUnit === unit));
  return <>
    {unitOptions.length > 0 && <div className="bcs-data-field"><span>Куди прикомандировано</span>
      <CustomSelect portal ariaLabel="Куди прикомандировано" value={unit ?? ""} options={unitOptions} onChange={onUnit} />
    </div>}
    <div className={unitOptions.length ? "bcs-data-field" : "bcs-data-field bcs-data-wide"}>
      <span>Офіційний склад екіпажу</span>
      <CustomSelect portal ariaLabel="Офіційний склад екіпажу" value={crew}
        options={[{ value: "", label: "Без екіпажу · Прикомандировані" }, ...options]} onChange={onCrew} />
    </div>
    <small className="bcs-data-form-note bcs-data-wide">{crew
      ? "У БЧС людина буде лише в екіпажі. Штатний підрозділ з’явиться в примітці."
      : "У БЧС людина потрапить до блоку «Прикомандировані»."}</small>
  </>;
}

function PersonPicker({ personnel, onClose, onChoose }: {
  personnel: EditorPersonnelRow[]; onClose: () => void; onChoose: (row: EditorPersonnelRow) => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(50);
  const words = rosterNameKey(query).split(" ");
  const options = personnel.filter((row) => row.person.fullName.trim() && !registeredAttachment(row) && matches(row, words));
  return <EditorDialog title="Обрати з особового складу" onClose={onClose} showSubmit={false} onSubmit={(event) => event.preventDefault()}>
    <section className="bcs-roster">
      <label className="bcs-data-field"><input type="search" aria-label="Пошук в особовому складі" value={query}
        placeholder="ПІБ, позивний або підрозділ" onChange={(event) => { setQuery(event.target.value); setLimit(50); }} /></label>
      <div className="bcs-roster-list">{options.slice(0, limit).map((row) => <button key={row.key} className="bcs-roster-choice"
        type="button" onClick={() => onChoose(row)}>
        <span><strong>{row.person.fullName}</strong><small>{[row.person.rank, rosterBlockName(row.block)].filter(Boolean).join(" · ")}</small></span>
        <span>Обрати</span>
      </button>)}
        {!options.length && <p>Немає інших людей за цим запитом.</p>}
        {options.length > limit && <button className="bcs-data-button" type="button" onClick={() => setLimit(limit + 50)}>Показати ще</button>}
      </div>
      <small>Зміниться наявна картка. Якщо людина вже в екіпажі, її місце збережеться.</small>
    </section>
  </EditorDialog>;
}

export default function BcsAttachmentsPanel({ rows, personnel, unitName, unitOptions, query, onQuery, onOpen, onExclude }: {
  rows: EditorPersonnelRow[]; personnel: EditorPersonnelRow[]; unitName?: string; unitOptions: UnitOption[];
  query: string; onQuery: (value: string) => void;
  onOpen: (row?: EditorPersonnelRow, unit?: string) => void; onExclude: (row: EditorPersonnelRow) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const [unit, setUnit] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [limit, setLimit] = useState(100);
  const words = rosterNameKey(query).split(" ");
  const selected = unitOptions.some((o) => o.value === unit) ? unit : "";
  const found = rows.filter((row) => (!selected || row.block.battalionUnit === selected) && matches(row, words));
  const crew = found.filter((row) => row.block.kind === "crew");
  const missing = found.filter((row) => !row.person.attachedFrom?.trim());
  const filters: [Filter, string, EditorPersonnelRow[]][] = [
    ["all", "Усі", found], ["crew", "В екіпажах", crew],
    ["block", "Без екіпажу", found.filter((row) => row.block.kind !== "crew")],
    ["missing", "Не вказано звідки", missing],
  ];
  const visible = filters.find(([key]) => key === filter)![2];
  return <section className="bcs-attachments" aria-label="Облік прикомандированих">
    <div className="bcs-data-toolbar">
      <label className="bcs-data-search"><Search size={17} aria-hidden="true" /><input type="search" aria-label="Пошук прикомандированих"
        placeholder="ПІБ, підрозділ, екіпаж…" value={query} onChange={(event) => { onQuery(event.target.value); setLimit(100); }} /></label>
      {unitOptions.length > 0 && <div className="bcs-data-filter"><CustomSelect portal ariaLabel="Підрозділ, що прийняв"
        options={[{ value: "", label: "Усі підрозділи" }, ...unitOptions]} value={selected}
        onChange={(value) => { setUnit(value); setLimit(100); }} /></div>}
      <div className="bcs-attachment-actions">
        <button className="bcs-data-button" type="button" onClick={() => setChoosing(true)}><UserRoundPlus size={16} />Обрати зі складу</button>
        <button className="bcs-data-button bcs-data-button-primary" type="button" onClick={() => onOpen(undefined, selected || undefined)}>
          <Plus size={17} />Додати прикомандированого
        </button>
      </div>
    </div>
    <div className="bcs-data-personnel-count">
      {filters.map(([key, label, matches]) => (key !== "missing" || matches.length > 0 || filter === "missing") &&
        <button key={key} type="button" className="bcs-service-filter" aria-pressed={filter === key}
          onClick={() => { setFilter(key); setLimit(100); }}>{label} · {matches.filter(({ person }) => !person.excludeFromCounts).length}</button>)}
    </div>
    {visible.length ? <div className="bcs-data-table-scroll"><table className="bcs-data-table bcs-attachment-table">
      <thead><tr>{["П.І.Б. та звання", "Звідки прикомандировано", "Куди прикомандировано", "Місце в БЧС", "Де знаходиться", "Дії"].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{visible.slice(0, limit).map((row) => {
        const { block, person } = row;
        const name = person.fullName || "Без ПІБ";
        return <tr key={row.key}>
          <td><button className="bcs-attachment-name" type="button" onClick={() => onOpen(row)}>{name}</button><small>{[person.rank, person.position, person.excludeFromCounts && "Не враховано в чисельності"].filter(Boolean).join(" · ")}</small></td>
          <td>{person.attachedFrom || <span className="bcs-data-incomplete">Не вказано</span>}</td>
          <td>{(block.battalionUnit && battalionNames.get(block.battalionUnit)) || unitName || "Поточний підрозділ"}
            {block.battalionDisabled && <small className="bcs-data-excluded">Поза БЧС</small>}</td>
          <td>{block.kind === "crew" ? <strong>Екіпаж «{block.name}»</strong> : block.name}</td>
          <td>{person.location || "—"}</td>
          <td><div className="bcs-data-row-actions">
            <button className="bcs-data-icon-button" type="button" aria-label={"Редагувати " + name} title="Змінити картку або екіпаж" onClick={() => onOpen(row)}><Pencil size={16} /></button>
            <button className="bcs-data-icon-button bcs-data-delete" type="button" aria-label={"Виключити з БЧС " + name} title="Виключити з БЧС" onClick={() => onExclude(row)}><Trash2 size={16} /></button>
          </div></td>
        </tr>;
      })}</tbody>
    </table>
      {visible.length > limit && <button type="button" className="bcs-data-button" onClick={() => setLimit(limit + 100)}>Показати ще</button>}
    </div> : <div className="bcs-attachment-empty">{rows.length ? "За цими умовами нікого не знайдено." :
      <><strong>Список прикомандированих порожній</strong>
        <p>Оберіть людину з особового складу або додайте нову. Вона з’явиться в блоці «Прикомандировані» або у вибраному екіпажі.</p></>}</div>}
    {choosing && <PersonPicker personnel={personnel} onClose={() => setChoosing(false)}
      onChoose={(row) => { setChoosing(false); onOpen(row, selected || undefined); }} />}
  </section>;
}
