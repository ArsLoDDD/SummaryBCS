import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Building2, MapPin, Pencil, Plus, Search, Settings, Trash2, Users } from "lucide-react";
import { DEFAULT_BATTALION_HEADING } from "./bcsSettings";
import { DOCUMENT_REQUISITE_FIELDS, type DocumentRequisites } from "./documentRequisites";
import { BR_ACKNOWLEDGEMENTS_LIMIT, type BrAcknowledgement } from "./brFormModel";
import BrTextCatalogSettings from "./BrTextCatalogSettings";
import { EditorDialog as Modal } from "./EditorDialog";
import CustomSelect from "./CustomSelect";
import { CrewFlightFields } from "./CrewFlightFields";
import { crewFlightData, type CrewFlightData, type FlightPlanByBlock } from "./flightPlan";
import {
  addEditorPerson,
  createEditorPosition,
  editorPositionInBro,
  editorPersonnelRows,
  isEditorKsp,
  moveEditorPerson,
  removeEditorBlock,
  removeEditorPerson,
  removeEditorPosition,
  saveEditorPosition,
  setEditorPositionKind,
  setEditorBlockPosition,
  updateEditorBlock,
  updateEditorPerson,
  type BcsEditorData,
  type BcsPosition,
} from "./bcsEditorData";
import {
  ATTACHED_FROM_MAX_LENGTH,
  BLOCK_TYPES,
  CREW_STATUSES,
  LOCATIONS,
  RANKS,
  UAV_TYPES,
  defaultBlockName,
  emptyPerson,
  isRequiredManagementBlock,
  isSingletonBlockKind,
  missingRequiredPersonFields,
  normalizedSlots,
  personHasAnyData,
  quickBlockTypesForStructure,
  type BlockKind,
  type PersonInput,
  type StructureBlock,
  type StructureType,
} from "./structure";
import "./bcsData.css";

interface Props {
  activeTab?: BcsDataTab;
  onActiveTabChange?: (tab: BcsDataTab) => void;
  unitName?: string;
  onUnitNameChange?: (value: string) => void;
  battalionHeading?: string;
  onBattalionHeadingChange?: (value: string) => void;
  documentRequisites?: DocumentRequisites;
  onDocumentRequisitesChange?: (value: DocumentRequisites) => void;
  flightPlanByBlock?: FlightPlanByBlock;
  onFlightPlanChange?: (id: string, value: CrewFlightData) => void;
  data: BcsEditorData;
  commanderByBlock: Record<string, string>;
  onCommanderChange: (blockId: string, key: string) => void;
  structureType: StructureType;
  summary: {
    main: Array<[string, number]>;
    functional: Array<[string, number]>;
    locations: Array<[string, number]>;
  };
  onChange: (data: BcsEditorData) => void;
  onError: (message: string) => void;
  onAddBlock: (kind: BlockKind) => void;
}

export type BcsDataTab = "people" | "blocks" | "positions" | "settings";
type DocumentSettingsProps = Pick<Props, "unitName" | "onUnitNameChange" | "battalionHeading" | "onBattalionHeadingChange" | "documentRequisites" | "onDocumentRequisitesChange">;

