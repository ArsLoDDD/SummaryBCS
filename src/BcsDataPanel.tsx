import { useEffect, useMemo, useState, type FormEvent, type MutableRefObject, type ReactNode } from "react";
import { ArrowRightLeft, Building2, ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, House, MapPin, Pencil, Plus, Search, Settings, Trash2, UserRoundPlus, Users } from "lucide-react";
import { DEFAULT_BATTALION_HEADING } from "./bcsSettings";
import { DOCUMENT_REQUISITE_FIELDS, type DocumentRequisites } from "./documentRequisites";
import { BR_ACKNOWLEDGEMENTS_LIMIT, type BrAcknowledgement } from "./brFormModel";
import BrTextCatalogSettings from "./BrTextCatalogSettings";
import { PersonServiceFields } from "./PersonServiceFields";
import { saveServiceCard, serviceDayStatus } from "./serviceHistory";
import { displayCrewDate } from "./crewRegister";
import { EditorDialog as Modal } from "./EditorDialog";
import CustomSelect from "./CustomSelect";
import { CrewFlightFields } from "./CrewFlightFields";
import { crewFlightData, type CrewFlightData, type FlightPlanByBlock } from "./flightPlan";
import {
  assignEditorPerson,
  clearEditorSlot,
  createEditorPosition,
  editorPositionInBro,
  editorPersonnelRows,
  isEditorKsp,
  removeEditorBlock,
  removeEditorPerson,
  removeEditorPosition,
  saveEditorPosition,
  setEditorPositionKind,
  setEditorBlockPosition,
  updateEditorBlock,
  type BcsEditorData,
  type BcsPosition,
  type EditorPersonnelRow,
} from "./bcsEditorData";
import {
  BLOCK_TYPES,
  CREW_READINESS_OPTIONS,
  CREW_STRIP_OPTIONS,
  CREW_STATUSES,
  LOCATIONS,
  RANKS,
  UAV_TYPES,
  defaultBlockName,
  emptyPerson,
  formatFullName,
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
import BlockRoster, { assignmentChoices, blockChoices, MovePersonDialog, rosterBlockName } from "./BlockRoster";
import BcsAttachmentsPanel, { AttachmentAssignment } from "./BcsAttachmentsPanel";
import { attachmentLabel, registeredAttachment, saveAttachment, tidyAttachmentBlocks, transferRosterCard } from "./bcsAttachments";
import BcsRankPanel from "./BcsRankPanel";
import BcsLocationsPanel, { HousingLocationField } from "./BcsLocationsPanel";
import type { RankBreakdown } from "./bcsRanks";
import battalionUnits from "./shared/battalion-units.json";
import { reconcileCrewCommanders } from "./editorShared";
import { rosterConflict, rosterIndex } from "./rosterIdentity";
import { useEditorScroll, type EditorScrollMemory } from "./useEditorScroll";
import "./bcsData.css";

interface Props {
  navigation?: MutableRefObject<BcsDataNavigation | null>;
  scrollMemory?: EditorScrollMemory;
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
  reportDate?: string;
  battalionUnit?: string;
  onBattalionUnitChange?: (id: string) => void;
  battalionControls?: ReactNode;
  summary: {
    ranks?: RankBreakdown;
    main: Array<[string, number]>;
    functional: Array<[string, number]>;
    locations: Array<[string, number]>;
  };
  onChange: (data: BcsEditorData) => void;
  onError: (message: string) => void;
  onAddBlock: (kind: BlockKind) => void;
}

export type BcsDataTab = "people" | "attachments" | "blocks" | "positions" | "locations" | "settings";
export interface BcsDataNavigation {
  tab: BcsDataTab;
  queries: Partial<Record<BcsDataTab, string>>;
  requestedPage: number;
  unitFilter: string;
  chosenBlock: string;
  kindFilter: string;
  locationFilter: string;
  serviceFilter?: "admission" | "place" | "unconfirmed";
  addKind?: BlockKind;
  housingSelection?: string;
}

type DocumentSettingsProps = Pick<Props, "unitName" | "onUnitNameChange" | "battalionHeading" | "onBattalionHeadingChange" | "documentRequisites" | "onDocumentRequisitesChange">;

/** Match the workbook's character count without truncating pasted text or old drafts. */
export function BcsExportTextField({ label, value, onChange }: { label: string; value: string; onChange: (text: string) => void }) {
  const count = value.length > 250 ? Array.from(value.trim()).length : value.length;
  const tooLong = count > 250;
  return <label className="bcs-data-field"><span>{label}</span>
    <input value={value} aria-invalid={tooLong} onChange={(event) => onChange(event.target.value)} />
    {tooLong && <small className="bcs-data-incomplete" role="alert">Перевищено ліміт БЧС ({count}/250 символів). Скоротіть текст для експорту.</small>}
  </label>;
}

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
  attachment?: boolean;
  receivingUnit?: string;
  source: { blockId: string; index: number } | null;
  blockId: string;
  person: PersonInput;
}
interface BlockEditor {
  draft: BcsEditorData;
  flight: CrewFlightData;
  flightEdited?: boolean;
  sectorEdited?: boolean;
  block: StructureBlock;
  positionId: string;
  commanderKey: string;
}
interface Confirmation {
  submitLabel?: string;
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

function singletonTaken(blocks: StructureBlock[], id: string, kind: BlockKind, parent: string | undefined) {
  return isSingletonBlockKind(kind)
    && blocks.some((block) => block.id !== id && block.kind === kind && block.battalionUnit === parent);
}

function crewPositionName(block: StructureBlock): string {
  return block.kind === "crew" ? block.positionName : "";
}

// Keep position fields out of the type change. Updating them on the old link
// would also change the position for every other crew that still uses it.
export function saveBlockCard(data: BcsEditorData, block: StructureBlock, positionId: string, sectorEdited = false): BcsEditorData {
  const fields: Partial<StructureBlock> = { ...block };
  delete fields.positionName;
  delete fields.bro;
  delete fields.workSector;
  const updated = updateEditorBlock(data, block.id, fields);
  if (block.kind !== "crew") return updated;

  const assigned = setEditorBlockPosition(updated, block.id, positionId || null);
  // CrewFlightFields allows a deliberate sector edit on the newly linked position.
  return sectorEdited ? updateEditorBlock(assigned, block.id, { workSector: block.workSector }) : assigned;
}

function textMatches(words: string[], ...values: string[]): boolean {
  if (!words.length) return true;
  const haystack = values.join(" ").toLocaleLowerCase("uk-UA");
  return words.every((word) => haystack.includes(word));
}

const PEOPLE_PAGE_SIZE = 150;

export function filterPersonnel(rows: EditorPersonnelRow[], words: string[], blockFilter: string, locationFilter: string, unitFilter = "") {
  if (!words.length && !blockFilter && !locationFilter && !unitFilter) return rows;
  return rows.filter(({ block, person }) =>
    (!blockFilter || block.id === blockFilter)
    && (!unitFilter || block.battalionUnit === unitFilter)
    && (!locationFilter || person.location === locationFilter)
    && (!words.length || textMatches(words, rosterBlockName(block), person.rank, person.fullName, person.position, person.duties, person.location, person.territory ?? "", person.note, crewPositionName(block), person.callsign ?? "", person.phone ?? "", person.attachedFrom ?? "")),
  );
}

export function personnelPage(rows: EditorPersonnelRow[], requestedPage: number) {
  const pages = Math.max(1, Math.ceil(rows.length / PEOPLE_PAGE_SIZE));
  const page = Math.min(Math.max(requestedPage, 1), pages);
  const offset = (page - 1) * PEOPLE_PAGE_SIZE;
  return { page, pages, offset, items: rows.slice(offset, offset + PEOPLE_PAGE_SIZE) };
}

function valueOrDash(value: string): ReactNode {
  return value.trim() || <span className="bcs-data-empty">—</span>;
}

function Status({ value }: { value: string }) {
  const modifier = value === "Працюючий" || value === "БГ" ? "working" : value === "Формується" ? "forming" : "inactive";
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

export default function BcsDataPanel({ reportDate, navigation, scrollMemory, data, commanderByBlock, onCommanderChange, structureType, summary, onChange, onError, onAddBlock, flightPlanByBlock = {}, onFlightPlanChange, unitName, onUnitNameChange, battalionHeading = DEFAULT_BATTALION_HEADING, onBattalionHeadingChange, documentRequisites, onDocumentRequisitesChange, activeTab, onActiveTabChange, battalionUnit, onBattalionUnitChange, battalionControls }: Props) {
  const [nav, setNav] = useState<BcsDataNavigation>(() => navigation?.current ?? {
    tab: "people", queries: {}, requestedPage: 1, unitFilter: "", chosenBlock: "", kindFilter: "", locationFilter: "",
  });
  const { queries, requestedPage, unitFilter, chosenBlock, kindFilter, locationFilter, addKind } = nav;
  const tab = activeTab ?? nav.tab;
  const query = queries[tab] ?? "";
  useEffect(() => {
    if (navigation) navigation.current = nav;
  }, [navigation, nav]);
  const [localScroll] = useState<EditorScrollMemory>(() => new Map());
  const panel = useEditorScroll(scrollMemory ?? localScroll, "panel-" + tab);
  const table = useEditorScroll(scrollMemory ?? localScroll, "table-" + tab);
  function setQuery(value: string) {
    setNav((previous) => ({
      ...previous, queries: { ...previous.queries, [tab]: value },
      requestedPage: tab === "people" ? 1 : previous.requestedPage,
    }));
    table.resetTop();
  }
  function setKindFilter(value: string) {
    setNav((previous) => ({ ...previous, kindFilter: value }));
    table.resetTop();
  }
  const inBattalion = structureType === "battalion";
  const selectedUnit = battalionUnit || data.blocks[0]?.battalionUnit;
  const unitBlocks = useMemo(() => inBattalion ? data.blocks.filter((block) => block.battalionUnit === selectedUnit) : data.blocks,
    [inBattalion, data.blocks, selectedUnit]);
  const unitOptions = useMemo(() => {
    if (!inBattalion) return [];
    const byId = new Map(data.blocks.map((block) => [block.battalionUnit, block]));
    return battalionUnits.filter(({ id }) => byId.has(id)).map(({ id, name }) => ({
      value: id, label: byId.get(id)?.battalionDisabled ? `${name} (поза БЧС)` : name,
    }));
  }, [data.blocks, inBattalion]);
  const words = useMemo(() => query.trim().toLocaleLowerCase("uk-UA").split(/\s+/u).filter(Boolean), [query]);
  const filteredUnit = inBattalion ? unitFilter : "";
  const peopleBlocks = useMemo(() => filteredUnit ? data.blocks.filter((block) => block.battalionUnit === filteredUnit) : data.blocks,
    [filteredUnit, data.blocks]);
  const blockFilter = peopleBlocks.some((block) => block.id === chosenBlock) ? chosenBlock : "";
  const [personEditor, setPersonEditor] = useState<PersonEditor | null>(null);
  const [blockEditor, setBlockEditor] = useState<BlockEditor | null>(null);
  const [moving, setMoving] = useState<EditorPersonnelRow | null>(null);
  const [positionEditor, setPositionEditor] = useState<BcsPosition | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const personnel = useMemo(() => editorPersonnelRows(data), [data]);
  const attachments = useMemo(() => personnel.filter(registeredAttachment), [personnel]);
  const editingData = blockEditor?.draft ?? data;
  const editedBlock = blockEditor?.block;
  // Nested people dialogs should use the destination shown in the open card,
  // including a pending parent change. The saved roster remains untouched.
  const editingBlocks = useMemo(() => editedBlock
    ? editingData.blocks.map((block) => block.id === editedBlock.id ? editedBlock : block)
    : editingData.blocks, [editingData.blocks, editedBlock]);
  const editingBlock = Boolean(blockEditor);
  const editingRows = useMemo(() => editingBlock
    ? (editingData === data ? personnel : editorPersonnelRows(editingData)).filter((row) => personHasAnyData(row.person))
    : [], [editingBlock, editingData, data, personnel]);
  const identities = useMemo(() => rosterIndex(data), [data]);
  const conflict = rosterConflict(data, identities);
  const positionsById = useMemo(() => new Map(data.positions.map((position) => [position.id, position])), [data.positions]);
  const sectorOptions = useMemo(() => [{ value: "", label: "Не вказано" }, ...Array.from(new Set([
    ...data.positions.map((position) => position.workSector.trim()),
    ...data.blocks.filter((block) => block.kind === "crew").map((block) => block.workSector.trim()),
  ].filter(Boolean))).sort((a, b) => a.localeCompare(b, "uk")).map((value) => ({ value, label: value }))], [data.positions, data.blocks]);
  const destinations = useMemo(() => assignmentChoices(editingBlocks), [editingBlocks]);
  const newPersonBlockId = peopleBlocks.find((block) => block.id === blockFilter && block.kind !== "unassigned")?.id
    ?? peopleBlocks.find((block) => block.kind !== "unassigned" && !block.battalionDisabled)?.id
    ?? peopleBlocks.find((block) => block.kind !== "unassigned")?.id ?? "";
  const blockOptions = useMemo(() => blockChoices(peopleBlocks), [peopleBlocks]);
  const { peopleByBlock, filledPersonnel, filledByBlock, vacant, uncounted, excludedPersonnel, incomplete } = useMemo(() => {
    const peopleByBlock = new Map<string, typeof personnel>();
    const filledByBlock = new Map<string, number>();
    let filledPersonnel = 0;
    let vacant = 0;
    let uncounted = 0;
    let excludedPersonnel = 0;
    let incomplete = 0;
    for (const row of personnel) {
      const id = row.block.id;
      const group = peopleByBlock.get(id);
      if (group) group.push(row);
      else peopleByBlock.set(id, [row]);
      if (!personHasAnyData(row.person)) { vacant++; continue; }
      // A display-only card still occupies a slot and must remain editable.
      if (row.person.excludeFromCounts) { uncounted++; continue; }
      if (row.block.battalionDisabled) excludedPersonnel++;
      if (missingRequiredPersonFields(row.person).length === 0) {
        filledPersonnel++;
        filledByBlock.set(id, (filledByBlock.get(id) ?? 0) + 1);
      } else if (!row.block.battalionDisabled) incomplete++;
    }
    return { peopleByBlock, filledPersonnel, filledByBlock, vacant, uncounted, excludedPersonnel, incomplete };
  }, [personnel]);
  const filteredPeople = useMemo(() => tab === "people" ? filterPersonnel(personnel, words, blockFilter, locationFilter, filteredUnit) : [],
    [tab, personnel, blockFilter, locationFilter, filteredUnit, words]);
  const checks = useMemo(() => {
    if (!inBattalion || !reportDate || tab !== "people") return [];
    const people = filteredPeople.filter(({ person }) => !person.excludeFromCounts && person.fullName.trim());
    return [
      { id: "admission", label: "Без дати зарахування", rows: people.filter(({ person }) => !person.staffSince) },
      { id: "place", label: "Без територіального місця", rows: people.filter(({ person }) => !person.territory) },
      { id: "unconfirmed", label: "Без статусу за " + displayCrewDate(reportDate), rows: people.filter(({ person, block }) =>
        !block.battalionDisabled && (!person.staffSince || person.staffSince <= reportDate) && !serviceDayStatus(person, reportDate)) },
    ] as const;
  }, [inBattalion, reportDate, tab, filteredPeople]);
  const visiblePeople = checks.find((check) => check.id === nav.serviceFilter)?.rows ?? filteredPeople;
  const { page, pages, offset, items } = personnelPage(visiblePeople, requestedPage);
  const visibleBlocks = useMemo(() => tab !== "blocks" ? [] : unitBlocks.filter((block) =>
    (!kindFilter || block.kind === kindFilter)
    && textMatches(words, block.name, kindLabel(block.kind), crewPositionName(block), block.crewStrip ?? "", block.uavName, block.uavType, block.status, block.readiness ?? ""),
  ), [tab, unitBlocks, kindFilter, words]);
  const visiblePositions = useMemo(() => tab !== "positions" ? [] : data.positions.filter((position) =>
    textMatches(words, position.name, position.bro, position.workSector, position.mgrs ?? "", position.locality ?? "", position.outskirts ?? "", isEditorKsp(position) ? "КСП" : "Позиція")),
  [tab, data.positions, words]);
  const quickKinds = quickBlockTypesForStructure(structureType).map((item) => ({
    value: item.value,
    label: item.label,
    disabled: isSingletonBlockKind(item.value) && unitBlocks.some((block) => block.kind === item.value),
  }));
  const newKind = addKind && quickKinds.some((option) => option.value === addKind) ? addKind : inBattalion ? "independent" : "crew";
  const blocksByPosition = useMemo(() => {
    const links = new Map<string, StructureBlock[]>();
    for (const block of data.blocks) {
      if (block.kind !== "crew") continue;
      const id = data.positionByBlock[block.id];
      if (!id) continue;
      const group = links.get(id);
      if (group) group.push(block);
      else links.set(id, [block]);
    }
    return links;
  }, [data.blocks, data.positionByBlock]);
  const positionLinks = (id: string) => blocksByPosition.get(id) ?? [];

  function apply(action: () => BcsEditorData): boolean {
    try {
      onChange(tidyAttachmentBlocks(action()));
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : typeof error === "string" ? error : "Не вдалося зберегти зміни.");
      return false;
    }
  }

  // Keep transfers inside the block draft until the whole card is confirmed.
  function applyRosterEdit(action: () => BcsEditorData): boolean {
    if (!blockEditor) return apply(action);
    try {
      const draft = action();
      const { id, slots } = blockEditor.block;
      const oldSlots = editingData.blocks.find((block) => block.id === id)!.slots;
      const nextSlots = draft.blocks.find((block) => block.id === id)!.slots;
      const commanders = reconcileCrewCommanders(editingData, draft, blockEditor.commanderKey ? { [id]: blockEditor.commanderKey } : {});
      setBlockEditor({
        ...blockEditor, draft, commanderKey: commanders[id] ?? "",
        block: { ...blockEditor.block, slots: slots === oldSlots ? nextSlots : Math.max(slots, nextSlots) },
      });
      return true;
    } catch (error) {
      onError(error instanceof Error ? error.message : "Не вдалося перемістити людину.");
      return false;
    }
  }

  function transferRow(row: EditorPersonnelRow, destination: string | null) {
    const target = editingBlocks.find((item) => item.id === destination);
    if ((target?.kind === "attached" || registeredAttachment(row) && target?.kind === "crew") && !row.person.attachedFrom?.trim()) {
      setMoving(null);
      setPersonEditor({ source: { blockId: row.block.id, index: row.index }, blockId: destination ?? "",
        attachment: true, receivingUnit: target?.battalionUnit, person: { ...row.person } });
      return false;
    }
    return applyRosterEdit(() => transferRosterCard(editingData, row, destination));
  }

  function exclude(row: EditorPersonnelRow) {
    setConfirmation({
      title: "Виключити людину з БЧС?",
      text: `Картку «${row.person.fullName || "Без ПІБ"}» буде видалено з поточного БЧС і довідника. Для зміни підрозділу виберіть «Перемістити».`,
      submitLabel: "Виключити",
      confirm: () => {
        const saved = applyRosterEdit(() => clearEditorSlot(editingData, row.block.id, row.index));
        if (saved) setPersonEditor(null);
        return saved;
      },
    });
  }

  function changeCountExclusion(checked: boolean) {
    if (!personEditor) return;
    function setExcluded(value: boolean) {
      setPersonEditor((current) => current && {
        ...current, person: { ...current.person, excludeFromCounts: value || undefined },
      });
    }
    if (!checked) { setExcluded(false); return; }
    const name = personEditor.person.fullName.trim();
    setConfirmation({
      title: "Не враховувати в чисельності БЧС?",
      text: `${name ? "«" + name + "»" : "Військовослужбовець"} залишиться в БЧС. Після збереження картки цю людину не враховуватимуть у підсумках БЧС, зокрема у зведенні та на аркуші «Локації».`,
      submitLabel: "Погодити",
      confirm: () => { setExcluded(true); return true; },
    });
  }

  function savePerson(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!personEditor) return;
    if (!attaching && !personEditor.blockId) { onError("Виберіть підрозділ для зарахування."); return; }
    if (applyRosterEdit(() => {
      const person = inBattalion && reportDate !== undefined
        ? saveServiceCard(sourceRow?.person, personEditor.person, reportDate)
        : personEditor.person;
      if (attaching) {
        const target = selectedPersonBlock?.kind === "crew" || selectedPersonBlock?.kind === "attached" ? selectedPersonBlock.id : "";
        return saveAttachment(editingData, personEditor.source, person, receivingUnit, target);
      }
      return assignEditorPerson(editingData, personEditor.source, personEditor.blockId, { ...person, attachedFrom: undefined });
    })) setPersonEditor(null);
  }