export function BcsDocumentSettings({ unitName = "", onUnitNameChange, battalionHeading = DEFAULT_BATTALION_HEADING, onBattalionHeadingChange, documentRequisites = {}, onDocumentRequisitesChange }: DocumentSettingsProps) {
  const signers = documentRequisites.acknowledgementSigners ?? [];
  const changeSigners = (acknowledgementSigners: BrAcknowledgement[]) => onDocumentRequisitesChange?.({ ...documentRequisites, acknowledgementSigners });
  const updateSigner = (id: string, key: "position" | "rank" | "fullName", value: string) => {
    changeSigners(signers.map((signer) => signer.id === id ? { ...signer, [key]: value } : signer));
  };
  const fieldControl = (field: typeof DOCUMENT_REQUISITE_FIELDS[number]) => <label key={field.key} className={`bcs-data-field${field.key === "signerPosition" ? " bcs-data-wide" : ""}`}><span>{field.label}</span>{"multiline" in field && field.multiline
      ? <textarea aria-label={field.label} rows={2} maxLength={field.maxLength} value={documentRequisites[field.key] ?? ""} disabled={!onDocumentRequisitesChange} onChange={(event) => onDocumentRequisitesChange?.({ ...documentRequisites, [field.key]: event.target.value })} />
      : <input aria-label={field.label} maxLength={field.maxLength} placeholder={field.key === "signerFullName" ? "Ім’я ПРІЗВИЩЕ" : undefined} value={documentRequisites[field.key] ?? ""} disabled={!onDocumentRequisitesChange} onChange={(event) => onDocumentRequisitesChange?.({ ...documentRequisites, [field.key]: event.target.value })} />}</label>;
  return <section className="bcs-data-settings bcs-data-form-grid" aria-label="Спільні реквізити документів">
    <label className="bcs-data-field"><span>Коротка назва підрозділу</span><input aria-label="Коротка назва підрозділу" value={unitName} onChange={(event) => onUnitNameChange?.(event.target.value)} disabled={!onUnitNameChange} /></label>
    <label className="bcs-data-field"><span>Старший підрозділ у заголовку БЧС</span><input aria-label="Старший підрозділ у заголовку БЧС" maxLength={500} value={battalionHeading} onChange={(event) => onBattalionHeadingChange?.(event.target.value)} disabled={!onBattalionHeadingChange} /></label>
    {DOCUMENT_REQUISITE_FIELDS.filter(({ key }) => !key.startsWith("signer")).map(fieldControl)}
    <section className="bcs-data-acknowledgements bcs-data-wide" aria-label="Основний підписант БР і ПБД">
      <h3>Основний підписант БР і ПБД</h3>
      <p>Нові документи отримують ці дані автоматично. Щоб оновити підписанта у збереженій чернетці, натисніть «З параметрів» у цій чернетці.</p>
      <div className="bcs-data-form-grid">
        {DOCUMENT_REQUISITE_FIELDS.filter(({ key }) => key.startsWith("signer")).map(fieldControl)}
      </div>
    </section>
    <section className="bcs-data-acknowledgements bcs-data-wide" aria-label="Підписанти для ознайомлення">
      <header><h3>Підписанти для ознайомлення</h3><button className="crew-button" type="button" disabled={!onDocumentRequisitesChange || signers.length >= BR_ACKNOWLEDGEMENTS_LIMIT}
        onClick={() => { if (signers.length < BR_ACKNOWLEDGEMENTS_LIMIT && onDocumentRequisitesChange) changeSigners([...signers, { id: globalThis.crypto.randomUUID(), position: "", rank: "", fullName: "" }]); }}><Plus size={16} aria-hidden="true" />Додати підписанта</button></header>
      <p>Цих людей також можна обрати тимчасовими підписантами окремої БР або ПБД.</p>
      {signers.map((signer, index) => <div className="bcs-data-acknowledgement" key={signer.id}>
        <label className="bcs-data-field"><span>Посада</span><input aria-label={`Посада підписанта для ознайомлення ${index + 1}`} maxLength={500} value={signer.position} disabled={!onDocumentRequisitesChange} onChange={(event) => updateSigner(signer.id, "position", event.target.value)} /></label>
        <label className="bcs-data-field"><span>Звання</span><input aria-label={`Звання підписанта для ознайомлення ${index + 1}`} maxLength={100} value={signer.rank} disabled={!onDocumentRequisitesChange} onChange={(event) => updateSigner(signer.id, "rank", event.target.value)} /></label>
        <label className="bcs-data-field"><span>Ім’я та прізвище</span><input aria-label={`Ім’я та прізвище підписанта для ознайомлення ${index + 1}`} maxLength={500} value={signer.fullName} disabled={!onDocumentRequisitesChange} onChange={(event) => updateSigner(signer.id, "fullName", event.target.value)} /></label>
        <button className="crew-button icon danger" type="button" disabled={!onDocumentRequisitesChange} aria-label={`Видалити підписанта для ознайомлення ${index + 1}`} title="Видалити з налаштувань" onClick={() => changeSigners(signers.filter(({ id }) => id !== signer.id))}><Trash2 size={16} /></button>
      </div>)}
    </section>
  </section>;
}
interface PersonEditor {
  source: { blockId: string; index: number } | null;
  blockId: string;
  person: PersonInput;
}
interface BlockEditor {
  flight: CrewFlightData;
  block: StructureBlock;
  positionId: string;
  commanderKey: string;
}
interface Confirmation {
  title: string;
  text: string;
  confirm: () => boolean;
}

function kindLabel(kind: BlockKind): string {
  return BLOCK_TYPES.find((item) => item.value === kind)?.label ?? "Підрозділ";
}

function hasEditableBlockName(kind: BlockKind): boolean {
  return kind === "crew"
    || kind === "department"
    || kind === "informationDepartment"
    || kind === "independent"
    || kind === "custom";
}

function textMatches(query: string, ...values: string[]): boolean {
  const words = query.trim().toLocaleLowerCase("uk-UA").split(/\s+/u).filter(Boolean);
  const haystack = values.join(" ").toLocaleLowerCase("uk-UA");
  return words.every((word) => haystack.includes(word));
}

function valueOrDash(value: string): ReactNode {
  return value.trim() || <span className="bcs-data-empty">—</span>;
}

function Status({ value }: { value: string }) {
  const modifier = value === "Працюючий" ? "working" : value === "Формується" ? "forming" : "inactive";
  return value ? <span className={`bcs-data-status bcs-data-status-${modifier}`}>{value}</span> : <span className="bcs-data-empty">—</span>;
}


function NumberField({ label, value, onChange, min = 0 }: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
}) {
  return <label className="bcs-data-field"><span>{label}</span><input type="text" inputMode="numeric" pattern="[0-9]*" value={value} onChange={(event) => {
    const digits = event.target.value.replace(/\D/g, "");
    onChange(Math.min(2_000, Math.max(min, digits ? Number(digits) : min)));
  }} /></label>;
}

function SummaryTable({ title, rows }: { title: string; rows: Array<[string, number]> }) {
  return <section className="bcs-data-summary-card"><h3>{title}</h3><table><tbody>{rows.map(([label, count]) => <tr key={label}><th scope="row">{label}</th><td>{count}</td></tr>)}</tbody></table></section>;
}

/** The position card is the canonical editor for facts reused by reports. */
export function BcsPositionFields({ value, onChange }: { value: BcsPosition; onChange: (position: BcsPosition) => void }) {
  return <div className="bcs-data-form-grid">
    <label className="bcs-data-field"><span>Тип</span><CustomSelect portal ariaLabel="Тип позиції" value={isEditorKsp(value) ? "ksp" : "position"} options={[{ value: "position", label: "Позиція" }, { value: "ksp", label: "КСП" }]} onChange={(type) => onChange(setEditorPositionKind(value, type === "ksp"))} /></label>
    <label className="bcs-data-field"><span>Назва позиції</span><input aria-label="Назва позиції" value={value.name} onChange={(event) => onChange({ ...value, name: event.target.value })} /></label>
    <label className="bcs-data-field"><span>БРО</span><input aria-label="БРО позиції" value={value.bro} onChange={(event) => onChange({ ...value, bro: event.target.value })} /></label>
    <label className="bcs-data-field"><span>Сектор роботи</span><input aria-label="Сектор роботи позиції" value={value.workSector} onChange={(event) => onChange({ ...value, workSector: event.target.value })} /></label>
    <label className="bcs-data-field"><span>Координати MGRS</span><input aria-label="Координати позиції MGRS" value={value.mgrs ?? ""} onChange={(event) => onChange({ ...value, mgrs: event.target.value })} /></label>
    <label className="bcs-data-field"><span>Населений пункт / район</span><input aria-label="Населений пункт або район позиції" value={value.locality ?? ""} onChange={(event) => onChange({ ...value, locality: event.target.value })} /></label>
    <label className="bcs-data-field bcs-data-wide"><span>Розташування / околиці</span><input aria-label="Розташування або околиці позиції" value={value.outskirts ?? ""} onChange={(event) => onChange({ ...value, outskirts: event.target.value })} /></label>
    <label className="bcs-data-field bcs-data-wide bcs-data-position-bro-check"><input aria-label="Позиція в БРО" type="checkbox" checked={editorPositionInBro(value)} onChange={(event) => onChange({ ...value, inBro: event.target.checked })} /><span>В БРО</span></label>
    {editorPositionInBro(value) && <>
      <label className="bcs-data-field"><span>Формулювання меж БРО</span><CustomSelect portal ariaLabel="Формулювання меж БРО" value={value.broScope ?? "bro"} options={[{ value: "bro", label: "В межах БРО підрозділу" }, { value: "broStrip", label: "В межах смуги БРО" }]} onChange={(broScope) => onChange({ ...value, broScope })} /></label>
      <label className="bcs-data-field"><span>Підрозділ БРО</span><input aria-label="Підрозділ БРО позиції" placeholder="Наприклад: 2 БТГр 999 обр ТрО" value={value.broUnit ?? ""} onChange={(event) => onChange({ ...value, broUnit: event.target.value, broScope: value.broScope ?? "bro" })} /></label>
      <label className="bcs-data-field"><span>Підрозділ смуги відповідальності (за наявності)</span><input aria-label="Підрозділ смуги відповідальності" placeholder="Наприклад: 770 обр ТрО" value={value.responsibilityUnit ?? ""} onChange={(event) => onChange({ ...value, responsibilityUnit: event.target.value })} /></label>
      <label className="bcs-data-field"><span>Підрозділ оперативної взаємодії</span><input aria-label="Підрозділ оперативної взаємодії" placeholder="Наприклад: 999 обр ТрО" value={value.interactionUnit ?? ""} onChange={(event) => onChange({ ...value, interactionUnit: event.target.value })} /></label>
      <p className="bcs-data-form-note bcs-data-wide">Це окремі реквізити: назва сектору роботи не підміняє підрозділ БРО чи оперативної взаємодії. Вони використовуються в пункті 2.2 ПБД.</p>
    </>}
    {isEditorKsp(value) && value.inBro === undefined && <p className="bcs-data-form-note bcs-data-wide">КСП за замовчуванням входить у БРО. За потреби цю позначку можна зняти.</p>}
  </div>;
}