  function selectBattalionUnit(parent: string) {
    const sibling = data.blocks.find((block) => block.battalionUnit === parent);
    if (!blockEditor || !sibling) return;
    setBlockEditor({
      ...blockEditor,
      block: { ...blockEditor.block, battalionUnit: parent,
        battalionDisabled: sibling.battalionDisabled, battalionStrength: sibling.battalionStrength },
    });
  }

  function selectBlockKind(kind: BlockKind) {
    if (!blockEditor || blockEditor.block.kind === kind) return;
    const { block } = blockEditor;
    setBlockEditor({
      ...blockEditor, positionId: "", sectorEdited: false,
      block: {
        ...block, kind, name: defaultBlockName(kind), positionName: "", bro: "", workSector: "",
        readiness: undefined, crewStrip: undefined, status: kind === "crew" ? CREW_STATUSES[0] : "",
        uavType: kind === "crew" ? UAV_TYPES[0] : "", uavName: "",
        crewActual: kind === "crew" ? normalizedSlots(block.slots) : 0,
      },
    });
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
      if (!inBattalion && singletonTaken(data.blocks, block.id, block.kind, undefined)) { onError("Такий підрозділ уже є у структурі."); return; }
    }
    if (apply(() => saveBlockCard(blockEditor.draft, nextBlock, positionId, blockEditor.sectorEdited))) {
      onCommanderChange(block.id, block.kind === "crew" ? blockEditor.commanderKey : "");
      // A readiness edit must never create a flight override from default values.
      if (block.kind === "crew" && (blockEditor.flightEdited || original.kind !== block.kind || original.status !== block.status)) {
        onFlightPlanChange?.(block.id, blockEditor.flight);
      }
      if (inBattalion && block.battalionUnit && original.battalionUnit !== block.battalionUnit) {
        setQuery("");
        setKindFilter("");
        onBattalionUnitChange?.(block.battalionUnit);
      }
      setBlockEditor(null);
    }
  }

  function openBlockEditor(block: StructureBlock) {
    setBlockEditor({
      draft: data,
      flight: crewFlightData(flightPlanByBlock[block.id], block.status === "Працюючий"),
      block: { ...block },
      positionId: block.kind === "crew" ? data.positionByBlock[block.id] ?? "" : "",
      commanderKey: commanderByBlock[block.id] ?? "",
    });
  }

  function savePosition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!positionEditor) return;
    if (!positionEditor.name.trim()) { onError("Вкажіть назву позиції."); return; }
    if (apply(() => saveEditorPosition(data, positionEditor))) setPositionEditor(null);
  }

  function showPeoplePage(next: number, filters: Partial<Pick<BcsDataNavigation, "unitFilter" | "chosenBlock" | "locationFilter" | "serviceFilter">> = {}) {
    setNav((previous) => ({ ...previous, ...filters, requestedPage: next }));
    table.resetTop();
  }

  function changeTab(next: BcsDataTab) {
    setNav((previous) => ({ ...previous, tab: next }));
    onActiveTabChange?.(next);
  }

  const visibleCount = tab === "people" ? visiblePeople.length : tab === "blocks" ? visibleBlocks.length : visiblePositions.length;
  const totalCount = tab === "people" ? personnel.length : tab === "blocks" ? unitBlocks.length : data.positions.length;
  const personSource = personEditor?.source;
  const sourceRow = personSource && (blockEditor ? editingRows : personnel).find(({ block, index }) => block.id === personSource.blockId && index === personSource.index);
  const selectedPersonBlock = personEditor ? editingBlocks.find((block) => block.id === personEditor.blockId) : undefined;
  const attaching = personEditor?.attachment ?? (selectedPersonBlock?.kind === "attached" || !!personEditor?.person.attachedFrom?.trim());
  const receivingUnit = inBattalion ? personEditor?.receivingUnit ?? selectedPersonBlock?.battalionUnit ?? selectedUnit : undefined;
  const receivingDisabled = inBattalion && editingBlocks.some((block) => block.battalionUnit === receivingUnit && block.battalionDisabled);

  function openAttachment(row?: EditorPersonnelRow, unit?: string) {
    const target = unit ?? row?.block.battalionUnit ?? selectedUnit;
    const blockId = row && (!inBattalion || row.block.battalionUnit === target) ? row.block.id : "";
    setPersonEditor({ source: row ? { blockId: row.block.id, index: row.index } : null,
      blockId, attachment: true, receivingUnit: target, person: row ? { ...row.person } : emptyPerson(blockId) });
  }

  const soleChild = inBattalion && unitBlocks.length === 1;
  const commanderOptions = blockEditor ? editingRows.filter((row) => row.block.id === blockEditor.block.id)
    .filter((row) => /[^\s\u0085]/u.test(row.person.fullName))
    .map((row) => ({ value: row.key, label: [row.person.fullName, row.person.rank].filter(Boolean).join(" · ") })) : [];
  const commanderUnavailable = Boolean(blockEditor?.commanderKey
    && !commanderOptions.some((option) => option.value === blockEditor.commanderKey));

  return <section {...panel.bindings} className="bcs-data-panel" aria-label="Дані БЧС">
    <nav className="bcs-data-tabs" aria-label="Розділи даних">
      {([
        ["people", "Особовий склад", Users, personnel.length - vacant - uncounted],
        ["attachments", "Прикомандировані", UserRoundPlus, attachments.filter(({ person }) => !person.excludeFromCounts).length],
        ["blocks", "Підрозділи", Building2, unitBlocks.length],
        ["positions", "Позиції", MapPin, data.positions.length],
        ["locations", "Локації", House, data.housingLocations?.length ?? 0],
      ] as const).map(([value, label, Icon, count]) => <button key={value} type="button" className={tab === value ? "active" : ""} aria-current={tab === value ? "page" : undefined} onClick={() => changeTab(value)}><Icon size={17} aria-hidden="true" /><span>{label}</span><span className="bcs-data-tab-count">{count}</span></button>)}
      <button type="button" className={tab === "settings" ? "active" : ""} aria-current={tab === "settings" ? "page" : undefined} onClick={() => changeTab("settings")}><Settings size={17} aria-hidden="true" /><span>Параметри</span></button>
    </nav>
    {inBattalion && tab === "blocks" && battalionControls}

    {tab === "settings" && <><BcsDocumentSettings unitName={unitName} onUnitNameChange={onUnitNameChange} battalionHeading={battalionHeading} onBattalionHeadingChange={onBattalionHeadingChange} documentRequisites={documentRequisites} onDocumentRequisitesChange={onDocumentRequisitesChange} /><BrTextCatalogSettings /></>}

    {conflict && <div className="bcs-roster-conflict" role="alert">{conflict}</div>}
    {tab === "locations" && <BcsLocationsPanel data={data} personnel={personnel}
      selected={nav.housingSelection} onSelect={(housingSelection) => setNav((previous) => ({ ...previous, housingSelection }))}
      onSave={(next) => apply(() => next)}
      onEdit={({ block, index, person }) => setPersonEditor({
        source: { blockId: block.id, index }, blockId: block.id, person: { ...person },
      })} />}
    {tab === "attachments" && <BcsAttachmentsPanel rows={attachments} personnel={personnel}
      unitName={unitName} unitOptions={unitOptions} query={query} onQuery={setQuery}
      onOpen={openAttachment} onExclude={exclude} />}
    {tab !== "settings" && tab !== "locations" && tab !== "attachments" && <div className="bcs-data-toolbar">
      <label className="bcs-data-search"><Search size={17} aria-hidden="true" /><input aria-label="Пошук у даних БЧС" placeholder={tab === "people" ? (inBattalion ? "ПІБ, підрозділ, місце…" : "ПІБ, підрозділ, посада…") : tab === "blocks" ? "Назва, тип, позиція…" : "Позиція, БРО, сектор…"} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {tab === "people" && <>
        {inBattalion && <div className="bcs-data-filter bcs-data-parent-filter">
          <CustomSelect portal ariaLabel="Фільтр за основним підрозділом" value={filteredUnit}
            options={[{ value: "", label: "Усі основні підрозділи" }, ...unitOptions]}
            onChange={(id) => { showPeoplePage(1, { unitFilter: id, chosenBlock: "" }); }} />
        </div>}
        <div className="bcs-data-filter"><CustomSelect portal ariaLabel="Фільтр за підрозділом" value={blockFilter} options={[{ value: "", label: "Усі підрозділи" }, ...blockOptions]} onChange={(id) => { showPeoplePage(1, { chosenBlock: id }); }} /></div>
        <div className="bcs-data-filter"><CustomSelect portal ariaLabel="Фільтр за місцем перебування" value={locationFilter} options={[{ value: "", label: "Усі місця" }, ...LOCATIONS.map((value) => ({ value, label: value }))]} onChange={(location) => { showPeoplePage(1, { locationFilter: location }); }} /></div>
      </>}
      {tab === "blocks" && <div className="bcs-data-filter"><CustomSelect portal ariaLabel="Фільтр за типом підрозділу" value={kindFilter} options={[{ value: "", label: "Усі типи" }, ...BLOCK_TYPES.filter((item) => item.value !== "unassigned" || unitBlocks.some((block) => block.kind === item.value)).map((item) => ({ value: item.value, label: item.label }))]} onChange={setKindFilter} /></div>}
      <span className="bcs-data-result-count">{visibleCount === totalCount ? `${totalCount} записів` : `${visibleCount} з ${totalCount}`}</span>
      {tab === "people" && <button type="button" className="bcs-data-button bcs-data-button-primary" disabled={!newPersonBlockId} onClick={() => setPersonEditor({ source: null, blockId: newPersonBlockId, person: emptyPerson(newPersonBlockId) })}><Plus size={17} />Додати людину</button>}
      {tab === "blocks" && <div className="bcs-data-add-block"><CustomSelect portal ariaLabel="Тип нового підрозділу" value={newKind} options={quickKinds} onChange={(value) => setNav((previous) => ({ ...previous, addKind: value }))} /><button type="button" className="bcs-data-button bcs-data-button-primary" disabled={quickKinds.find((item) => item.value === newKind)?.disabled ?? true} onClick={() => { if (inBattalion) { setKindFilter(""); setQuery(""); } onAddBlock(newKind); }}><Plus size={17} />Додати</button></div>}
      {tab === "positions" && <button type="button" className="bcs-data-button bcs-data-button-primary" onClick={() => setPositionEditor(createEditorPosition())}><Plus size={17} />Додати позицію</button>}
    </div>}

    {tab === "people" && <>
      <div className="bcs-data-personnel-count"><span>{uncounted ? "Враховано" : "Заповнено"}: <strong>{filledPersonnel}</strong> з {personnel.length}</span>{vacant > 0 && <span>Вільно: {vacant}</span>}
        {excludedPersonnel > 0 && <span className="bcs-data-excluded">Поза БЧС: {excludedPersonnel}</span>}
        {incomplete > 0 && <span className="bcs-data-incomplete">Потрібно доповнити: {incomplete}</span>}
        {checks.map(({ id, label, rows }) => <button type="button" key={id} className="bcs-service-filter"
          aria-pressed={nav.serviceFilter === id} onClick={() => showPeoplePage(1, { serviceFilter: nav.serviceFilter === id ? undefined : id })}>
          {label} · {rows.length}
        </button>)}
        {pages > 1 && <nav className="bcs-data-pagination" aria-label="Сторінки особового складу">
          <button type="button" className="bcs-data-icon-button" aria-label="Перша сторінка" disabled={page === 1} onClick={() => showPeoplePage(1)}><ChevronFirst size={17} /></button>
          <button type="button" className="bcs-data-icon-button" aria-label="Попередня сторінка" disabled={page === 1} onClick={() => showPeoplePage(page - 1)}><ChevronLeft size={17} /></button>
          <span aria-live="polite">Сторінка {page} з {pages}</span>
          <button type="button" className="bcs-data-icon-button" aria-label="Наступна сторінка" disabled={page === pages} onClick={() => showPeoplePage(page + 1)}><ChevronRight size={17} /></button>
          <button type="button" className="bcs-data-icon-button" aria-label="Остання сторінка" disabled={page === pages} onClick={() => showPeoplePage(pages)}><ChevronLast size={17} /></button>
        </nav>}
      </div>
      <div {...table.bindings} className="bcs-data-table-scroll"><table className="bcs-data-table bcs-data-people-table"><thead><tr><th scope="col">№</th><th scope="col">Підрозділ</th><th scope="col">Звання</th><th scope="col">П.І.Б.</th><th scope="col">Посада по штату</th><th scope="col">Обов’язки</th><th scope="col">Де знаходиться</th><th scope="col">Позиція</th><th scope="col">Примітка</th><th scope="col">Дії</th></tr></thead><tbody>
        {items.map(({ key, block, index, person }, rowIndex) => {
          const occupied = personHasAnyData(person);
          const missing = occupied && !block.battalionDisabled ? missingRequiredPersonFields(person) : [];
          const unitLabel = inBattalion ? rosterBlockName(block) : block.name;
          return <tr key={key} className={missing.length || identities.duplicates.has(key) ? "bcs-data-row-incomplete" : ""}><td>{offset + rowIndex + 1}</td><td>{block.battalionDisabled ? <span className="bcs-data-excluded">{unitLabel}</span> : unitLabel}<small>{kindLabel(block.kind)}</small>{person.attachedFrom && <small>Штатний підрозділ · {person.attachedFrom}</small>}</td><td>{valueOrDash(person.rank)}</td><td>{person.fullName.trim() || <span className="bcs-data-empty">{occupied ? "Не заповнено" : "Вільне місце"}</span>}{person.excludeFromCounts && <small className="bcs-count-note">Не враховано в чисельності</small>}{inBattalion && person.staffSince && <small>У штаті з {displayCrewDate(person.staffSince)}</small>}{identities.duplicates.has(key) && <small className="bcs-data-incomplete">Повтор ПІБ</small>}{missing.length > 0 && <small className="bcs-data-incomplete" title={`Для експорту заповніть: ${missing.join(", ")}`}>Не заповнено: {missing.join(", ")}</small>}</td><td>{valueOrDash(person.position)}</td><td>{valueOrDash(person.duties)}</td><td>{valueOrDash(person.location)}{inBattalion && person.territory && <small>{person.territory}</small>}</td><td>{valueOrDash(crewPositionName(block))}</td><td>{valueOrDash(person.note)}</td><td><div className="bcs-data-row-actions"><button type="button" className="bcs-data-icon-button" aria-label={`Редагувати ${person.fullName || `місце ${index + 1} у ${unitLabel}`}`} onClick={() => setPersonEditor({ source: { blockId: block.id, index }, blockId: block.kind === "unassigned" ? "" : block.id, person: { ...person } })}><Pencil size={17} /></button>
            {occupied && <button type="button" className="bcs-data-icon-button" title="Перемістити" aria-label={`Перемістити ${person.fullName || "з місця " + (index + 1)}`}
              onClick={() => setMoving({ key, block, index, person })}><ArrowRightLeft size={17} /></button>}
            {occupied ? <button type="button" className="bcs-data-icon-button bcs-data-delete" title="Виключити з БЧС"
              aria-label={`Виключити з БЧС ${person.fullName || "з місця " + (index + 1)}`} onClick={() => exclude({ key, block, index, person })}><Trash2 size={17} /></button>
              : <button type="button" className="bcs-data-icon-button bcs-data-delete" disabled={block.slots <= 1}
                aria-label={`Видалити місце ${index + 1} у ${unitLabel}`} onClick={() => setConfirmation({ title: "Видалити вільне місце?",
                  text: `Кількість місць у «${unitLabel}» зменшиться на одне.`, confirm: () => apply(() => removeEditorPerson(data, block.id, index)) })}><Trash2 size={17} /></button>}</div></td></tr>;
        })}
        {visiblePeople.length === 0 && <tr><td colSpan={10} className="bcs-data-no-results">{personnel.length ? "Нічого не знайдено" : "Додайте підрозділ або людину"}</td></tr>}
      </tbody></table></div>
      <BcsRankPanel total={summary.ranks} />
      <div className="bcs-data-summary"><SummaryTable title="БЧС підрозділу" rows={summary.main} /><SummaryTable title="БЧС по функціоналу" rows={summary.functional} /><SummaryTable title="Де знаходиться" rows={summary.locations} /></div>
    </>}

    {tab === "blocks" && <div {...table.bindings} className="bcs-data-table-scroll"><table className="bcs-data-table bcs-data-blocks-table"><thead><tr><th scope="col">Тип підрозділу</th><th scope="col">Смуга</th><th scope="col">Назва</th><th scope="col">Назва БпАК</th><th scope="col">Тип БпАК</th><th scope="col">Статус екіпажу</th><th scope="col">БГ екіпажу</th><th scope="col">Фактично в/с в екіпажі</th><th scope="col">Кількість в/с</th><th scope="col">Позиція</th><th scope="col">Дії</th></tr></thead><tbody>
      {visibleBlocks.map((block) => {
        const people = peopleByBlock.get(block.id) ?? [];
        const completed = filledByBlock.get(block.id) ?? 0;
        const required = isRequiredManagementBlock(structureType, block.kind);
        const deleteReason = required ? "Обов’язкове управління не можна видалити"
          : soleChild ? "В основному підрозділі має залишитися хоча б один внутрішній підрозділ." : "";
        return <tr key={block.id}><td>{kindLabel(block.kind)}</td><td>{block.kind === "crew" ? block.crewStrip || "—" : "—"}</td><td>{block.name}{required && <small>Обов’язковий підрозділ</small>}
          {soleChild && <small>Єдиний внутрішній підрозділ</small>}
          {block.battalionDisabled && <small className="bcs-data-excluded">Поза БЧС</small>}{block.kind === "crew" && commanderByBlock[block.id] && <small>Командир: {data.peopleBySlot[commanderByBlock[block.id]]?.fullName || "—"}</small>}</td><td>{block.kind === "crew" ? valueOrDash(block.uavName) : "—"}</td><td>{block.kind === "crew" ? valueOrDash(block.uavType) : "—"}</td><td>{block.kind === "crew" ? <Status value={block.status} /> : "—"}</td>
          <td>{block.kind === "crew" ? <Status value={block.readiness ?? ""} /> : "—"}</td>
          <td>{block.kind === "crew" ? block.crewActual : "—"}</td><td><strong>{normalizedSlots(block.slots)}</strong><small>{people.some(({ person }) => person.excludeFromCounts) ? "Враховано" : "Заповнено"}: {completed}</small></td><td>{block.kind === "crew" ? valueOrDash(positionsById.get(data.positionByBlock[block.id])?.name ?? block.positionName) : "—"}</td><td><div className="bcs-data-row-actions"><button type="button" className="bcs-data-icon-button" aria-label={`Редагувати ${block.name}`} onClick={() => openBlockEditor(block)}><Pencil size={17} /></button><button type="button" className="bcs-data-icon-button bcs-data-delete" disabled={!!deleteReason} title={deleteReason || "Видалити підрозділ"} aria-label={`Видалити ${block.name}`} onClick={() => people.some((row) => personHasAnyData(row.person)) ? onError("Спочатку переведіть або виключіть усіх людей із цього підрозділу.") : setConfirmation({ title: "Видалити підрозділ?", text: `Підрозділ «${block.name}» і всі його місця (${people.length}) буде видалено.`, confirm: () => apply(() => removeEditorBlock(data, block.id)) })}><Trash2 size={17} /></button></div></td></tr>;
      })}
      {visibleBlocks.length === 0 && <tr><td colSpan={11} className="bcs-data-no-results">{data.blocks.length ? "Нічого не знайдено" : "Додайте підрозділ"}</td></tr>}
    </tbody></table></div>}

    {tab === "positions" && <div {...table.bindings} className="bcs-data-table-scroll"><table className="bcs-data-table bcs-data-positions-table"><thead><tr><th scope="col">Назва позиції</th><th scope="col">БРО</th><th scope="col">Сектор роботи</th><th scope="col">Місце / координати</th><th scope="col">В БРО</th><th scope="col">Пов’язані екіпажі</th><th scope="col">Дії</th></tr></thead><tbody>
      {visiblePositions.map((position) => {
        const linked = positionLinks(position.id);
        return <tr key={position.id}><td>{valueOrDash(position.name)}{isEditorKsp(position) && <small>КСП</small>}</td><td>{valueOrDash(position.bro)}</td><td>{valueOrDash(position.workSector)}</td><td>{valueOrDash(position.locality ?? "")}<small>{position.mgrs || "Координати не вказано"}</small></td><td>{editorPositionInBro(position) ? "Так" : "Ні"}</td><td>{linked.length ? <>{linked.map((block) => block.name).join(", ")}<small>Екіпажів: {linked.length}</small></> : <span className="bcs-data-empty">Без екіпажів</span>}</td><td><div className="bcs-data-row-actions"><button type="button" className="bcs-data-icon-button" aria-label={`Редагувати позицію ${position.name}`} onClick={() => setPositionEditor({ ...position })}><Pencil size={17} /></button><button type="button" className="bcs-data-icon-button bcs-data-delete" aria-label={`Видалити позицію ${position.name}`} onClick={() => setConfirmation({ title: "Видалити позицію?", text: `Позицію «${position.name || "Без назви"}» буде видалено.${linked.length ? ` Зв’язок з екіпажами (${linked.length}) буде знято. Екіпажі та люди залишаться.` : ""}`, confirm: () => apply(() => removeEditorPosition(data, position.id)) })}><Trash2 size={17} /></button></div></td></tr>;
      })}
      {visiblePositions.length === 0 && <tr><td colSpan={7} className="bcs-data-no-results">{data.positions.length ? "Нічого не знайдено" : "Додайте позицію, а потім виберіть її в картці екіпажу."}</td></tr>}
    </tbody></table></div>}

    {blockEditor && <Modal title="Підрозділ" onClose={() => setBlockEditor(null)} onSubmit={saveBlock}>
      <div className="bcs-data-form-grid">
        {inBattalion && <div className="bcs-data-field bcs-data-wide">
          <span>Основний підрозділ</span>
          <CustomSelect portal ariaLabel="Основний підрозділ для переміщення" value={blockEditor.block.battalionUnit ?? ""} disabled={soleChild}
            options={unitOptions.map((option) => ({ ...option,
              disabled: singletonTaken(data.blocks, blockEditor.block.id, blockEditor.block.kind, option.value),
            }))}
            onChange={selectBattalionUnit} />
          {soleChild
            ? <small>Щоб перемістити цей підрозділ, спочатку додайте до основного підрозділу ще один внутрішній.</small>
            : <small>Зі зміною основного підрозділу весь склад перейде разом із цим підрозділом.</small>}
        </div>}
        <label className="bcs-data-field"><span>Тип підрозділу</span><CustomSelect portal ariaLabel="Тип підрозділу" value={blockEditor.block.kind} disabled={isRequiredManagementBlock(structureType, data.blocks.find((block) => block.id === blockEditor.block.id)?.kind ?? blockEditor.block.kind)} options={BLOCK_TYPES.filter((item) => item.value !== "unassigned" || blockEditor.block.kind === item.value).filter((item) => inBattalion || item.value !== "independent" || item.value === blockEditor.block.kind).filter((item) => structureType !== "platoon" || item.value !== "companyManagement").map((item) => ({ value: item.value, label: item.label, disabled: item.value !== blockEditor.block.kind && (isRequiredManagementBlock(structureType, item.value) || singletonTaken(data.blocks, blockEditor.block.id, item.value, blockEditor.block.battalionUnit)) }))} onChange={selectBlockKind} /></label>
        <label className="bcs-data-field"><span>{!hasEditableBlockName(blockEditor.block.kind) ? "Назва підрозділу (за типом)" : blockEditor.block.kind === "crew" ? "Назва екіпажу" : "Назва підрозділу"}</span><input readOnly={!hasEditableBlockName(blockEditor.block.kind)} value={blockEditor.block.name} onChange={(event) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, name: event.target.value } })} /></label>
        <BlockRoster block={blockEditor.block} blocks={editingBlocks} rows={editingRows} onMove={setMoving}
          onTransfer={transferRow} onExclude={exclude} onEdit={(row) => setPersonEditor({
            source: row ? { blockId: row.block.id, index: row.index } : null,
            blockId: blockEditor.block.kind === "unassigned" ? "" : blockEditor.block.id, person: row ? { ...row.person } : emptyPerson(blockEditor.block.id),
          })} />
        <NumberField label="Кількість в/с (місць)" min={1} value={blockEditor.block.slots} onChange={(slots) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, slots } })} />
        {blockEditor.block.kind === "crew" && <>
          <label className="bcs-data-field"><span>Смуга</span><CustomSelect portal ariaLabel="Смуга екіпажу"
            placeholder="Оберіть смугу" value={blockEditor.block.crewStrip ?? ""} options={CREW_STRIP_OPTIONS}
            onChange={(crewStrip) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, crewStrip } })} /></label>
          <label className="bcs-data-field"><span>Позиція</span><CustomSelect portal ariaLabel="Позиція екіпажу"
            value={blockEditor.positionId} options={[{ value: "", label: "Без позиції" }, ...data.positions.map((position) => ({
              value: position.id, label: [position.name || "Без назви", position.bro].filter(Boolean).join(" · "),
            }))]}
            onChange={(positionId) => {
              const position = positionsById.get(positionId);
              setBlockEditor({ ...blockEditor, positionId, sectorEdited: false, block: {
                ...blockEditor.block, positionName: position?.name ?? "", bro: position?.bro ?? "", workSector: position?.workSector ?? "",
              } });
            }} /></label>
          <BcsExportTextField label="Назва БпАК" value={blockEditor.block.uavName}
            onChange={(uavName) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, uavName } })} />
          <label className="bcs-data-field"><span>Функціональний тип (БЧС)</span><CustomSelect portal ariaLabel="Тип БпАК екіпажу" value={blockEditor.block.uavType} options={Array.from(new Set([...UAV_TYPES, ...(blockEditor.block.uavType ? [blockEditor.block.uavType] : [])])).map((value) => ({ value, label: value }))} onChange={(uavType) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, uavType } })} /></label>
          <label className="bcs-data-field"><span>Статус екіпажу</span><CustomSelect portal ariaLabel="Статус екіпажу" value={blockEditor.block.status} options={Array.from(new Set([...CREW_STATUSES, ...(blockEditor.block.status ? [blockEditor.block.status] : [])])).map((value) => ({ value, label: value }))} onChange={(status) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, status } })} /></label>
          <label className="bcs-data-field"><span>БГ екіпажу</span><CustomSelect portal ariaLabel="БГ екіпажу"
            value={blockEditor.block.readiness ?? ""} options={CREW_READINESS_OPTIONS}
            onChange={(readiness) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, readiness: readiness || undefined } })} /></label>
          <NumberField label="Фактично в/с в екіпажі" value={blockEditor.block.crewActual} onChange={(crewActual) => setBlockEditor({ ...blockEditor, block: { ...blockEditor.block, crewActual } })} />
          <label className="bcs-data-field"><span>Командир екіпажу</span><CustomSelect portal
            ariaLabel="Командир екіпажу" value={blockEditor.commanderKey}
            disabled={!commanderOptions.length && !blockEditor.commanderKey}
            options={[{ value: "", label: "Не обрано" }, ...commanderOptions,
              ...(commanderUnavailable ? [{ value: blockEditor.commanderKey, label: "Попередній вибір недоступний", disabled: true }] : [])]}
            onChange={(commanderKey) => setBlockEditor({ ...blockEditor, commanderKey })} /></label>
        </>}
      </div>
      <p className="bcs-data-form-note">Кількість в/с визначає кількість рядків людей у БЧС.{blockEditor.block.kind === "crew" && " Фактична кількість в екіпажі задається окремо."}</p>
      {blockEditor.block.kind === "crew" && <CrewFlightFields value={blockEditor.flight} aircraftName={blockEditor.block.uavName} sectorOptions={sectorOptions} sectorValue={blockEditor.block.workSector} onSectorChange={(workSector) => setBlockEditor({ ...blockEditor, sectorEdited: true, block: { ...blockEditor.block, workSector } })} onChange={(flight) => setBlockEditor({ ...blockEditor, flight, flightEdited: true })} />}
      {blockEditor.block.kind === "crew" && !data.positions.length && <p className="bcs-data-form-note">Позиції додаються в розділі «Позиції».</p>}
      {blockEditor.block.kind === "crew" && blockEditor.positionId && positionsById.get(blockEditor.positionId) && <p className="bcs-data-form-note">БРО: {blockEditor.block.bro || "—"}. Сектор роботи: {blockEditor.block.workSector || "—"}.</p>}
    </Modal>}

    {personEditor && <Modal title={attaching ? personEditor.source ? "Прикомандирований" : "Додати прикомандированого" : personEditor.source ? "Військовослужбовець" : "Додати військовослужбовця"} onClose={() => setPersonEditor(null)} onSubmit={savePerson}
      secondaryActions={sourceRow && personHasAnyData(sourceRow.person) && <button type="button" className="bcs-data-button bcs-data-delete" onClick={() => exclude(sourceRow)}>Виключити з БЧС</button>}>
      <div className="bcs-data-form-grid">
        <label className="bcs-attachment-toggle">
          <input type="checkbox" checked={attaching} onChange={(event) => {
            const attachment = event.target.checked;
            setPersonEditor({ ...personEditor, attachment, receivingUnit,
              blockId: !attachment && selectedPersonBlock?.kind === "attached" ? "" : personEditor.blockId });
          }} />
          Прикомандирований
        </label>
        <label className="bcs-count-toggle">
          <input type="checkbox" checked={!!personEditor.person.excludeFromCounts}
            onChange={(event) => changeCountExclusion(event.target.checked)} />
          Не враховувати в чисельності БЧС
        </label>
        {attaching ? <>
          <label className="bcs-data-field bcs-data-wide">
            <span>Звідки прикомандировано</span>
            <input aria-label="Звідки прикомандировано" value={personEditor.person.attachedFrom ?? ""}
              placeholder="Назва штатного підрозділу" required
              onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, attachedFrom: event.target.value } })} />
          </label>
          <AttachmentAssignment blocks={editingBlocks} unitOptions={unitOptions} unit={receivingUnit}
            crew={selectedPersonBlock?.kind === "crew" ? selectedPersonBlock.id : ""}
            onUnit={(unit) => setPersonEditor({ ...personEditor, attachment: true, receivingUnit: unit, blockId: "" })}
            onCrew={(blockId) => setPersonEditor({ ...personEditor, attachment: true, receivingUnit, blockId })} />
          {receivingDisabled && <small className="bcs-data-excluded bcs-data-wide">Цей підрозділ вимкнено. Картка залишиться в реєстрі поза поточним БЧС.</small>}
        </> : <div className="bcs-data-field bcs-data-wide"><span>Підрозділ</span>
          <CustomSelect portal ariaLabel="Підрозділ військовослужбовця" value={personEditor.blockId} options={destinations}
            onChange={(blockId) => {
              const selected = editingBlocks.find((item) => item.id === blockId);
              setPersonEditor({ ...personEditor, blockId, attachment: selected?.kind === "attached", receivingUnit: selected?.battalionUnit });
            }} />
          {personEditor.source && <small>Щоб перевести людину, оберіть інший підрозділ.</small>}
          {selectedPersonBlock?.battalionDisabled && <small className="bcs-data-excluded">Цей основний підрозділ вимкнено. Людина залишиться в довіднику, але не потрапить до БЧС.</small>}
        </div>}
        <label className="bcs-data-field"><span>Військове звання</span><CustomSelect portal ariaLabel="Військове звання" value={personEditor.person.rank} options={[{ value: "", label: "Не вказано" }, ...Array.from(new Set([...RANKS, ...(personEditor.person.rank ? [personEditor.person.rank] : [])])).map((value) => ({ value, label: value }))]} onChange={(rank) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, rank } })} /></label>
        <BcsExportTextField label="П.І.Б." value={personEditor.person.fullName}
          onChange={(fullName) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, fullName: formatFullName(fullName) } })} />
        <label className="bcs-data-field"><span>Позивний</span><input value={personEditor.person.callsign ?? ""} onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, callsign: event.target.value } })} /></label>
        <label className="bcs-data-field"><span>Телефон</span><input type="tel" value={personEditor.person.phone ?? ""} onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, phone: event.target.value } })} /></label>
        <BcsExportTextField label="Посада по штату" value={personEditor.person.position}
          onChange={(position) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, position } })} />
        <label className="bcs-data-field"><span>Індекс посади</span>
          <input aria-label="Індекс посади" placeholder="Наприклад, 001" value={personEditor.person.positionIndex ?? ""}
            onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, positionIndex: event.target.value } })} />
          <small>У межах підрозділу менші індекси йдуть першими, посади без індексу — в кінці.</small>
        </label>
        <label className="bcs-data-field"><span>Де знаходиться</span><CustomSelect portal ariaLabel="Де знаходиться військовослужбовець" value={personEditor.person.location} options={[{ value: "", label: "Не вказано" }, ...Array.from(new Set([...LOCATIONS, ...(personEditor.person.location ? [personEditor.person.location] : [])])).map((value) => ({ value, label: value }))]} onChange={(location) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, location } })} /></label>
        <HousingLocationField locations={editingData.housingLocations} value={personEditor.person.housingLocation}
          onChange={(housingLocation) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, housingLocation } })} />
        {inBattalion && reportDate !== undefined && <PersonServiceFields person={personEditor.person} reportDate={reportDate}
          onChange={(person) => setPersonEditor({ ...personEditor, person })} />}
        <label className="bcs-data-field bcs-data-wide"><span>Функціональні обов’язки</span><textarea rows={2} value={personEditor.person.duties} onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, duties: event.target.value } })} /></label>
        <label className="bcs-data-field bcs-data-wide"><span>Примітка</span><textarea rows={2} value={personEditor.person.note} onChange={(event) => setPersonEditor({ ...personEditor, person: { ...personEditor.person, note: event.target.value } })} /></label>
        {attaching && attachmentLabel(personEditor.person) && <small className="bcs-data-form-note bcs-data-wide">Автоматична примітка в БЧС — {attachmentLabel(personEditor.person)}</small>}
      </div>
      {selectedPersonBlock?.kind === "crew" && selectedPersonBlock.positionName && <p className="bcs-data-form-note">Позиція екіпажу — <strong>{selectedPersonBlock.positionName}</strong></p>}
      <p className="bcs-data-form-note">Для експорту потрібні звання, П.І.Б. та «Де знаходиться».</p>
    </Modal>}

    {moving && <MovePersonDialog data={{ ...editingData, blocks: editingBlocks }} row={moving} onClose={() => setMoving(null)}
      onMove={(id) => { if (transferRow(moving, id)) setMoving(null); }} />}

    {positionEditor && <Modal className="bcs-data-position-dialog" title={data.positions.some((position) => position.id === positionEditor.id) ? "Позиція" : "Додати позицію"} onClose={() => setPositionEditor(null)} onSubmit={savePosition}>
      <BcsPositionFields value={positionEditor} onChange={setPositionEditor} />
      {positionLinks(positionEditor.id).length > 0 && <p className="bcs-data-form-note">Зміни з’являться в картках пов’язаних екіпажів — {positionLinks(positionEditor.id).map((block) => block.name).join(", ")}.</p>}
    </Modal>}

    {confirmation && <Modal title={confirmation.title} onClose={() => setConfirmation(null)} submitLabel={confirmation.submitLabel ?? "Видалити"} destructive onSubmit={(event) => { event.preventDefault(); if (confirmation.confirm()) setConfirmation(null); }}><p className="bcs-data-confirmation-text">{confirmation.text}</p></Modal>}
  </section>;
}