export default function BcsDataPanel({ data, commanderByBlock, onCommanderChange, structureType, summary, onChange, onError, onAddBlock, flightPlanByBlock = {}, onFlightPlanChange, unitName, onUnitNameChange, battalionHeading = DEFAULT_BATTALION_HEADING, onBattalionHeadingChange, documentRequisites, onDocumentRequisitesChange, activeTab, onActiveTabChange }: Props) {
  const [localTab, setLocalTab] = useState<BcsDataTab>("people");
  const tab = activeTab ?? localTab;
  const [query, setQuery] = useState("");
  const [blockFilter, setBlockFilter] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [locationFilter, setLocationFilter] = useState("");
  const [addKind, setAddKind] = useState<BlockKind>("crew");
  const [personEditor, setPersonEditor] = useState<PersonEditor | null>(null);
  const [blockEditor, setBlockEditor] = useState<BlockEditor | null>(null);
  const [positionEditor, setPositionEditor] = useState<BcsPosition | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const personnel = useMemo(() => editorPersonnelRows(data), [data]);
  const positionsById = useMemo(() => new Map(data.positions.map((position) => [position.id, position])), [data.positions]);
  const sectorOptions = [{ value: "", label: "Не вказано" }, ...Array.from(new Set([
    ...data.positions.map((position) => position.workSector.trim()),
    ...data.blocks.map((block) => block.workSector.trim()),
  ].filter(Boolean))).sort((a, b) => a.localeCompare(b, "uk")).map((value) => ({ value, label: value }))];
  const blockOptions = data.blocks.map((block) => ({ value: block.id, label: block.name || kindLabel(block.kind) }));
  const filledPersonnel = personnel.filter(({ person }) => missingRequiredPersonFields(person).length === 0).length;
  const visiblePeople = personnel.filter(({ block, person }) =>
    (!blockFilter || block.id === blockFilter)
    && (!locationFilter || person.location === locationFilter)
    && textMatches(query, block.name, person.rank, person.fullName, person.position, person.duties, person.location, person.note, block.positionName, person.callsign ?? "", person.phone ?? "", person.attachedFrom ?? ""),
  );
  const visibleBlocks = data.blocks.filter((block) =>
    (!kindFilter || block.kind === kindFilter)
    && textMatches(query, block.name, kindLabel(block.kind), block.positionName, block.uavName, block.uavType, block.status),
  );
  const visiblePositions = data.positions.filter((position) => textMatches(query, position.name, position.bro, position.workSector, position.mgrs ?? "", position.locality ?? "", position.outskirts ?? "", isEditorKsp(position) ? "КСП" : "Позиція"));
  const quickKinds = quickBlockTypesForStructure(structureType).map((item) => ({
    value: item.value,
    label: item.label,
    disabled: isSingletonBlockKind(item.value) && data.blocks.some((block) => block.kind === item.value),
  }));
  const positionLinks = (id: string) => data.blocks.filter((block) => data.positionByBlock[block.id] === id);

  function apply(action: () => BcsEditorData): boolean {
    try {
      onChange(action());
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : typeof error === "string" ? error : "Не вдалося зберегти зміни.");
      return false;
    }
  }

  function savePerson(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!personEditor) return;
    const editor = personEditor;
    if (!data.blocks.some((block) => block.id === editor.blockId)) { onError("Оберіть підрозділ для військовослужбовця."); return; }
    const saved = apply(() => {
      const person = editor.person;
      if (editor.source) {
        let next = updateEditorPerson(data, editor.source.blockId, editor.source.index, person);
        if (editor.source.blockId !== editor.blockId) next = moveEditorPerson(next, editor.source.blockId, editor.source.index, editor.blockId);
        return next;
      }
      const block = data.blocks.find((candidate) => candidate.id === editor.blockId)!;
      const emptyRow = personnel.find((row) => row.block.id === editor.blockId && !personHasAnyData(row.person));
      const index = emptyRow?.index ?? normalizedSlots(block.slots);
      return updateEditorPerson(addEditorPerson(data, editor.blockId), editor.blockId, index, person);
    });
    if (saved) setPersonEditor(null);
  }

  function saveBlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!blockEditor) return;
    const { block, positionId } = blockEditor;
    const original = data.blocks.find((candidate) => candidate.id === block.id);
    if (!original) { onError("Підрозділ уже видалено."); return; }
    const nextBlock = {
      ...block,
      name: hasEditableBlockName(block.kind)
        ? block.name
        : original.kind === block.kind ? original.name : defaultBlockName(block.kind),
    };
    if (!nextBlock.name.trim()) { onError("Вкажіть назву підрозділу."); return; }
    if (original.kind !== block.kind) {
      if (isRequiredManagementBlock(structureType, original.kind) || isRequiredManagementBlock(structureType, block.kind)) { onError("Тип обов’язкового управління змінити не можна."); return; }
      if (structureType === "platoon" && block.kind === "companyManagement") { onError("У взводі немає управління роти."); return; }
      if (isSingletonBlockKind(block.kind) && data.blocks.some((candidate) => candidate.id !== block.id && candidate.kind === block.kind)) { onError("Такий підрозділ уже є у структурі."); return; }
    }
    if (apply(() => updateEditorBlock(setEditorBlockPosition(data, block.id, positionId || null), block.id, nextBlock))) {
      onCommanderChange(block.id, block.kind === "crew" ? blockEditor.commanderKey : "");
      if (block.kind === "crew") onFlightPlanChange?.(block.id, blockEditor.flight);
      setBlockEditor(null);
    }
  }

  function openBlockEditor(block: StructureBlock) {
    setBlockEditor({
      flight: crewFlightData(flightPlanByBlock[block.id], block.status === "Працюючий"),
      block: { ...block },
      positionId: data.positionByBlock[block.id] ?? "",
      commanderKey: commanderByBlock[block.id] ?? "",
    });
  }

  function savePosition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!positionEditor) return;
    if (!positionEditor.name.trim()) { onError("Вкажіть назву позиції."); return; }
    if (apply(() => saveEditorPosition(data, positionEditor))) setPositionEditor(null);
  }

  function changeTab(next: BcsDataTab) {
    setLocalTab(next);
    onActiveTabChange?.(next);
    setQuery("");
  }

  const visibleCount = tab === "people" ? visiblePeople.length : tab === "blocks" ? visibleBlocks.length : visiblePositions.length;
  const totalCount = tab === "people" ? personnel.length : tab === "blocks" ? data.blocks.length : data.positions.length;
  const selectedPersonBlock = personEditor ? data.blocks.find((block) => block.id === personEditor.blockId) : undefined;
  const commanderOptions = blockEditor ? personnel
    .filter((row) => row.block.id === blockEditor.block.id && /[^\s\u0085]/u.test(row.person.fullName))
    .map((row) => ({ value: row.key, label: [row.person.fullName, row.person.rank].filter(Boolean).join(" · ") })) : [];
  const commanderUnavailable = Boolean(blockEditor?.commanderKey
    && !commanderOptions.some((option) => option.value === blockEditor.commanderKey));

  return <section className="bcs-data-panel" aria-label="Дані БЧС">
    <nav className="bcs-data-tabs" aria-label="Розділи даних">
      {([
        ["people", "Особовий склад", Users, personnel.length],
        ["blocks", "Підрозділи", Building2, data.blocks.length],
        ["positions", "Позиції", MapPin, data.positions.length],
      ] as const).map(([value, label, Icon, count]) => <button key={value} type="button" className={tab === value ? "active" : ""} aria-current={tab === value ? "page" : undefined} onClick={() => changeTab(value)}><Icon size={17} aria-hidden="true" /><span>{label}</span><span className="bcs-data-tab-count">{count}</span></button>)}
      <button type="button" className={tab === "settings" ? "active" : ""} aria-current={tab === "settings" ? "page" : undefined} onClick={() => changeTab("settings")}><Settings size={17} aria-hidden="true" /><span>Параметри</span></button>
    </nav>

    {tab === "settings" && <><BcsDocumentSettings unitName={unitName} onUnitNameChange={onUnitNameChange} battalionHeading={battalionHeading} onBattalionHeadingChange={onBattalionHeadingChange} documentRequisites={documentRequisites} onDocumentRequisitesChange={onDocumentRequisitesChange} /><BrTextCatalogSettings /></>}

    {tab !== "settings" && <div className="bcs-data-toolbar">
      <label className="bcs-data-search"><Search size={17} aria-hidden="true" /><input aria-label="Пошук у даних БЧС" placeholder={tab === "people" ? "ПІБ, підрозділ, посада…" : tab === "blocks" ? "Назва, тип, позиція…" : "Позиція, БРО, сектор…"} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {tab === "people" && <>
        <div className="bcs-data-filter"><CustomSelect portal ariaLabel="Фільтр за підрозділом" value={blockFilter} options={[{ value: "", label: "Усі підрозділи" }, ...blockOptions]} onChange={setBlockFilter} /></div>
        <div className="bcs-data-filter"><CustomSelect portal ariaLabel="Фільтр за місцем перебування" value={locationFilter} options={[{ value: "", label: "Усі місця" }, ...LOCATIONS.map((value) => ({ value, label: value }))]} onChange={setLocationFilter} /></div>
      </>}
      {tab === "blocks" && <div className="bcs-data-filter"><CustomSelect portal ariaLabel="Фільтр за типом підрозділу" value={kindFilter} options={[{ value: "", label: "Усі типи" }, ...BLOCK_TYPES.map((item) => ({ value: item.value, label: item.label }))]} onChange={setKindFilter} /></div>}
      <span className="bcs-data-result-count">{visibleCount === totalCount ? `${totalCount} записів` : `${visibleCount} з ${totalCount}`}</span>
      {tab === "people" && <button type="button" className="bcs-data-button bcs-data-button-primary" disabled={!data.blocks.length} onClick={() => setPersonEditor({ source: null, blockId: blockFilter || data.blocks[0]?.id || "", person: emptyPerson(blockFilter || data.blocks[0]?.id || "") })}><Plus size={17} />Додати людину</button>}
      {tab === "blocks" && <div className="bcs-data-add-block"><CustomSelect portal ariaLabel="Тип нового підрозділу" value={addKind} options={quickKinds} onChange={setAddKind} /><button type="button" className="bcs-data-button bcs-data-button-primary" disabled={quickKinds.find((item) => item.value === addKind)?.disabled ?? true} onClick={() => onAddBlock(addKind)}><Plus size={17} />Додати</button></div>}
      {tab === "positions" && <button type="button" className="bcs-data-button bcs-data-button-primary" onClick={() => setPositionEditor(createEditorPosition())}><Plus size={17} />Додати позицію</button>}
    </div>}

    {tab === "people" && <>
      <div className="bcs-data-personnel-count"><span>Заповнено: <strong>{filledPersonnel}</strong> з {personnel.length}</span>{filledPersonnel < personnel.length && <span className="bcs-data-incomplete">Потрібно доповнити: {personnel.length - filledPersonnel}</span>}</div>
      <div className="bcs-data-table-scroll"><table className="bcs-data-table bcs-data-people-table"><thead><tr><th scope="col">№</th><th scope="col">Підрозділ</th><th scope="col">Звання</th><th scope="col">П.І.Б.</th><th scope="col">Посада по штату</th><th scope="col">Обов’язки</th><th scope="col">Де знаходиться</th><th scope="col">Позиція</th><th scope="col">Примітка</th><th scope="col">Дії</th></tr></thead><tbody>
        {visiblePeople.map(({ key, block, index, person }, rowIndex) => {
          const missing = missingRequiredPersonFields(person);
          return <tr key={key} className={missing.length ? "bcs-data-row-incomplete" : ""}><td>{rowIndex + 1}</td><td>{block.name}<small>{kindLabel(block.kind)}</small>{person.attachedFrom && <small>Штатний підрозділ · {person.attachedFrom}</small>}</td><td>{valueOrDash(person.rank)}</td><td>{person.fullName.trim() || <span className="bcs-data-empty">Не заповнено</span>}{missing.length > 0 && <small className="bcs-data-incomplete" title={`Для експорту заповніть: ${missing.join(", ")}`}>Не заповнено: {missing.join(", ")}</small>}</td><td>{valueOrDash(person.position)}</td><td>{valueOrDash(person.duties)}</td><td>{valueOrDash(person.location)}</td><td>{valueOrDash(block.positionName)}</td><td>{valueOrDash(person.note)}</td><td><div className="bcs-data-row-actions"><button type="button" className="bcs-data-icon-button" aria-label={`Редагувати ${person.fullName || `місце ${index + 1} у ${block.name}`}`} onClick={() => setPersonEditor({ source: { blockId: block.id, index }, blockId: block.id, person: { ...person } })}><Pencil size={17} /></button><button type="button" className="bcs-data-icon-button bcs-data-delete" aria-label={`Видалити місце ${index + 1} у ${block.name}`} onClick={() => setConfirmation({ title: "Видалити місце?", text: `${person.fullName || "Порожнє місце"} буде видалено з підрозділу «${block.name}». ${block.slots > 1 ? "Кількість в/с у цьому підрозділі зменшиться на один." : "У підрозділі залишиться одне порожнє місце."}`, confirm: () => apply(() => removeEditorPerson(data, block.id, index)) })}><Trash2 size={17} /></button></div></td></tr>;
        })}
        {visiblePeople.length === 0 && <tr><td colSpan={10} className="bcs-data-no-results">{personnel.length ? "Нічого не знайдено" : "Додайте підрозділ або людину"}</td></tr>}
      </tbody></table></div>
      <div className="bcs-data-summary"><SummaryTable title="БЧС підрозділу" rows={summary.main} /><SummaryTable title="БЧС по функціоналу" rows={summary.functional} /><SummaryTable title="Де знаходиться" rows={summary.locations} /></div>
    </>}

    {tab === "blocks" && <div className="bcs-data-table-scroll"><table className="bcs-data-table bcs-data-blocks-table"><thead><tr><th scope="col">Тип підрозділу</th><th scope="col">Назва</th><th scope="col">Назва БпАК</th><th scope="col">Тип БпАК</th><th scope="col">Статус екіпажу</th><th scope="col">Фактично в/с в екіпажі</th><th scope="col">Кількість в/с</th><th scope="col">Позиція</th><th scope="col">Дії</th></tr></thead><tbody>
      {visibleBlocks.map((block) => {
        const people = personnel.filter((row) => row.block.id === block.id);
        const completed = people.filter((row) => missingRequiredPersonFields(row.person).length === 0).length;
        const required = isRequiredManagementBlock(structureType, block.kind);
        return <tr key={block.id}><td>{kindLabel(block.kind)}</td><td>{block.name}{required && <small>Обов’язковий підрозділ</small>}{block.kind === "crew" && commanderByBlock[block.id] && <small>Командир: {data.peopleBySlot[commanderByBlock[block.id]]?.fullName || "—"}</small>}</td><td>{block.kind === "crew" ? valueOrDash(block.uavName) : "—"}</td><td>{block.kind === "crew" ? valueOrDash(block.uavType) : "—"}</td><td>{block.kind === "crew" ? <Status value={block.status} /> : "—"}</td><td>{block.kind === "crew" ? block.crewActual : "—"}</td><td><strong>{normalizedSlots(block.slots)}</strong><small>Заповнено: {completed}</small></td><td>{valueOrDash(positionsById.get(data.positionByBlock[block.id])?.name ?? block.positionName)}</td><td><div className="bcs-data-row-actions"><button type="button" className="bcs-data-icon-button" aria-label={`Редагувати ${block.name}`} onClick={() => openBlockEditor(block)}><Pencil size={17} /></button><button type="button" className="bcs-data-icon-button bcs-data-delete" disabled={required} title={required ? "Обов’язкове управління не можна видалити" : "Видалити підрозділ"} aria-label={`Видалити ${block.name}`} onClick={() => setConfirmation({ title: "Видалити підрозділ?", text: `Підрозділ «${block.name}» і всі його місця (${people.length}) буде видалено.`, confirm: () => apply(() => removeEditorBlock(data, block.id)) })}><Trash2 size={17} /></button></div></td></tr>;
      })}
      {visibleBlocks.length === 0 && <tr><td colSpan={9} className="bcs-data-no-results">{data.blocks.length ? "Нічого не знайдено" : "Додайте підрозділ"}</td></tr>}
    </tbody></table></div>}

    {tab === "positions" && <div className="bcs-data-table-scroll"><table className="bcs-data-table bcs-data-positions-table"><thead><tr><th scope="col">Назва позиції</th><th scope="col">БРО</th><th scope="col">Сектор роботи</th><th scope="col">Місце / координати</th><th scope="col">В БРО</th><th scope="col">Пов’язані підрозділи</th><th scope="col">Дії</th></tr></thead><tbody>
      {visiblePositions.map((position) => {
        const linked = positionLinks(position.id);
        return <tr key={position.id}><td>{valueOrDash(position.name)}{isEditorKsp(position) && <small>КСП</small>}</td><td>{valueOrDash(position.bro)}</td><td>{valueOrDash(position.workSector)}</td><td>{valueOrDash(position.locality ?? "")}<small>{position.mgrs || "Координати не вказано"}</small></td><td>{editorPositionInBro(position) ? "Так" : "Ні"}</td><td>{linked.length ? <>{linked.map((block) => block.name).join(", ")}<small>Підрозділів: {linked.length}</small></> : <span className="bcs-data-empty">Без підрозділів</span>}</td><td><div className="bcs-data-row-actions"><button type="button" className="bcs-data-icon-button" aria-label={`Редагувати позицію ${position.name}`} onClick={() => setPositionEditor({ ...position })}><Pencil size={17} /></button><button type="button" className="bcs-data-icon-button bcs-data-delete" aria-label={`Видалити позицію ${position.name}`} onClick={() => setConfirmation({ title: "Видалити позицію?", text: `Позицію «${position.name || "Без назви"}» буде видалено.${linked.length ? ` Зв’язок із підрозділами (${linked.length}) буде знято. Підрозділи та люди залишаться.` : ""}`, confirm: () => apply(() => removeEditorPosition(data, position.id)) })}><Trash2 size={17} /></button></div></td></tr>;
      })}
      {visiblePositions.length === 0 && <tr><td colSpan={7} className="bcs-data-no-results">{data.positions.length ? "Нічого не знайдено" : "Додайте позицію. Пов’язати її з підрозділом можна під час редагування підрозділу."}</td></tr>}
    </tbody></table></div>}

    {personEditor && <Modal title={personEditor.source ? "Військовослужбовець" : "Додати військовослужбовця"} onClose={() => setPersonEditor(null)} onSubmit={savePerson}>
      <div className="bcs-data-form-grid">
        <label className="bcs-data-field bcs-data-wide"><span>Підрозділ</span><CustomSelect portal ariaLabel="Підрозділ військовослужбовця" value={personEditor.blockId} options={blockOptions} onChange={(blockId) => setPersonEditor({ ...personEditor, blockId })} /></label>
        <label className="bcs-data-field bcs-data-wide">
          <span>Звідки прикомандировано</span>
          <input value={personEditor.person.attachedFrom ?? ""} maxLength={ATTACHED_FROM_MAX_LENGTH}
            placeholder="Назва роти або батальйону"
            onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, attachedFrom: event.target.value } })} />
          <small>Для штатного особового складу залиште поле порожнім.</small>
        </label>
        <label className="bcs-data-field"><span>Військове звання</span><CustomSelect portal ariaLabel="Військове звання" value={personEditor.person.rank} options={[{ value: "", label: "Не вказано" }, ...Array.from(new Set([...RANKS, ...(personEditor.person.rank ? [personEditor.person.rank] : [])])).map((value) => ({ value, label: value }))]} onChange={(rank) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, rank } })} /></label>
        <label className="bcs-data-field"><span>П.І.Б.</span><input value={personEditor.person.fullName} onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, fullName: event.target.value } })} /></label>
        <label className="bcs-data-field"><span>Позивний</span><input value={personEditor.person.callsign ?? ""} onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, callsign: event.target.value } })} /></label>
        <label className="bcs-data-field"><span>Телефон</span><input type="tel" value={personEditor.person.phone ?? ""} onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, phone: event.target.value } })} /></label>
        <label className="bcs-data-field"><span>Посада по штату</span><input value={personEditor.person.position} onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, position: event.target.value } })} /></label>
        <label className="bcs-data-field"><span>Де знаходиться</span><CustomSelect portal ariaLabel="Де знаходиться військовослужбовець" value={personEditor.person.location} options={[{ value: "", label: "Не вказано" }, ...Array.from(new Set([...LOCATIONS, ...(personEditor.person.location ? [personEditor.person.location] : [])])).map((value) => ({ value, label: value }))]} onChange={(location) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, location } })} /></label>
        <label className="bcs-data-field bcs-data-wide"><span>Функціональні обов’язки</span><textarea rows={2} value={personEditor.person.duties} onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, duties: event.target.value } })} /></label>
        <label className="bcs-data-field bcs-data-wide"><span>Примітка</span><textarea rows={2} value={personEditor.person.note} onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, note: event.target.value } })} /></label>
      </div>
      {selectedPersonBlock?.positionName && <p className="bcs-data-form-note">Позиція підрозділу: <strong>{selectedPersonBlock.positionName}</strong></p>}
      <p className="bcs-data-form-note">Для експорту потрібні звання, П.І.Б. та «Де знаходиться».</p>
    </Modal>}

    {blockEditor && <Modal title="Підрозділ" onClose={() => setBlockEditor(null)} onSubmit={saveBlock}>
      <div className="bcs-data-form-grid">
        <label className="bcs-data-field"><span>Тип підрозділу</span><CustomSelect portal ariaLabel="Тип підрозділу" value={blockEditor.block.kind} disabled={isRequiredManagementBlock(structureType, data.blocks.find((block) => block.id === blockEditor.block.id)?.kind ?? blockEditor.block.kind)} options={BLOCK_TYPES.filter((item) => item.value !== "independent" || item.value === blockEditor.block.kind).filter((item) => structureType !== "platoon" || item.value !== "companyManagement").map((item) => ({ value: item.value, label: item.label, disabled: item.value !== blockEditor.block.kind && (isRequiredManagementBlock(structureType, item.value) || (isSingletonBlockKind(item.value) && data.blocks.some((block) => block.id !== blockEditor.block.id && block.kind === item.value))) }))} onChange={(kind) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, kind, name: defaultBlockName(kind), status: kind === "crew" ? (blockEditor.block.status || CREW_STATUSES[0]) : "", uavType: kind === "crew" ? (blockEditor.block.uavType || UAV_TYPES[0]) : "", uavName: kind === "crew" ? blockEditor.block.uavName : "", crewActual: kind === "crew" ? blockEditor.block.kind === "crew" ? blockEditor.block.crewActual : normalizedSlots(blockEditor.block.slots) : 0 } })} /></label>
        <label className="bcs-data-field"><span>{!hasEditableBlockName(blockEditor.block.kind) ? "Назва підрозділу (за типом)" : blockEditor.block.kind === "crew" ? "Назва екіпажу" : "Назва підрозділу"}</span><input readOnly={!hasEditableBlockName(blockEditor.block.kind)} value={blockEditor.block.name} onChange={(event) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, name: event.target.value } })} /></label>
        <NumberField label="Кількість в/с (місць)" min={1} value={blockEditor.block.slots} onChange={(slots) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, slots } })} />
        <label className="bcs-data-field"><span>Позиція</span><CustomSelect portal ariaLabel="Позиція підрозділу" value={blockEditor.positionId} options={[{ value: "", label: "Без позиції" }, ...data.positions.map((position) => ({ value: position.id, label: [position.name || "Без назви", position.bro].filter(Boolean).join(" · ") }))]} onChange={(positionId) => { const position = positionsById.get(positionId); setBlockEditor({ ...blockEditor, positionId, block: { ...blockEditor.block, positionName: position?.name ?? "", bro: position?.bro ?? "", workSector: position?.workSector ?? "" } }); }} /></label>
        {blockEditor.block.kind === "crew" && <>
          <label className="bcs-data-field"><span>Назва БпАК</span><input value={blockEditor.block.uavName} onChange={(event) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, uavName: event.target.value } })} /></label>
          <label className="bcs-data-field"><span>Функціональний тип (БЧС)</span><CustomSelect portal ariaLabel="Тип БпАК екіпажу" value={blockEditor.block.uavType} options={Array.from(new Set([...UAV_TYPES, ...(blockEditor.block.uavType ? [blockEditor.block.uavType] : [])])).map((value) => ({ value, label: value }))} onChange={(uavType) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, uavType } })} /></label>
          <label className="bcs-data-field"><span>Статус екіпажу</span><CustomSelect portal ariaLabel="Статус екіпажу" value={blockEditor.block.status} options={Array.from(new Set([...CREW_STATUSES, ...(blockEditor.block.status ? [blockEditor.block.status] : [])])).map((value) => ({ value, label: value }))} onChange={(status) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, status } })} /></label>
          <NumberField label="Фактично в/с в екіпажі" value={blockEditor.block.crewActual} onChange={(crewActual) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, crewActual } })} />
          <label className="bcs-data-field bcs-data-wide"><span>Командир екіпажу</span><CustomSelect portal
            ariaLabel="Командир екіпажу" value={blockEditor.commanderKey}
            disabled={!commanderOptions.length && !blockEditor.commanderKey}
            options={[{ value: "", label: "Не обрано" }, ...commanderOptions,
              ...(commanderUnavailable ? [{ value: blockEditor.commanderKey, label: "Попередній вибір недоступний", disabled: true }] : [])]}
            onChange={(commanderKey) => setBlockEditor({ ...blockEditor, commanderKey })} /></label>
        </>}
      </div>
      <p className="bcs-data-form-note">Кількість в/с визначає кількість рядків людей у БЧС.{blockEditor.block.kind === "crew" && " Фактична кількість в екіпажі задається окремо."}</p>
      {blockEditor.block.kind === "crew" && <CrewFlightFields value={blockEditor.flight} aircraftName={blockEditor.block.uavName} sectorOptions={sectorOptions} sectorValue={blockEditor.block.workSector} onSectorChange={(workSector) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, workSector } })} onChange={(flight) => setBlockEditor({ ...blockEditor, flight })} />}
      {!data.positions.length && <p className="bcs-data-form-note">Позиції додаються в розділі «Позиції».</p>}
      {blockEditor.positionId && positionsById.get(blockEditor.positionId) && <p className="bcs-data-form-note">БРО: {blockEditor.block.bro || "—"}. Сектор роботи: {blockEditor.block.workSector || "—"}.</p>}
    </Modal>}

    {positionEditor && <Modal className="bcs-data-position-dialog" title={data.positions.some((position) => position.id === positionEditor.id) ? "Позиція" : "Додати позицію"} onClose={() => setPositionEditor(null)} onSubmit={savePosition}>
      <BcsPositionFields value={positionEditor} onChange={setPositionEditor} />
      {positionLinks(positionEditor.id).length > 0 && <p className="bcs-data-form-note">Зміни з’являться у всіх пов’язаних підрозділах: {positionLinks(positionEditor.id).map((block) => block.name).join(", ")}.</p>}
    </Modal>}

    {confirmation && <Modal title={confirmation.title} onClose={() => setConfirmation(null)} submitLabel="Видалити" destructive onSubmit={(event) => { event.preventDefault(); if (confirmation.confirm()) setConfirmation(null); }}><p className="bcs-data-confirmation-text">{confirmation.text}</p></Modal>}
  </section>;
}
