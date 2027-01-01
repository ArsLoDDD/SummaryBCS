import { commitInlinePaymentNames } from "./paymentAliases";
import { arrangeLegacyAttachments, attachmentLabel, tidyAttachmentBlocks, transferRosterCard } from "./bcsAttachments";
import BcsRankPanel from "./BcsRankPanel";
import CrewBcsSheet from "./CrewBcsSheet";
import { crewBcsModel, crewBcsName } from "./crewBcs";
import { changeCrewDay, type CrewBcsDays } from "./crewBcsDays";
import { bcsFileName } from "./bcsFileName";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type SetStateAction } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import WorkspaceCloseGuard from "./WorkspaceCloseGuard";
import { ArrowRightLeft, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Download, LoaderCircle, Minus, Plus, Trash2, Upload, Users } from "lucide-react";
import CustomSelect, { type CustomSelectOption } from "./CustomSelect";
import BattalionControls from "./BattalionControls";
import {
  BATTALION_UNITS, battalionNames, battalionOverview, changeBattalionSettings,
  enterBattalion, hasExistingStructure, leaveBattalion, restoredStrength,
} from "./battalion";
import BcsDataPanel, { type BcsDataNavigation, type BcsDataTab } from "./BcsDataPanel";
import { useEditorScroll, type EditorScrollMemory } from "./useEditorScroll";
import ReportDateControl from "./ReportDateControl";
import { DEFAULT_BATTALION_HEADING, validBattalionHeading } from "./bcsSettings";
import { isConfiguredBattalionHeading, restoreDocumentRequisites, type DocumentRequisites } from "./documentRequisites";
import { notifyTransient, TransientNotification } from "./notifications";
import { archiveDocument, enqueueArchive } from "./editorArchive";
import { readArchiveSettings, writeArchiveSettings, type EditorArchiveSettings } from "./editorArchiveSettings";
import { journalDate } from "./documentDate";
import { validCrewDate } from "./crewRegister";
import { BcsImportDialog, ImportCountExclusions, type PendingBattalionImport } from "./BcsImportDialog";
import { newCountExclusions, readWorkbook, summaryGroups } from "./bcsWorkbookImport";
import { recordServiceDay } from "./serviceHistory";
import { EditorDialog } from "./EditorDialog";
import {
  clearEditorSlot,
  normalizeEditorData,
  type EditorPersonnelRow,
  removeEditorBlock,
  updateEditorBlock,
  type BcsEditorData,
} from "./bcsEditorData";
import { restoreWorkspaceDraft, type RestoredWorkspace, type WorkspaceDraft } from "./bcsWorkspaceDraft";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";
import { registerWorkspaceFlush } from "./workspaceClose";
import { bcsTablePages } from "./bcsTablePages";
import { nameConflict, rosterConflict, rosterIndex } from "./rosterIdentity";
import RosterNameField from "./RosterNameField";
import { MovePersonDialog } from "./BlockRoster";
import { buildBcsSheetSummary } from "./bcsSummary";
import { reconcileCrewCommanders, type SharedEditorBridge } from "./editorShared";
import { crewFlightData, type CrewFlightData, type FlightPlanByBlock } from "./flightPlan";
import { completePbdReferenceData, editPbdReferenceData, type PbdReferenceCompletion, type PbdReferenceState, type PbdReferenceEdit, type PbdReferenceEditResult } from "./pbdReferences";
import { clampNumberStepperValue, parseNumberStepperInput } from "./numberStepper";
import { currentBcsPaymentDate, snapshotBcsPayments, type BcsPaymentSnapshot } from "./paymentSources";
import { adoptRestoredBcsAttendance, applyPaymentBcsEdit, commitPaymentBcsMetadata, confirmedPaymentBcsBinding, paymentBcsFingerprint, paymentBcsLiveSource, rebindPaymentBcsDate, type PaymentBcsLiveBinding } from "./paymentBcsLive";
import { emptyPaymentBcsAccounting, recordPaymentBcsAccounting } from "./paymentBcsAccounting";
import {
  BCS_HEADERS,
  BLOCK_TYPES,
  CREW_STATUSES,
  CREW_READINESS_OPTIONS,
  CREW_STRIP_OPTIONS,
  LOCATIONS,
  RANKS,
  STRUCTURE_TYPES,
  UAV_TYPES,
  createBattalionChild,
  createBlock,
  createDefaultCompanyBlocks,
  defaultBlockName,
  emptyPerson,
  formatBlockName,
  formatFullName,
  formatReportDateForExport,
  isSingletonBlockKind,
  isRequiredManagementBlock,
  missingRequiredPersonFields,
  normalizedSlots,
  orderedPersonSlots,
  peopleForExport,
  personHasAnyData,
  personKey,
  quickBlockTypesForStructure,
  reconcileBlocksForStructure,
  sortBlocksByBcsOrder,
  totalSlots,
  validateWorkspace,
  withDefaultBlockNames,
  type BlockKind,
  type PersonInput,
  type StructureBlock,
  type StructureType,
} from "./structure";

interface Props {
  variant: "template" | "editor";
  active?: boolean;
  view?: "bcs" | "data";
  onSharedState?: (bridge: SharedEditorBridge) => void;
  externalBusy?: boolean;
  dataTab?: BcsDataTab;
  onDataTabChange?: (tab: BcsDataTab) => void;
}

function tomorrow(): string {
  const value = new Date();
  value.setDate(value.getDate() + 1);
  const offset = value.getTimezoneOffset() * 60_000;
  return new Date(value.getTime() - offset).toISOString().slice(0, 10);
}

function messageFrom(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "Не вдалося створити файл.";
}

function formatDateForSheet(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value;
}

interface NumberStepperProps {
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}

function NumberStepper({ ariaLabel, value, min, max, onChange }: NumberStepperProps) {
  const [isEmpty, setIsEmpty] = useState(false);
  const apply = (next: number) => {
    setIsEmpty(false);
    onChange(clampNumberStepperValue(next, min, max));
  };

  return (
    <div className="number-stepper">
      <input
        aria-label={ariaLabel}
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        value={isEmpty ? "" : value}
        onChange={(event) => {
          const next = parseNumberStepperInput(event.target.value, min, max);
          if (next === null) setIsEmpty(true);
          else apply(next);
        }}
        onBlur={(event) => apply(parseNumberStepperInput(event.target.value, min, max) ?? min)}
      />
      <div className="number-stepper-controls">
        <button
          type="button"
          className="number-stepper-button"
          aria-label={`Збільшити: ${ariaLabel}`}
          disabled={value >= max}
          onClick={() => apply(value + 1)}
        >
          <ChevronUp size={12} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="number-stepper-button"
          aria-label={`Зменшити: ${ariaLabel}`}
          disabled={value <= min}
          onClick={() => apply(value - 1)}
        >
          <ChevronDown size={12} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

const EMPTY_BLOCKS: StructureBlock[] = [];
const TABLE_ZOOM_STEPS = [50, 60, 70, 80, 90, 100, 110, 125] as const;

export function BcsPersistenceState({ status, blocked, busy, warningCount = 0, onRetry, onWarnings }: {
  status: "saved" | "saving" | "error"; blocked: boolean; busy: boolean; warningCount?: number;
  onRetry: () => void; onWarnings: () => void;
}) {
  return <span><span className={blocked || status === "error" ? "autosave-error" : "autosave-status"}>{blocked ? "Збереження зупинено" : status === "saving" ? "Зберігаю зміни…" : status === "saved" ? "Зміни збережено" : "Не вдалося зберегти чернетку"}</span>
    {blocked && <button type="button" className="bcs-period-button" disabled={busy} onClick={onRetry}>Повторити відкриття</button>}
    {warningCount > 0 && <button type="button" className="bcs-period-button" onClick={onWarnings}>Зауваження імпорту: {warningCount}</button>}
  </span>;
}

function statusClass(status: string): string {
  if (status === "Працюючий") return "status-working";
  if (status === "Формується") return "status-forming";
  if (status === "Не активний") return "status-inactive";
  return "";
}

function blockTypeLabel(kind: BlockKind): string {
  return BLOCK_TYPES.find((item) => item.value === kind)?.label ?? "Блок";
}

function blockNameLabel(kind: BlockKind): string {
  if (kind === "crew") return "Назва екіпажу";
  if (kind === "department" || kind === "informationDepartment") return "Назва відділення";
  return "Назва блоку";
}

function blockNamePlaceholder(kind: BlockKind): string {
  if (kind === "crew") return "Введіть назву екіпажу";
  if (kind === "department" || kind === "informationDepartment") return "Введіть назву відділення";
  return "Введіть назву";
}

function blockNameIsSection(kind: BlockKind): boolean {
  return kind === "department"
    || kind === "informationDepartment"
    || kind === "independent"
    || kind === "custom";
}

function blockTableClass(kind: BlockKind): string {
  if (kind === "companyManagement") return "block-company-management";
  if (kind === "platoonManagement") return "block-platoon-management";
  if (kind === "attached") return "block-attached";
  if (kind === "operationalSubordination") return "block-operational";
  if (kind === "temporary" || kind === "temporaryActing") return "block-temporary";
  if (kind === "custom") return "block-other";
  if (kind === "unassigned") return "block-unassigned";
  return "block-section";
}

// Readiness is shown beside the status in the editor and after the hidden helpers in Excel.
const editorHeaders = BCS_HEADERS.flatMap((header) => header === "Статус Екіпажу" ? [header, "БГ"] : [header]);

function BcsColGroup() {
  return (
    <colgroup>
      <col className="bcs-col-section" />
      <col className="bcs-col-strip" />
      <col className="bcs-col-position-name" />
      <col className="bcs-col-bro" />
      <col className="bcs-col-sector" />
      <col className="bcs-col-crew-name" />
      <col className="bcs-col-actual" />
      <col className="bcs-col-official" />
      <col className="bcs-col-status" />
      <col className="bcs-col-readiness" />
      <col className="bcs-col-uav-name" />
      <col className="bcs-col-uav-type" />
      <col className="bcs-col-position" />
      <col className="bcs-col-rank" />
      <col className="bcs-col-name" />
      <col className="bcs-col-duties" />
      <col className="bcs-col-location" />
      <col className="bcs-col-note" />
    </colgroup>
  );
}

export default function BcsWorkspace({ variant, view, active = true, onSharedState, externalBusy = false, dataTab, onDataTabChange }: Props) {
  const isEditor = variant === "editor";
  const [unitName, setUnitName] = useState("");
  const [battalionHeading, setBattalionHeading] = useState(DEFAULT_BATTALION_HEADING);
  const [battalionHeadingConfigured, setBattalionHeadingConfigured] = useState(false);
  const [documentRequisites, setDocumentRequisites] = useState<DocumentRequisites>({});
  const changeBattalionHeading = useCallback((value: string) => {
    setBattalionHeading(value);
    setBattalionHeadingConfigured(true);
  }, []);
  const [reportDate, setReportDate] = useState(() => isEditor ? journalDate() : tomorrow());
  const [followToday, setFollowToday] = useState(isEditor);
  // undefined disables the mirror after a read error. null means no file yet.
  const previousSettings = useRef<string | null | undefined>(undefined);
  const fromArchivedWorkbook = useRef(false);
  const reportDateRef = useRef(reportDate);
  reportDateRef.current = reportDate;
  const externalBusyRef = useRef(externalBusy);
  externalBusyRef.current = externalBusy;
  const paymentAvailabilityRef = useRef({ ready: false, blocked: false, busy: false });
  const [structureType, setStructureType] = useState<StructureType>("company");
  const [authorizedStrength, setAuthorizedStrength] = useState(1);
  const [core, setCore] = useState<{ data: BcsEditorData; commanderByBlock: Record<string, string>; paymentRosterData?: BcsEditorData } & PaymentBcsLiveBinding>(() => ({
    data: normalizeEditorData(createDefaultCompanyBlocks(), {}),
    commanderByBlock: {},
    paymentMetadataPending: false,
    paymentAccounting: emptyPaymentBcsAccounting(),
  }));
  const { data: editorData, commanderByBlock } = core;
  const changeReportDate = useCallback((date: string) => {
    // The selected BCS day is its sole reporting date. Rebind only the last
    // committed data; text currently being typed must not become a new person.
    reportDateRef.current = date;
    setFollowToday(isEditor && date === journalDate());
    setReportDate(date);
    setCore((current) => {
      const binding = rebindPaymentBcsDate(current, date);
      return binding === current ? current : { ...current, ...binding };
    });
  }, [isEditor]);
  const [flightPlanByBlock, setFlightPlanByBlock] = useState<FlightPlanByBlock>({});
  const setCrewFlightData = useCallback((id: string, patch: Partial<CrewFlightData>) => {
    setFlightPlanByBlock((current) => ({ ...current, [id]: { ...crewFlightData(current[id]), ...patch } }));
  }, []);
  const applyEditorData = useCallback((update: SetStateAction<BcsEditorData>, publish: boolean, forceDay = false) => {
    // Bind the event's date before React executes the updater; later navigation
    // must not silently move attendance facts to a different day.
    const editDate = reportDateRef.current;
    const availability = paymentAvailabilityRef.current;
    const canPublish = availability.ready && !availability.blocked && !availability.busy;
    setCore((current) => {
      const data = typeof update === "function" ? update(current.data) : update;
      const binding = applyPaymentBcsEdit(current, current.data, data, editDate, publish && canPublish, forceDay && canPublish);
      return { ...current, ...binding, data, ...(publish && canPublish ? { paymentRosterData: data } : {}), commanderByBlock: reconcileCrewCommanders(current.data, data, current.commanderByBlock) };
    });
  }, []);
  const setEditorData = useCallback((update: SetStateAction<BcsEditorData>) => applyEditorData(update, true), [applyEditorData]);
  const commitPaymentMetadata = useCallback(() => {
    const availability = paymentAvailabilityRef.current;
    if (!availability.ready || availability.blocked || availability.busy) return;
    const editDate = reportDateRef.current;
    setCore((current) => {
      const data = current.paymentMetadataPending && current.paymentMetadataCommitReady
        ? commitInlinePaymentNames(current.paymentLiveData, current.data) : current.data;
      const binding = commitPaymentBcsMetadata(current, data, editDate);
      const canCommitRoster = !current.paymentMetadataPending || current.paymentMetadataCommitReady;
      const paymentRosterData = canCommitRoster ? data : current.paymentRosterData;
      return binding === current && paymentRosterData === current.paymentRosterData ? current : { ...current, ...binding, data, paymentRosterData };
    });
  }, []);
  const changeCommander = useCallback((blockId: string, key: string) => {
    setCore((current) => {
      const selected = { ...current.commanderByBlock };
      if (key) selected[blockId] = key;
      else delete selected[blockId];
      return { ...current, commanderByBlock: reconcileCrewCommanders(current.data, current.data, selected) };
    });
  }, []);
  const { blocks, peopleBySlot, positions, positionByBlock, housingLocations } = editorData;
  const [editorTab, setEditorTab] = useState<"bcs" | "data">("bcs");
  const currentView = view ?? editorTab;
  const [crewTab, setCrewTab] = useState(false);
  const [crewBcsDays, setCrewBcsDays] = useState<CrewBcsDays>({});
  const crewDay = crewBcsDays[reportDate];
  const [crewUnit, setCrewUnit] = useState("");
  const [crewWithPersonnel, setCrewWithPersonnel] = useState(false);
  const crewView = isEditor && currentView === "bcs" && crewTab;
  const { seniorUnitShortName, battalionShortName, regimentShortName } = documentRequisites;
  const crewSheet = useMemo(() => crewView && active
    ? crewBcsModel({ unitName, seniorUnitShortName, battalionShortName, regimentShortName, structureType, reportDate, data: editorData,
        flightPlanByBlock, day: crewDay, withPersonnel: crewWithPersonnel }, structureType === "battalion" ? crewUnit : "")
    : null, [active, crewView, unitName, seniorUnitShortName, battalionShortName, regimentShortName, reportDate, editorData, flightPlanByBlock, structureType, crewUnit, crewDay, crewWithPersonnel]);
  const dataNavigation = useRef<BcsDataNavigation | null>(null);
  const [scrollMemory] = useState<EditorScrollMemory>(() => new Map());
  const [sheetUnit, setSheetUnit] = useState("management");
  const [dataUnit, setDataUnit] = useState<string>();
  const selectedUnit = currentView === "data" ? dataUnit ?? sheetUnit : sheetUnit;
  useEffect(() => {
    if (active && currentView === "data" && structureType === "battalion" && dataUnit === undefined) {
      setDataUnit(sheetUnit);
    }
  }, [active, currentView, structureType, sheetUnit, dataUnit]);
  const [showAll, setShowAll] = useState(false);
  const [childKind, setChildKind] = useState<BlockKind>("independent");
  const [conversion, setConversion] = useState<{ type: StructureType; parent: string } | null>(null);
  const battalion = useMemo(() => structureType === "battalion" ? battalionOverview(editorData) : null,
    [structureType, editorData]);
  const group = battalion?.groups.find((item) => item.id === selectedUnit) ?? battalion?.groups[0];
  // The draft keeps every card. Exports and totals share the same included subset.
  const activeBlocks = battalion?.blocks ?? blocks;
  const tableBlocks = battalion && !showAll ? (group?.enabled ? group.children : EMPTY_BLOCKS) : activeBlocks;
  const [openBlocks, setOpenBlocks] = useState<Set<string>>(() => new Set());
  const [rosterAction, setRosterAction] = useState<{ kind: "move" | "clear"; row: EditorPersonnelRow } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changeDocumentRequisites = useCallback((next: DocumentRequisites) => {
    try { setDocumentRequisites(restoreDocumentRequisites(next)); }
    catch { setError("Перевірте реквізити документів: скоротіть надто довгий текст або приберіть неприпустимі символи."); }
  }, []);
  const [donePath, setDonePath] = useState("");
  const [notice, setNotice] = useState("");
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [battalionImport, setBattalionImport] = useState<PendingBattalionImport | null>(null);
  const [pendingImport, setPendingImport] = useState<{ restored: RestoredWorkspace; exclusions: string[] } | null>(null);
  const [draftLoadBlocked, setDraftLoadBlocked] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [retryDraftOpen, setRetryDraftOpen] = useState(false);
  const [importWarningsOpen, setImportWarningsOpen] = useState(false);
  const [draftReady, setDraftReady] = useState(false);
  const [draftStatus, setDraftStatus] = useState<"saved" | "saving" | "error">("saved");
  paymentAvailabilityRef.current = { ready: draftReady, blocked: draftLoadBlocked, busy };
  const [paymentSnapshot, setPaymentSnapshot] = useState<BcsPaymentSnapshot>();
  const [tableZoom, setTableZoom] = useState(80);
  const [pageIndex, setPageIndex] = useState(0);
  const tablePages = useMemo(() => bcsTablePages(tableBlocks), [tableBlocks]);
  const page = Math.min(pageIndex, Math.max(0, tablePages.length - 1));
  const visiblePage = tablePages[page];
  const sheetKey = `sheet-${structureType}-${showAll ? "all" : sheetUnit}-${page}`;
  const sheetScroll = useEditorScroll(scrollMemory, sheetKey);
  const saveQueue = useMemo(() => new WorkspaceSaveQueue((payload) =>
    invoke<void>("save_workspace_draft", { variant, payload }),
  ), [variant]);
  const latestDraftPayload = useRef("");
  const saveGeneration = useRef(0);
  const busyRef = useRef(false);
  busyRef.current = busy;

  const places = useMemo(() => totalSlots(blocks), [blocks]);
  const visiblePlaces = tableBlocks === blocks ? places : totalSlots(tableBlocks);
  const people = useMemo(() => peopleForExport(activeBlocks, peopleBySlot), [activeBlocks, peopleBySlot]);
  const exportBlocks = useMemo(() => withDefaultBlockNames(activeBlocks), [activeBlocks]);
  const workspaceValidationError = validateWorkspace(
    unitName,
    reportDate,
    structureType,
    authorizedStrength,
    exportBlocks,
  );
  const identities = useMemo(() => rosterIndex(editorData), [editorData]);
  const attachmentError = useMemo(() => {
    const validBlocks = new Set(blocks.filter((block) => block.kind === "crew" || block.kind === "attached").map((block) => block.id));
    return people.some((person) => person.attachedFrom && !validBlocks.has(person.blockId))
      ? "У «Даних» відкрийте «Прикомандировані» й уточніть розміщення людей поза блоком або екіпажем." : "";
  }, [blocks, people]);
  const rosterError = isEditor ? rosterConflict(editorData, identities) || attachmentError : "";
  const personValidation = useMemo(() => {
    const missing = new Set<string>();
    let incompleteCount = 0;
    if (isEditor) {
      people.forEach((person) => {
        if (!personHasAnyData(person)) return;
        const missingForPerson = missingRequiredPersonFields(person);
        if (missingForPerson.length > 0) incompleteCount += 1;
        missingForPerson.forEach((field) => missing.add(field));
      });
    }
    return { incompleteCount, missingFields: [...missing] };
  }, [isEditor, people]);
  const personValidationError = personValidation.incompleteCount > 0
    ? `Неповних карток: ${personValidation.incompleteCount}. Для кожного вкажіть: ${personValidation.missingFields.join(", ")}.`
    : "";
  const exportUnavailableReason = !validBattalionHeading(battalionHeading) ? "Перевірте назву старшого підрозділу в Даних: не більше 500 символів без переносів рядків." : rosterError || workspaceValidationError || personValidationError;
  const sheetSummary = useMemo(() => buildBcsSheetSummary(authorizedStrength, activeBlocks, peopleBySlot),
    [authorizedStrength, activeBlocks, peopleBySlot]);
  const tauriAvailable = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const pbdReferenceState = useRef<PbdReferenceState>({ data: editorData, flightPlanByBlock });
  pbdReferenceState.current = { data: editorData, flightPlanByBlock };
  const completePbdReferences = useCallback((request: PbdReferenceCompletion): PbdReferenceState => {
    if (!draftReady || draftLoadBlocked || busyRef.current) {
      throw new Error("Дані підрозділу ще не готові до змін. Дочекайтеся завантаження або завершіть поточну дію.");
    }
    const next = completePbdReferenceData(pbdReferenceState.current.data, pbdReferenceState.current.flightPlanByBlock, request);
    // Both parts are applied in the same React event batch and persisted in one
    // encrypted workspace. Return the result for an immediate report snapshot.
    pbdReferenceState.current = next;
    setEditorData(next.data);
    setFlightPlanByBlock(next.flightPlanByBlock);
    return next;
  }, [draftReady, draftLoadBlocked, setEditorData]);
  const editPbdReferences = useCallback((request: PbdReferenceEdit): PbdReferenceEditResult => {
    if (!isEditor || !draftReady || draftLoadBlocked || busyRef.current) {
      throw new Error("Довідники ще не готові до редагування. Дочекайтеся завантаження або завершіть поточну дію.");
    }
    const current = pbdReferenceState.current;
    const next = editPbdReferenceData(current.data, current.flightPlanByBlock, request);
    pbdReferenceState.current = next;
    setEditorData(next.data);
    setFlightPlanByBlock(next.flightPlanByBlock);
    return next;
  }, [isEditor, draftReady, draftLoadBlocked, setEditorData]);
  const paymentCaptureState = useRef({ date: reportDate, data: editorData });
  paymentCaptureState.current = { date: reportDate, data: editorData };
  const capturePaymentSnapshot = useCallback((): BcsPaymentSnapshot => {
    if (!isEditor || !draftReady || draftLoadBlocked || busyRef.current) {
      throw new Error("БЧС ще не готовий до підтвердження. Дочекайтеся завантаження або завершіть поточну дію.");
    }
    const current = paymentCaptureState.current;
    const snapshot = snapshotBcsPayments(current.date, current.data, "confirmed");
    setPaymentSnapshot(snapshot);
    setCore((previous) => previous.data === current.data
      ? { ...previous, ...confirmedPaymentBcsBinding(current.data, current.date, previous.paymentAccounting) }
      : previous);
    return snapshot;
  }, [isEditor, draftReady, draftLoadBlocked]);
  const draftPayload = useMemo(() => JSON.stringify({
    version: 1, unitName, battalionHeading, battalionHeadingConfigured, documentRequisites, reportDate,
    ...(structureType === "battalion" ? { battalionTotal: true } : {}),
    ...(isEditor ? { followToday } : {}), paymentDataDate: core.paymentDataDate ?? null, paymentDataFingerprint: core.paymentDataFingerprint, paymentAccounting: core.paymentAccounting, structureType, authorizedStrength,
    blocks, peopleBySlot, positions, positionByBlock, housingLocations, commanderByBlock, importWarnings, flightPlanByBlock,
    ...(Object.keys(crewBcsDays).length ? { crewBcsDays } : {}),
  } satisfies WorkspaceDraft), [isEditor, followToday, unitName, battalionHeading, battalionHeadingConfigured, documentRequisites, reportDate, core.paymentDataDate, core.paymentDataFingerprint, core.paymentAccounting, structureType, authorizedStrength, blocks, peopleBySlot, positions, positionByBlock, housingLocations, commanderByBlock, importWarnings, flightPlanByBlock, crewBcsDays]);
  latestDraftPayload.current = draftPayload;
  const paymentLiveSource = useMemo(() => isEditor ? paymentBcsLiveSource({ paymentDataDate: core.paymentDataDate, paymentLiveData: core.paymentLiveData }, draftReady, draftLoadBlocked) : undefined,
    [isEditor, core.paymentDataDate, core.paymentLiveData, draftReady, draftLoadBlocked]);
  const sharedState = useMemo<SharedEditorBridge>(() => ({
    unitName, battalionHeading, battalionHeadingConfigured, documentRequisites, reportDate, data: editorData, commanderByBlock, flightPlanByBlock, setCrewFlightData, completePbdReferences, editPbdReferences, paymentSnapshot, capturePaymentSnapshot, paymentLiveSource, paymentRosterData: core.paymentRosterData, paymentAccounting: core.paymentAccounting,
    ready: draftReady, blocked: draftLoadBlocked, busy,
    setUnitName, setReportDate: changeReportDate,
  }), [unitName, battalionHeading, battalionHeadingConfigured, documentRequisites, reportDate, editorData, commanderByBlock, draftReady, draftLoadBlocked, busy, flightPlanByBlock, setCrewFlightData, completePbdReferences, editPbdReferences, paymentSnapshot, capturePaymentSnapshot, paymentLiveSource, core.paymentRosterData, core.paymentAccounting, changeReportDate]);
  useEffect(() => {
    onSharedState?.(sharedState);
  }, [onSharedState, sharedState]);
  const notification: { kind: "error" | "success"; text: string } | null = error
    ? { kind: "error", text: error }
    : donePath
      ? { kind: "success", text: `Файл збережено: ${donePath}` }
      : notice
        ? { kind: "success", text: notice }
        : draftStatus === "error" && !draftLoadBlocked
          ? { kind: "error", text: "Не вдалося зберегти чернетку." }
          : null;

  const structureOptions = STRUCTURE_TYPES.filter((item) => isEditor || item.value !== "battalion") as ReadonlyArray<CustomSelectOption<StructureType>>;
  const statusOptions = [
    ...CREW_STATUSES.map((value) => ({ value, label: value })),
    ...[...new Set(blocks.map((block) => block.status).filter((value) => value && !CREW_STATUSES.some((status) => status === value)))].map((value) => ({ value, label: `${value} (невідоме значення)`, disabled: true })),
  ];
  const uavOptions = [
    ...UAV_TYPES.map((value) => ({ value, label: value })),
    ...[...new Set(blocks.map((block) => block.uavType).filter((value) => value && !UAV_TYPES.some((type) => type === value)))].map((value) => ({ value, label: `${value} (невідоме значення)`, disabled: true })),
  ];
  const rankOptions = [
    { value: "", label: "Не вказано" },
    ...RANKS.map((value) => ({ value, label: value })),
    ...[...new Set(people.map((person) => person.rank).filter((value) => value && !RANKS.some((rank) => rank === value)))].map((value) => ({ value, label: value, disabled: true })),
  ];
  const locationOptions = [
    { value: "", label: "Не вказано" },
    ...LOCATIONS.map((value) => ({ value, label: value })),
    ...[...new Set(people.map((person) => person.location).filter((value) => value && !LOCATIONS.includes(value)))].map((value) => ({ value, label: `${value} (невідоме значення)`, disabled: true })),
  ];
  const applySettings = useCallback((draft: EditorArchiveSettings) => {
    setUnitName(draft.unitName);
    setBattalionHeading(draft.battalionHeading ?? DEFAULT_BATTALION_HEADING);
    setBattalionHeadingConfigured(isConfiguredBattalionHeading(draft.battalionHeading, draft.battalionHeadingConfigured));
    setDocumentRequisites(restoreDocumentRequisites(draft.documentRequisites));
  }, []);
  const applyRestoredWorkspace = useCallback(({ draft, data }: RestoredWorkspace) => {
    applySettings(draft);
    setPageIndex(0);
    const today = journalDate();
    // Infer the mode of a legacy draft without changing the date it saved.
    const follows = isEditor && validCrewDate(draft.reportDate) && draft.reportDate <= today
      && (draft.followToday ?? draft.reportDate === today);
    setFollowToday(follows);
    setReportDate(follows ? today : draft.reportDate);
    setStructureType(draft.structureType);
    dataNavigation.current = null;
    scrollMemory.clear();
    setCrewUnit("");
    setCrewWithPersonnel(false);
    setDataUnit(undefined);
    setSheetUnit(data.blocks.find((block) => block.battalionUnit && !block.battalionDisabled)?.battalionUnit ?? "management");
    setShowAll(false);
    setChildKind("independent");
    setConversion(null);
    setAuthorizedStrength(restoredStrength(draft));
    if (draft.structureType === "battalion" && !draft.battalionTotal && draft.authorizedStrength > 0) {
      notifyTransient("warning", "Попередній БЧС містив суму окремих підрозділів. Вкажіть загальний штат батальйону перед експортом.");
    }
    // If the calendar advanced without an attendance edit, retain the last
    // confirmed day across further restarts. Legacy bindings stay unchanged.
    const attendanceDay = follows && draft.followToday && draft.paymentDataDate && draft.paymentDataDate < draft.reportDate
      ? draft.paymentDataDate : draft.reportDate;
    let roster = data;
    let fingerprint = draft.paymentDataFingerprint;
    if (isEditor && Object.values(data.peopleBySlot).some((person) => person.attachedFrom)) {
      try {
        roster = arrangeLegacyAttachments(data);
        // Old payment snapshots derived categories from the block only. Migrate
        // a matching snapshot, but never confirm a partially typed card.
        if (fingerprint && (fingerprint === paymentBcsFingerprint(data) || fingerprint === paymentBcsFingerprint({
          ...data, peopleBySlot: Object.fromEntries(Object.entries(data.peopleBySlot).map(([key, person]) => [key, { ...person, attachedFrom: undefined }])),
        }))) fingerprint = paymentBcsFingerprint(roster);
      } catch (cause) { notifyTransient("warning", messageFrom(cause)); }
    }
    const restored = adoptRestoredBcsAttendance(roster, draft.paymentDataDate, attendanceDay, fingerprint, draft.paymentAccounting ?? emptyPaymentBcsAccounting());
    setCore({ data: restored.data, commanderByBlock: reconcileCrewCommanders(data, restored.data, draft.commanderByBlock ?? {}), ...restored.binding, ...(!restored.binding.paymentMetadataPending ? { paymentRosterData: restored.data } : {}) });
    setImportWarnings(draft.importWarnings ?? []);
    setFlightPlanByBlock(draft.flightPlanByBlock ?? {});
    setCrewBcsDays(draft.crewBcsDays ?? {});
  }, [applySettings, isEditor, scrollMemory]);

  function changeTableZoom(direction: -1 | 1) {
    const currentIndex = TABLE_ZOOM_STEPS.findIndex((value) => value === tableZoom);
    const fallbackIndex = TABLE_ZOOM_STEPS.findIndex((value) => value >= tableZoom);
    const baseIndex = currentIndex >= 0 ? currentIndex : Math.max(0, fallbackIndex);
    const nextIndex = Math.min(
      TABLE_ZOOM_STEPS.length - 1,
      Math.max(0, baseIndex + direction),
    );
    setTableZoom(TABLE_ZOOM_STEPS[nextIndex]);
  }

  useEffect(() => {
    if (!tauriAvailable) {
      setDraftReady(true);
      return;
    }
    setDraftReady(false);
    previousSettings.current = undefined;
    fromArchivedWorkbook.current = false;
    let disposed = false;
    void invoke<string | null>("load_workspace_draft", { variant })
      .then(async (payload) => {
        if (disposed) return;
        if (payload === null && loadAttempt > 0) throw new Error("Збережену чернетку не знайдено. Можна імпортувати БЧС із файла.");
        // A damaged draft must never be mistaken for a new profile. Restore
        // the day's workbook only when there is no encrypted draft at all.
        let raw: WorkspaceDraft | undefined;
        if (payload !== null) raw = JSON.parse(payload);
        else if (isEditor) {
          const imported = await invoke<Record<string, unknown> | null>("editor_archive_latest_bcs");
          if (disposed) return;
          if (imported !== null) {
            const recovered = restoreWorkspaceDraft({ ...imported, importWarnings: imported.warnings });
            if (!recovered) throw new Error("Не вдалося відновити останню таблицю БЧС з архіву.");
            // The last confirmed roster on a new profile is empty. Reading
            // an archived sheet is not an explicit confirmation of attendance.
            const today = journalDate();
            raw = { ...recovered.draft, reportDate: today, followToday: true, paymentDataDate: null,
              paymentDataFingerprint: paymentBcsFingerprint(normalizeEditorData([], {})) };
            fromArchivedWorkbook.current = recovered.draft.reportDate === today;
          }
        }
        const restored = raw === undefined ? null : restoreWorkspaceDraft(raw);
        if (raw !== undefined && !restored) throw new Error("Збережені дані мають невідомий або пошкоджений формат.");
        if (isEditor) {
          try {
            const previous = await invoke<string | null>("editor_settings_read");
            if (disposed) return;
            const settings = readArchiveSettings(previous, raw ?? { unitName: "" }, payload !== null);
            previousSettings.current = previous;
            if (restored) restored.draft = { ...restored.draft, ...settings };
            else applySettings(settings);
          } catch (cause) {
            if (disposed) return;
            notifyTransient("warning", "Резервне збереження налаштувань призупинено. " + messageFrom(cause));
          }
        }
        if (restored) applyRestoredWorkspace(restored);
        setDraftLoadBlocked(false);
      })
      .catch((cause) => {
        if (disposed) return;
        setDraftLoadBlocked(true);
        setDraftStatus("error");
        setError(`${messageFrom(cause)} Початкову чернетку збережено без змін.`);
      })
      .finally(() => {
        if (!disposed) setDraftReady(true);
      });
    return () => {
      disposed = true;
    };
  }, [tauriAvailable, variant, isEditor, applyRestoredWorkspace, applySettings, loadAttempt]);

  const archiveReady = tauriAvailable && isEditor && draftReady && !draftLoadBlocked;
  useEffect(() => {
    if (!archiveReady || previousSettings.current === undefined) return;
    const settings = { unitName, battalionHeading, battalionHeadingConfigured, documentRequisites };
    enqueueArchive("settings", async () => {
      const before = previousSettings.current;
      if (before === undefined) return;
      const payload = writeArchiveSettings(settings, before);
      if (payload === before) return;
      await invoke<void>("editor_settings_write", { payload });
      previousSettings.current = payload;
    });
  }, [archiveReady, unitName, battalionHeading, battalionHeadingConfigured, documentRequisites]);

  useEffect(() => {
    if (!archiveReady || !followToday) return;
    function synchronizeDay() {
      if (busyRef.current || externalBusyRef.current) return;
      const next = journalDate();
      // Do not rebind attendance or move a manually selected historical date.
      if (next > reportDateRef.current) {
        reportDateRef.current = next;
        setReportDate(next);
      }
    }
    const timer = window.setInterval(synchronizeDay, 30_000);
    window.addEventListener("focus", synchronizeDay);
    document.addEventListener("visibilitychange", synchronizeDay);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", synchronizeDay);
      document.removeEventListener("visibilitychange", synchronizeDay);
    };
  }, [archiveReady, followToday]);

  const archiveInput = useMemo(() => ({
    unitName: unitName.trim(), structureType, authorizedStrength, blocks: exportBlocks, people, housingLocations: housingLocations ?? [], heading: battalionHeading,
  }), [unitName, structureType, authorizedStrength, exportBlocks, people, housingLocations, battalionHeading]);
  const lastArchiveInput = useRef<typeof archiveInput | null>(null);
  useEffect(() => {
    if (!archiveReady) return;
    const changed = lastArchiveInput.current !== null && lastArchiveInput.current !== archiveInput;
    lastArchiveInput.current = archiveInput;
    // Opening an existing workbook or browsing other dates must not replace
    // an archived day with a freshly rendered copy of another day's data.
    if (fromArchivedWorkbook.current) { fromArchivedWorkbook.current = false; return; }
    if (!changed && reportDate !== journalDate()) return;
    if (exportUnavailableReason || !validCrewDate(reportDate)) return;
    const { heading, ...request } = archiveInput;
    archiveDocument("bcs:" + reportDate, { kind: "bcs", date: reportDate, heading,
      request: { ...request, reportDate: formatReportDateForExport(reportDate) } });
  }, [archiveReady, archiveInput, exportUnavailableReason, reportDate]);

  useEffect(() => {
    if (!tauriAvailable || !draftReady || draftLoadBlocked) return;
    const generation = ++saveGeneration.current;
    setDraftStatus("saving");
    void saveQueue.enqueue(draftPayload)
      .then(() => { if (generation === saveGeneration.current) setDraftStatus("saved"); })
      .catch(() => { if (generation === saveGeneration.current) setDraftStatus("error"); });
  }, [tauriAvailable, draftReady, draftLoadBlocked, draftPayload, saveQueue]);

  useEffect(() => {
    if (!tauriAvailable) return;
    return registerWorkspaceFlush(async () => {
      if (busyRef.current) throw new Error("Триває робота з файлом БЧС. Дочекайтеся завершення імпорту або експорту.");
      if (!draftReady || draftLoadBlocked) return;
      await saveQueue.enqueue(latestDraftPayload.current);
      await saveQueue.flush();
    });
  }, [tauriAvailable, draftReady, draftLoadBlocked, saveQueue]);

  useEffect(() => {
    if (!donePath) return;
    const timeout = window.setTimeout(() => setDonePath(""), 10_000);
    return () => window.clearTimeout(timeout);
  }, [donePath]);

  useEffect(() => {
    if (!error) return;
    const timeout = window.setTimeout(() => setError(""), 10_000);
    return () => window.clearTimeout(timeout);
  }, [error]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 10_000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  function updateBlock<K extends keyof StructureBlock>(id: string, field: K, value: StructureBlock[K]) {
    try {
      applyEditorData(updateEditorBlock(editorData, id, { [field]: value }), field !== "name");
    } catch (cause) {
      setError(messageFrom(cause));
    }
  }

  function updateOfficialSlots(id: string, value: number) {
    const slots = Number.isFinite(value) ? Math.min(2_000, Math.max(1, Math.trunc(value))) : 1;
    updateBlock(id, "slots", slots);
  }

  function blockExists(kind: BlockKind, exceptId?: string): boolean {
    const parent = exceptId ? blocks.find((block) => block.id === exceptId)?.battalionUnit : group?.id;
    return blocks.some((block) => block.kind === kind && block.id !== exceptId
      && (!battalion || block.battalionUnit === parent));
  }

  function selectUnit(id: string) {
    if (currentView === "data") {
      setDataUnit(id);
      return;
    }
    setSheetUnit(id);
    setChildKind("independent");
    setPageIndex(0);
    setShowAll(false);
  }

  function applyConversion(type: StructureType, parent: string) {
    try {
      const next = type === "battalion"
        ? enterBattalion(editorData, parent, authorizedStrength)
        : leaveBattalion(editorData, type);
      setAuthorizedStrength(type === "battalion" ? 0 : Math.max(1, authorizedStrength));
      setEditorData(next);
      setStructureType(type);
      setDataUnit(undefined);
      selectUnit(parent || "management");
      setConversion(null);
      setError("");
    } catch (cause) {
      setError(messageFrom(cause));
    }
  }

  function changeStructureType(value: StructureType) {
    if (value === structureType) return;
    if (value === "battalion" || battalion) {
      if (value === "battalion" && !hasExistingStructure(editorData, authorizedStrength)) {
        applyConversion(value, "management");
      } else {
        setConversion({ type: value, parent: "" });
      }
      return;
    }
    if (value === "platoon" && blocks.some((block) => block.kind === "companyManagement"
      && Array.from({ length: normalizedSlots(block.slots) }, (_, index) =>
        peopleBySlot[personKey(block.id, index)],
      ).some((person) => person && personHasAnyData(person)))) {
      setError("Спочатку перенесіть людей з управління роти в інші підрозділи у вкладці «Дані».");
      return;
    }
    setStructureType(value);
    setEditorData(normalizeEditorData(
      reconcileBlocksForStructure(value, blocks), peopleBySlot, positions, positionByBlock, housingLocations,
    ));
  }

  function addBlock(kind: BlockKind) {
    if (kind === "unassigned" || isRequiredManagementBlock(structureType, kind)) return;
    if (structureType === "platoon" && kind === "companyManagement") return;
    if (isSingletonBlockKind(kind) && blockExists(kind)) return;
    const added = group ? createBattalionChild(group.id, kind, group.children[0]) : createBlock(kind);
    if (blocks.length >= 2_000 || places + added.slots > 20_000) {
      setError("У структурі може бути до 2 000 блоків і до 20 000 місць.");
      return;
    }
    const next = normalizeEditorData(
      sortBlocksByBcsOrder([...blocks, added]), peopleBySlot, positions, positionByBlock, housingLocations,
    );
    setEditorData(next);
    if (currentView === "data") return;
    if (group) {
      setShowAll(false);
      setChildKind("independent");
    }
    const shown = group ? next.blocks.filter((block) => block.battalionUnit === group.id) : next.blocks;
    const addedPage = bcsTablePages(shown).findIndex(({ segments }) =>
      segments.some(({ block }) => block.id === added.id));
    if (addedPage >= 0) setPageIndex(addedPage);
  }

  function changeBlockKind(id: string, kind: BlockKind) {
    const currentBlock = blocks.find((block) => block.id === id);
    if (currentBlock && isRequiredManagementBlock(structureType, currentBlock.kind)) return;
    if (kind === "unassigned" || isRequiredManagementBlock(structureType, kind)) return;
    if (structureType === "platoon" && kind === "companyManagement") return;
    if (isSingletonBlockKind(kind) && blockExists(kind, id)) {
      setError("Такий одиничний блок уже є у структурі.");
      return;
    }
    setError("");
    try {
      setEditorData(updateEditorBlock(editorData, id, {
        kind,
        name: formatBlockName(kind, defaultBlockName(kind)),
      }));
    } catch (cause) {
      setError(messageFrom(cause));
    }
  }

  function removeBlock(id: string) {
    const currentBlock = blocks.find((block) => block.id === id);
    if (currentBlock && isRequiredManagementBlock(structureType, currentBlock.kind)) return;
    if (currentBlock?.battalionUnit && blocks.filter((item) => item.battalionUnit === currentBlock.battalionUnit).length < 2) {
      setError("Залиште хоча б один внутрішній підрозділ або вимкніть основний підрозділ.");
      return;
    }
    const hasPeople = currentBlock && Array.from({ length: normalizedSlots(currentBlock.slots) }, (_, index) =>
      peopleBySlot[personKey(id, index)],
    ).some((person) => person && personHasAnyData(person));
    if (hasPeople) {
      setError("Спочатку переведіть або виключіть усіх людей із цього підрозділу.");
      return;
    }
    setEditorData(removeEditorBlock(editorData, id));
  }

  function updatePerson(
    blockId: string,
    index: number,
    field: keyof Omit<PersonInput, "blockId" | "excludeFromCounts">,
    value: string,
  ) {
    if (blocks.find((block) => block.id === blockId)?.kind === "unassigned") {
      setError("Спочатку оберіть підрозділ для цієї людини через «Перемістити».");
      return;
    }
    const key = personKey(blockId, index);
    const nextValue = field === "fullName" ? formatFullName(value) : value;
    if (battalion && field === "location") {
      try {
        const person = peopleBySlot[key] ?? emptyPerson(blockId);
        const updated = recordServiceDay(person, reportDate, nextValue, "bcs");
        applyEditorData((current) => ({
          ...current, peopleBySlot: { ...current.peopleBySlot, [key]: { ...(current.peopleBySlot[key] ?? person), blockId,
            location: nextValue, serviceHistory: updated.serviceHistory } },
        }), true, true);
      } catch (cause) { setError(messageFrom(cause)); }
      return;
    }
    applyEditorData((current) => ({
      ...current,
      peopleBySlot: {
        ...current.peopleBySlot,
        [key]: { ...(current.peopleBySlot[key] ?? emptyPerson(blockId)), [field]: nextValue },
      },
    }), field === "location" || field === "rank", field === "location");
  }

  function applyRosterAction(destination?: string | null) {
    if (!rosterAction) return;
    const { row, kind } = rosterAction;
    try {
      if (editorData.peopleBySlot[row.key] !== row.person) throw new Error("Дані змінилися. Повторно оберіть людину.");
      const source = { blockId: row.block.id, index: row.index };
      if (kind === "move" && destination === undefined) throw new Error("Виберіть підрозділ для переведення.");
      const next = destination !== undefined ? transferRosterCard(editorData, row, destination)
        : clearEditorSlot(editorData, source.blockId, source.index);
      setEditorData(tidyAttachmentBlocks(next));
      setRosterAction(null);
    } catch (error) { setError(messageFrom(error)); }
  }

  async function applyWorkbookImport(restored: RestoredWorkspace, before?: string, sourceDate = restored.draft.reportDate) {
    if (busyRef.current && before !== undefined) return;
    setPendingImport(null);
    setBattalionImport(null);
    if (before !== undefined && before !== latestDraftPayload.current) {
      setError("За час перегляду БЧС змінився. Повторно виберіть файл для перевірки змін.");
      return;
    }
    setBusy(true);
    setError("");
    setDonePath("");
    try {
      if (!draftLoadBlocked) {
        await saveQueue.enqueue(latestDraftPayload.current);
        await saveQueue.flush();
      }
      const backupPath = await invoke<string | null>("backup_workspace_draft", { variant });
      // An explicit dated workbook import is a committed BCS, unlike ordinary
      // startup restoration of an old draft whose first edit date is unknown.
      const paymentAccounting = recordPaymentBcsAccounting(core.paymentAccounting, restored.data, sourceDate, before ? editorData : undefined);
      const imported = { ...restored, draft: { ...restored.draft, paymentAccounting } };
      const payload = JSON.stringify(imported.draft);
      if (new TextEncoder().encode(payload).length > 20 * 1024 * 1024) throw new Error("Після імпорту дані перевищать 20 МБ. Попередню чернетку збережено.");
      if (!restoreWorkspaceDraft(imported.draft)) throw new Error("Нову чернетку не вдалося перевірити. Імпорт скасовано.");
      if (before !== undefined && before !== latestDraftPayload.current) throw new Error("БЧС змінився. Повторіть імпорт.");
      await saveQueue.enqueue(payload);
      await saveQueue.flush();
      applyRestoredWorkspace(imported);
      setDraftLoadBlocked(false);
      setDraftReady(true);
      setDraftStatus("saved");
      setEditorTab("data");
      if (before) onDataTabChange?.("people");
      const summary = before
        ? `БЧС за ${formatDateForSheet(sourceDate)} опрацьовано. У батальйоні ${Array.from(rosterIndex(restored.data).byName.values()).filter((key) => !restored.data.peopleBySlot[key].excludeFromCounts).length} осіб.`
        : `Імпортовано: ${totalSlots(restored.data.blocks)} місць, ${restored.data.blocks.length} підрозділів, ${restored.data.positions.length} позицій.`;
      setNotice(summary + (backupPath ? " Попередню чернетку збережено в резервній копії." : ""));
    } catch (cause) {
      setError(messageFrom(cause));
    } finally {
      setBusy(false);
    }
  }

  async function importWorkbook() {
    if (!tauriAvailable || busy) return;
    try {
      const selected = await open({ title: "Імпортувати БЧС підрозділу або зведений БЧС", multiple: false,
        filters: [{ name: "БЧС Excel", extensions: ["xlsx"] }],
      });
      if (typeof selected !== "string") return;
      setBusy(true);
      setError("");
      const imported = await invoke<Record<string, unknown>>("import_bcs_editor", { path: selected });
      setBusy(false);
      if (battalion || imported.structureType === "battalion" || imported.summaryUnits !== undefined) {
        const before = latestDraftPayload.current;
        const current = restoreWorkspaceDraft(JSON.parse(before));
        if (!current) throw new Error("Перевірте поточні дані редактора перед імпортом.");
        setBattalionImport({ raw: imported, current, groups: summaryGroups(imported), before });
        return;
      }
      const restored = readWorkbook(imported, [], editorData);
      const hasCurrentData = unitName.trim() || battalion || Object.values(peopleBySlot).some(personHasAnyData) || positions.length > 0 || !!housingLocations?.length || draftLoadBlocked;
      const exclusions = newCountExclusions(editorData, restored.data);
      if (hasCurrentData || exclusions.length) setPendingImport({ restored, exclusions });
      else await applyWorkbookImport(restored);
    } catch (cause) {
      setError(messageFrom(cause));
      setBusy(false);
    }
  }

  async function exportWorkbook() {
    if (busyRef.current || externalBusyRef.current || !draftReady) return;
    if (!tauriAvailable) {
      setError("Для збереження Excel відкрийте настільну програму.");
      return;
    }
    const reason = crewSheet?.issue ?? exportUnavailableReason;
    if (reason) {
      setDonePath("");
      setError(reason);
      return;
    }

    // Guard the dialog as well as the file write. A second click must not
    // start another picker while the first one is awaiting native code.
    busyRef.current = true;
    setBusy(true);
    setError("");
    setDonePath("");
    const exportedData = editorData;
    const exportedDate = reportDate;
    let stage = "зберегти чернетку";
    try {
      if (!draftLoadBlocked) {
        await saveQueue.enqueue(latestDraftPayload.current);
        await saveQueue.flush();
        setDraftStatus("saved");
      }
      stage = "відкрити вікно збереження Excel";
      const outputPath = await save({
        title: crewSheet ? "Зберегти БЧС екіпажів" : isEditor ? "Зберегти заповнений БЧС" : "Зберегти шаблон БЧС",
        defaultPath: crewSheet ? crewBcsName(crewSheet.unitName, exportedDate) : bcsFileName("editor", unitName, exportedDate),
        filters: [{ name: "Excel", extensions: ["xlsx"] }],
      });
      if (!outputPath) return;
      stage = "зберегти Excel";
      if (crewSheet) {
        // Exporting crews must not confirm a personnel/payroll snapshot.
        const request = { unitName: crewSheet.unitName, reportDate: exportedDate, sections: crewSheet.sections,
          footerLabel: crewSheet.footerLabel, outputPath };
        setDonePath(await invoke<string>("export_crew_bcs", { request }));
        return;
      }
      const baseRequest = {
        unitName: unitName.trim(), reportDate: formatReportDateForExport(exportedDate),
        structureType, authorizedStrength, blocks: exportBlocks, outputPath,
      };
      const saved = await invoke<string>(isEditor ? "export_filled_bcs" : "export_bcs_template", {
        request: isEditor ? { ...baseRequest, people, housingLocations: housingLocations ?? [] } : baseRequest, battalionHeading,
      });
      setDonePath(saved);
      if (isEditor) {
        try {
          if (exportedDate <= currentBcsPaymentDate()) {
            const source = battalion ? { ...exportedData, blocks: activeBlocks } : exportedData;
            setPaymentSnapshot(snapshotBcsPayments(exportedDate, source, "export"));
          }
          if (reportDateRef.current === exportedDate) {
            // Never run a fallible clone or fingerprint in a React state updater.
            const binding = confirmedPaymentBcsBinding(exportedData, exportedDate, core.paymentAccounting);
            setCore((current) => current.data === exportedData && current.paymentAccounting === core.paymentAccounting
              ? { ...current, ...binding } : current);
          }
        } catch (cause) {
          notifyTransient("warning", `БЧС збережено, але джерело виплат не підтверджено. ${messageFrom(cause)}`);
        }
      }
    } catch (cause) {
      if (stage === "зберегти чернетку") setDraftStatus("error");
      setError(`Не вдалося ${stage}. ${messageFrom(cause)}`);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const transientFeedback = <>
    {notification && <TransientNotification kind={notification.kind} message={notification.text} />}
    {importWarnings.length > 0 && <TransientNotification kind="warning" message={`У файлі БЧС є зауваження: ${importWarnings.length}. ${importWarnings[0].slice(0, 240)} Переглянути всі можна через «Зауваження імпорту».`} />}
  </>;
  if (isEditor && !active) return transientFeedback;
  const recoveryDialogs = <>
    {retryDraftOpen && <EditorDialog title="Повторно відкрити чернетку?" onClose={() => setRetryDraftOpen(false)} onSubmit={(event) => { event.preventDefault(); setRetryDraftOpen(false); setLoadAttempt((current) => current + 1); }} submitLabel="Відкрити повторно">
      <p>Поточні незбережені зміни у вікні буде замінено даними чернетки. Початковий файл не змінюється.</p>
    </EditorDialog>}
    {importWarningsOpen && <EditorDialog title="Зауваження до імпортованого БЧС" onClose={() => setImportWarningsOpen(false)} onSubmit={(event) => { event.preventDefault(); setImportWarningsOpen(false); }} showCancel={false} submitLabel="Зрозуміло">
      <ul>{importWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
    </EditorDialog>}
  </>;
  const persistenceState = <BcsPersistenceState status={draftStatus} blocked={draftLoadBlocked} busy={busy || !draftReady} warningCount={importWarnings.length} onRetry={() => setRetryDraftOpen(true)} onWarnings={() => setImportWarningsOpen(true)} />;

  const battalionControls = battalion && group ? <BattalionControls
    value={group.id} overview={battalion} select={selectUnit} data={editorData}
    onReorder={(next, unitId) => {
      setEditorData(next);
      if (currentView === "data") {
        setDataUnit(unitId);
        return;
      }
      setPageIndex(0);
      setSheetUnit(unitId);
      setChildKind("independent");
    }}
    change={(id, patch) => setEditorData((current) => changeBattalionSettings(current, id, patch))}
    onInclude={(enabled) => setEditorData((current) => ({
      ...current,
      blocks: current.blocks.map((block) => block.battalionUnit && enabled.has(block.battalionUnit) === !!block.battalionDisabled
        ? { ...block, battalionDisabled: !enabled.has(block.battalionUnit) } : block),
    }))}
    showAll={showAll} onShowAll={currentView === "bcs" ? (value) => {
      setPageIndex(0);
      setShowAll(value);
    } : undefined}
  /> : null;

  if (isEditor) {
    return (
      <main className="app-shell workspace-shell editor-sheet-shell" data-view={currentView} onBlurCapture={(event) => {
        if (!crewSheet && (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) commitPaymentMetadata();
      }}>
        {transientFeedback}
        {recoveryDialogs}
        {(busy || !draftReady) && <div className="bcs-working-overlay" role="status"><LoaderCircle className="spin" size={24} /><span>{!draftReady ? "Відкриваю збережені дані…" : "Зберігаю та перевіряю дані…"}</span></div>}
        {conversion && <EditorDialog title="Змінити тип структури?" className="editor-confirm-dialog"
          submitLabel={conversion.type === "battalion" ? "Перенести" : "Змінити структуру"}
          submitDisabled={conversion.type === "battalion" && !conversion.parent}
          onClose={() => setConversion(null)}
          onSubmit={(event) => { event.preventDefault(); applyConversion(conversion.type, conversion.parent); }}>
          {conversion.type === "battalion" ? <>
            <p>Виберіть основний підрозділ батальйону, до якого перенести всі поточні блоки й людей. Загальний штат батальйону вкажіть окремо.</p>
            <div className="field"><span>Основний підрозділ</span>
              <CustomSelect portal ariaLabel="Основний підрозділ" value={conversion.parent}
                options={BATTALION_UNITS.map(({ id, name }) => ({ value: id, label: name }))}
                onChange={(parent) => setConversion({ ...conversion, parent })} />
            </div>
          </> : <p>До БЧС увійдуть усі люди, зокрема з вимкнених підрозділів. Перевірте штат нової структури. Групування за основними підрозділами й позначки включення буде втрачено.</p>}
        </EditorDialog>}
        {battalionImport && <BcsImportDialog pending={battalionImport} onClose={() => setBattalionImport(null)}
          onApply={({ restored }) => void applyWorkbookImport(restored, battalionImport.before, String(battalionImport.raw.reportDate))} />}
        {pendingImport && <EditorDialog title="Імпортувати БЧС?" className="editor-confirm-dialog"
          submitLabel={pendingImport.exclusions.length ? "Погодити й імпортувати" : "Імпортувати"}
          onClose={() => setPendingImport(null)} onSubmit={(event) => { event.preventDefault(); void applyWorkbookImport(pendingImport.restored); }}>
          <ImportCountExclusions names={pendingImport.exclusions} />
          <p>Файл містить {pendingImport.restored.data.blocks.length} підрозділів і {totalSlots(pendingImport.restored.data.blocks)} місць для людей. Поточні дані будуть замінені. Перед заміною програма збереже їхню зашифровану резервну копію.</p>
        </EditorDialog>}
        {rosterAction?.kind === "move" && <MovePersonDialog data={editorData} row={rosterAction.row}
          onClose={() => setRosterAction(null)} onMove={applyRosterAction} />}
        {rosterAction?.kind === "clear" && <EditorDialog title="Виключити людину з БЧС?" className="editor-confirm-dialog" destructive submitLabel="Виключити"
          onClose={() => setRosterAction(null)} onSubmit={(event) => { event.preventDefault(); applyRosterAction(); }}>
          <p>Картку «{rosterAction.row.person.fullName || "Без ПІБ"}» буде видалено з поточного БЧС і довідника. Місце залишиться вільним. Щоб зберегти картку, скористайтеся дією «Перемістити».</p>
        </EditorDialog>}
        <section className="workspace-panel bcs-document-panel">
          {(view === undefined || currentView === "bcs") && <nav className="bcs-editor-tabs" aria-label="Розділи редактора">
            {view === undefined && <>
              <button type="button" className={editorTab === "bcs" ? "active" : ""} aria-pressed={editorTab === "bcs"} onClick={() => setEditorTab("bcs")}>БЧС</button>
              <button type="button" className={editorTab === "data" ? "active" : ""} aria-pressed={editorTab === "data"} onClick={() => setEditorTab("data")}>Дані</button>
            </>}
            {currentView === "bcs" && <>
              <button type="button" className={"crew-bcs-switch" + (crewTab ? "" : " active")} aria-pressed={!crewTab} onClick={() => setCrewTab(false)}>БЧС ОС</button>
              <button type="button" className={"crew-bcs-switch" + (crewTab ? " active" : "")} aria-pressed={crewTab} onClick={() => setCrewTab(true)}>БЧС Екіпажі</button>
            </>}
            {currentView === "bcs" && !crewView && <button type="button" className="bcs-import-button" disabled={busy || !draftReady || !tauriAvailable} title={!tauriAvailable ? "Для імпорту запустіть програму командою npm run app:editor" : "Заповнити редактор із готового Excel-файла БЧС"} onClick={() => void importWorkbook()}><Upload size={16} /> Імпортувати БЧС</button>}
          </nav>}
          {currentView === "bcs" && !crewView && <div className="bcs-main-fields">
            <label className="field bcs-unit-field">
              <span>Назва підрозділу</span>
              <input
                value={unitName}
                onChange={(event) => setUnitName(event.target.value)}
                placeholder="Назва підрозділу"
              />
            </label>
            <ReportDateControl value={reportDate} onChange={changeReportDate} disabled={busy || !draftReady || draftLoadBlocked} label="Дата БЧС" previousLabel="Попередня дата БЧС" nextLabel="Наступна дата БЧС" />
            <label className="field">
              <span>Тип структури</span>
              <CustomSelect
                ariaLabel="Тип структури"
                value={structureType}
                options={structureOptions}
                onChange={changeStructureType}
              />
            </label>
            <label className="field">
              <span>{battalion ? "За штатом батальйону" : "Усього за штатом"}</span>
              {battalion ? <input aria-label="За штатом батальйону" type="text" inputMode="numeric"
                placeholder="Загальна кількість" value={authorizedStrength || ""}
                title="Штат усього батальйону, включно з ротами, які надають окремі файли"
                onChange={(event) => {
                  const value = event.target.value.trim();
                  if (!/^\d*$/u.test(value) || Number(value) > 20_000) {
                    setAuthorizedStrength(0);
                    setError("Вкажіть загальний штат батальйону цілим числом від 1 до 20 000.");
                    return;
                  }
                  setError("");
                  setAuthorizedStrength(Number(value));
                }} />
                : <NumberStepper ariaLabel="Усього за штатом" value={authorizedStrength}
                  min={1} max={20_000} onChange={setAuthorizedStrength} />}
            </label>
          </div>}

          {currentView === "data" ? (
            <BcsDataPanel
              reportDate={reportDate}
              navigation={dataNavigation}
              scrollMemory={scrollMemory}
              battalionUnit={group?.id}
              onBattalionUnitChange={selectUnit}
              battalionControls={battalionControls}
              activeTab={dataTab}
              onActiveTabChange={onDataTabChange}
              unitName={unitName}
              onUnitNameChange={setUnitName}
              battalionHeading={battalionHeading}
              onBattalionHeadingChange={changeBattalionHeading}
              documentRequisites={documentRequisites}
              onDocumentRequisitesChange={changeDocumentRequisites}
              data={editorData}
              structureType={structureType}
              summary={sheetSummary}
              onChange={setEditorData}
              onError={setError}
              onAddBlock={addBlock}
              commanderByBlock={commanderByBlock}
              flightPlanByBlock={flightPlanByBlock}
              onFlightPlanChange={setCrewFlightData}
              onCommanderChange={changeCommander}
            />
          ) : crewSheet ? <CrewBcsSheet model={crewSheet} reportDate={reportDate} setReportDate={changeReportDate}
            setWithPersonnel={setCrewWithPersonnel}
            battalion={!!battalion} setUnit={setCrewUnit} disabled={busy || !draftReady || draftLoadBlocked || externalBusy}
            onChange={(edit) => {
              const working = "partner" in edit ? new Set(crewSheet.working.map((crew) => crew.id)) : undefined;
              setCrewBcsDays((days) => changeCrewDay(days, reportDate, edit, working));
            }} memory={scrollMemory} />
            : <>
          {battalionControls}
          {rosterError && <div className="bcs-roster-conflict" role="alert">{rosterError}</div>}
          <div className="bcs-toolbar">
            {battalion && (showAll || !group?.enabled) ? (
              <strong>{showAll ? "Усі включені підрозділи" : "Підрозділ вимкнено"}</strong>
            ) : battalion ? (
              <div className="battalion-add">
                <CustomSelect<BlockKind> portal ariaLabel="Тип нового блоку" value={childKind}
                  options={quickBlockTypesForStructure(structureType).map(({ value, label }) => ({
                    value, label, disabled: isSingletonBlockKind(value) && blockExists(value),
                  }))} onChange={setChildKind} />
                <button className="bcs-data-button" type="button" onClick={() => addBlock(childKind)}
                  disabled={isSingletonBlockKind(childKind) && blockExists(childKind)}>
                  <Plus size={16} /> Додати блок
                </button>
              </div>
            ) : <>
              <strong>Додати блок</strong>
              <div className="add-block-row" aria-label="Додати блок структури">
                {quickBlockTypesForStructure(structureType).map((item) => {
                  const disabled = isSingletonBlockKind(item.value) && blockExists(item.value);
                  return (
                    <button
                      type="button"
                      key={item.value}
                      className="secondary-button"
                      onClick={() => addBlock(item.value)}
                      disabled={disabled}
                    >
                      <Plus size={16} /> {item.shortLabel}
                    </button>
                  );
                })}
              </div>
            </>}
            {tablePages.length > 1 && (
              <div className="bcs-zoom-control bcs-page-control" role="group" aria-label="Рядки таблиці БЧС">
                <button type="button" aria-label="Попередні рядки БЧС" disabled={page === 0} onClick={() => setPageIndex(page - 1)}>
                  <ChevronLeft size={16} />
                </button>
                <select aria-label="Показати рядки БЧС" value={page} onChange={(event) => setPageIndex(Number(event.target.value))}>
                  {tablePages.map(({ offset, count }, index) => (
                    <option key={offset} value={index}>{offset + 1}–{offset + count} із {visiblePlaces}</option>
                  ))}
                </select>
                <button type="button" aria-label="Наступні рядки БЧС" disabled={page === tablePages.length - 1} onClick={() => setPageIndex(page + 1)}>
                  <ChevronRight size={16} />
                </button>
              </div>
            )}
            <div className="bcs-zoom-control" aria-label="Масштаб таблиці">
              <span>Масштаб</span>
              <button
                type="button"
                aria-label="Зменшити масштаб таблиці"
                onClick={() => changeTableZoom(-1)}
                disabled={tableZoom === TABLE_ZOOM_STEPS[0]}
              >
                <Minus size={15} aria-hidden="true" />
              </button>
              <output aria-live="polite">{tableZoom}%</output>
              <button
                type="button"
                aria-label="Збільшити масштаб таблиці"
                onClick={() => changeTableZoom(1)}
                disabled={tableZoom === TABLE_ZOOM_STEPS[TABLE_ZOOM_STEPS.length - 1]}
              >
                <Plus size={15} aria-hidden="true" />
              </button>
            </div>
          </div>

          <BcsRankPanel total={sheetSummary.ranks} />
          <div className="bcs-table-scroll" key={sheetKey} {...sheetScroll.bindings}>
            <div
              className="bcs-table-scale"
              style={{ "--bcs-table-zoom": tableZoom / 100 } as CSSProperties}
            >
            <table className="bcs-editor-table">
              <BcsColGroup />
              <thead>
                <tr className="bcs-sheet-title-row">
                  <th colSpan={editorHeaders.length - 6}>
                    <div className="bcs-sheet-title">
                      <strong>БЧС</strong>
                      <div className="bcs-unit-title-line">
                        <input
                          aria-label="Назва підрозділу в заголовку БЧС"
                          value={unitName}
                          onChange={(event) => setUnitName(event.target.value)}
                          placeholder="Назва підрозділу"
                        />
                        {battalionHeading && <span>{battalionHeading}</span>}
                      </div>
                      <span className="bcs-sheet-date">станом на 08:00 год {formatDateForSheet(reportDate)} року</span>
                    </div>
                  </th>
                  <th colSpan={6} aria-hidden="true" />
                </tr>
                <tr className="bcs-sheet-spacer-row"><th colSpan={editorHeaders.length} aria-hidden="true" /></tr>
                <tr className="bcs-sheet-header-row">
                  {editorHeaders.map((header) => <th key={header}>{header}</th>)}
                </tr>
                <tr className="bcs-sheet-unit-row">
                  <th colSpan={editorHeaders.length}>{unitName.trim() || "Підрозділ"}</th>
                </tr>
              </thead>
              {battalion && !tableBlocks.length && <tbody><tr><td className="battalion-placeholder" colSpan={editorHeaders.length}>
                {showAll ? "У ввімкнених підрозділах ще немає людей." : "Щоб показати підрозділ, позначте «Включити до БЧС». Картки людей доступні у вкладці «Дані»."}
              </td></tr></tbody>}
              {visiblePage?.segments.map(({ block, start, count: rowCount }, segmentIndex) => {
                const requiredManagement = isRequiredManagementBlock(structureType, block.kind);
                const blockOptions = BLOCK_TYPES.filter((item) => {
                  if (item.value === "unassigned") return block.kind === item.value;
                  if (structureType === "company" && item.value === "companyManagement") {
                    return item.value === block.kind;
                  }
                  if (structureType === "platoon"
                    && (item.value === "companyManagement" || item.value === "platoonManagement")) {
                    return item.value === block.kind;
                  }
                  return true;
                }).map((item) => ({
                  value: item.value,
                  label: item.label,
                  disabled: isSingletonBlockKind(item.value) && blockExists(item.value, block.id),
                }));
                const orderedSlots = orderedPersonSlots(block, peopleBySlot);
                const blockClass = block.kind === "crew" ? statusClass(block.status) : blockTableClass(block.kind);

                return (
                  <tbody key={block.id} className={`bcs-block ${blockClass}`}>
                    {block.battalionUnit && block.battalionUnit !== visiblePage.segments[segmentIndex - 1]?.block.battalionUnit &&
                      <tr className="bcs-sheet-unit-row battalion-band"><th colSpan={editorHeaders.length} scope="rowgroup">{battalionNames.get(block.battalionUnit)}</th></tr>}
                    {Array.from({ length: rowCount }, (_, localIndex) => {
                      const rowIndex = start + localIndex;
                      const personIndex = orderedSlots[rowIndex];
                      const key = personKey(block.id, personIndex);
                      const person = peopleBySlot[key] ?? emptyPerson(block.id);
                      const occupied = personHasAnyData(person);
                      return (
                        <tr key={key}>
                          {localIndex === 0 && (
                            <>
                              <td rowSpan={rowCount} className="bcs-block-cell bcs-section-cell">
                                <div className={`bcs-cell-stack${blockNameIsSection(block.kind) ? " bcs-cell-stack-named" : ""}`}>
                                  <CustomSelect
                                    ariaLabel="Підрозділи по типу"
                                    value={block.kind}
                                    options={blockOptions}
                                    onChange={(value) => changeBlockKind(block.id, value)}
                                    disabled={requiredManagement}
                                  />
                                  {blockNameIsSection(block.kind) && (
                                    <input
                                      aria-label={blockNameLabel(block.kind)}
                                      value={block.name}
                                      onChange={(event) => updateBlock(block.id, "name", event.target.value)}
                                      placeholder={blockNamePlaceholder(block.kind)}
                                    />
                                  )}
                                  {!requiredManagement && (!battalion || blocks.some((item) => item.battalionUnit === block.battalionUnit && item.id !== block.id)) && (
                                    <button
                                      type="button"
                                      className="bcs-remove-block"
                                      aria-label={`Видалити ${block.name || blockTypeLabel(block.kind)}`}
                                      title="Видалити блок"
                                      onClick={() => removeBlock(block.id)}
                                    >
                                      <Trash2 size={15} /> Видалити
                                    </button>
                                  )}
                                </div>
                              </td>
                              <td rowSpan={rowCount} className="bcs-block-cell bcs-status-cell">
                                {block.kind === "crew" ? (
                                  <CustomSelect portal ariaLabel={"Смуга екіпажу " + block.name} placeholder="Оберіть смугу"
                                    value={block.crewStrip ?? ""} options={CREW_STRIP_OPTIONS}
                                    onChange={(value) => updateBlock(block.id, "crewStrip", value)} />
                                ) : <span className="bcs-empty-value">—</span>}
                              </td>
                              <td rowSpan={rowCount} className="bcs-block-cell">
                                {block.kind === "crew" ? (
                                  <input
                                    aria-label="Назва позиції"
                                    value={block.positionName}
                                    onChange={(event) => updateBlock(block.id, "positionName", event.target.value)}
                                    placeholder="Назва позиції"
                                  />
                                ) : <span className="bcs-empty-value">—</span>}
                              </td>
                              <td rowSpan={rowCount} className="bcs-block-cell">
                                {block.kind === "crew" ? (
                                  <input
                                    aria-label="БРО"
                                    value={block.bro}
                                    onChange={(event) => updateBlock(block.id, "bro", event.target.value)}
                                  />
                                ) : <span className="bcs-empty-value">—</span>}
                              </td>
                              <td rowSpan={rowCount} className="bcs-block-cell">
                                {block.kind === "crew" ? (
                                  <input
                                    aria-label="Сектор роботи"
                                    value={block.workSector}
                                    onChange={(event) => updateBlock(block.id, "workSector", event.target.value)}
                                  />
                                ) : <span className="bcs-empty-value">—</span>}
                              </td>
                              <td rowSpan={rowCount} className="bcs-block-cell">
                                {block.kind === "crew" ? (
                                  <input
                                    aria-label="Назва екіпажу"
                                    value={block.name}
                                    onChange={(event) => updateBlock(block.id, "name", event.target.value)}
                                    placeholder="Назва екіпажу"
                                  />
                                ) : <span className="bcs-empty-value">—</span>}
                              </td>
                              <td rowSpan={rowCount} className="bcs-block-cell bcs-number-cell">
                                {block.kind === "crew" ? (
                                  <NumberStepper
                                    ariaLabel="Фактично осіб в екіпажі"
                                    value={block.crewActual}
                                    min={0}
                                    max={2_000}
                                    onChange={(value) => updateBlock(block.id, "crewActual", value)}
                                  />
                                ) : <span className="bcs-empty-value">—</span>}
                              </td>
                              <td rowSpan={rowCount} className="bcs-block-cell bcs-number-cell bcs-official-cell">
                                <NumberStepper
                                  ariaLabel="Кількість в/с"
                                  value={block.slots}
                                  min={1}
                                  max={2_000}
                                  onChange={(value) => updateOfficialSlots(block.id, value)}
                                />
                              </td>
                              <td rowSpan={rowCount} className="bcs-block-cell bcs-status-cell">
                                {block.kind === "crew" ? (
                                  <CustomSelect
                                    ariaLabel="Статус екіпажу"
                                    value={block.status}
                                    options={statusOptions}
                                    onChange={(value) => updateBlock(block.id, "status", value)}
                                  />
                                ) : <span className="bcs-empty-value">—</span>}
                              </td>
                              <td rowSpan={rowCount} className="bcs-block-cell bcs-status-cell">
                                {block.kind === "crew" ? (
                                  <CustomSelect portal ariaLabel={"БГ екіпажу " + block.name}
                                    value={block.readiness ?? ""} options={CREW_READINESS_OPTIONS}
                                    onChange={(value) => updateBlock(block.id, "readiness", value || undefined)} />
                                ) : <span className="bcs-empty-value">—</span>}
                              </td>
                              <td rowSpan={rowCount} className="bcs-block-cell">
                                {block.kind === "crew" ? (
                                  <input
                                    aria-label="Назва БпАК"
                                    value={block.uavName}
                                    onChange={(event) => updateBlock(block.id, "uavName", event.target.value)}
                                  />
                                ) : <span className="bcs-empty-value">—</span>}
                              </td>
                              <td rowSpan={rowCount} className="bcs-block-cell">
                                {block.kind === "crew" ? (
                                  <CustomSelect
                                    ariaLabel="Тип БпАК"
                                    value={block.uavType}
                                    options={uavOptions}
                                    onChange={(value) => updateBlock(block.id, "uavType", value)}
                                  />
                                ) : <span className="bcs-empty-value">—</span>}
                              </td>
                            </>
                          )}
                          <td><input aria-label={`Посада по штату, рядок ${rowIndex + 1}`} value={person.position} onChange={(event) => updatePerson(block.id, personIndex, "position", event.target.value)} /></td>
                          <td className={occupied && !person.rank.trim() ? "bcs-warning-cell" : ""}>
                            <CustomSelect
                              ariaLabel={`Військове звання, рядок ${rowIndex + 1}`}
                              value={person.rank}
                              options={rankOptions}
                              placeholder="Не вказано"
                              onChange={(value) => updatePerson(block.id, personIndex, "rank", value)}
                            />
                          </td>
                          <td className={identities.duplicates.has(key) || (occupied && !person.fullName.trim()) ? "bcs-warning-cell" : ""}>
                            <div className="bcs-roster-cell">
                              <RosterNameField label={`П.І.Б., рядок ${rowIndex + 1}`} value={person.fullName}
                                validate={(value) => nameConflict(editorData, key, formatFullName(value), identities)}
                                onChange={(value) => updatePerson(block.id, personIndex, "fullName", value)} onError={setError} />
                              {occupied && <div>
                                <button type="button" title="Перемістити" aria-label={`Перемістити ${person.fullName || "з місця " + (rowIndex + 1)}`}
                                  onClick={() => setRosterAction({ kind: "move", row: { key, block, index: personIndex, person } })}><ArrowRightLeft size={15} /></button>
                                <button type="button" title="Виключити з БЧС" aria-label={`Виключити з БЧС ${person.fullName || "з місця " + (rowIndex + 1)}`}
                                  onClick={() => setRosterAction({ kind: "clear", row: { key, block, index: personIndex, person } })}><Trash2 size={15} /></button>
                              </div>}
                            </div>
                            {person.excludeFromCounts && <small className="bcs-count-note">Не враховано в чисельності</small>}
                          </td>
                          <td><input aria-label={`Функціональні обов'язки, рядок ${rowIndex + 1}`} value={person.duties} onChange={(event) => updatePerson(block.id, personIndex, "duties", event.target.value)} /></td>
                          <td className={occupied && !LOCATIONS.includes(person.location) ? "bcs-warning-cell" : ""}>
                            <CustomSelect
                              ariaLabel={`Де знаходиться, рядок ${rowIndex + 1}`}
                              value={person.location}
                              options={locationOptions}
                              onChange={(value) => updatePerson(block.id, personIndex, "location", value)}
                            />
                          </td>
                          <td><input aria-label={`Примітка, рядок ${rowIndex + 1}`} value={person.note} onChange={(event) => updatePerson(block.id, personIndex, "note", event.target.value)} />
                            {person.attachedFrom && <small className="bcs-attachment-note">{attachmentLabel(person)}</small>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                );
              })}
            </table>
            <table className="bcs-editor-table bcs-summary-table" aria-label="Підсумки БЧС">
              <BcsColGroup />
              <tbody>
                <tr className="bcs-summary-gap"><td colSpan={editorHeaders.length} /></tr>
                <tr className="bcs-summary-title-row">
                  <td colSpan={5} />
                  <td className="bcs-summary-title">БЧС {unitName.trim() || "Підрозділ"}:</td>
                  <td />
                  <td colSpan={3} />
                  <td className="bcs-summary-title">БЧС по функціоналу:</td>
                  <td />
                  <td />
                  <td className="bcs-summary-title">Де знаходиться</td>
                  <td />
                  <td colSpan={3} />
                </tr>
                {Array.from({ length: sheetSummary.rowCount }, (_, index) => (
                  <tr className="bcs-summary-data-row" key={`summary-${index}`}>
                    <td colSpan={5} />
                    {sheetSummary.main[index] ? (
                      <>
                        <td className="bcs-summary-cell">{sheetSummary.main[index][0]}</td>
                        <td className="bcs-summary-cell">{sheetSummary.main[index][1]}</td>
                      </>
                    ) : <td colSpan={2} />}
                    <td colSpan={3} />
                    {sheetSummary.functional[index] ? (
                      <>
                        <td className="bcs-summary-cell">{sheetSummary.functional[index][0]}</td>
                        <td className="bcs-summary-cell">{sheetSummary.functional[index][1]}</td>
                      </>
                    ) : <td colSpan={2} />}
                    <td />
                    {sheetSummary.locations[index] ? (
                      <>
                        <td className="bcs-summary-cell">{sheetSummary.locations[index][0]}</td>
                        <td className="bcs-summary-cell">{sheetSummary.locations[index][1]}</td>
                      </>
                    ) : <td colSpan={2} />}
                    <td colSpan={3} />
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
          </>}
        </section>

        {crewSheet ? <footer className="export-bar">
          <div>
            <b>{crewSheet.issue || "БЧС екіпажів готовий до експорту"}</b>
            {tauriAvailable && persistenceState}
          </div>
          <button className="primary-button" type="button" onClick={exportWorkbook}
            disabled={busy || externalBusy || !draftReady || draftLoadBlocked || !!crewSheet.issue} title={crewSheet.issue || undefined}>
            {busy ? <LoaderCircle className="spin" size={18} /> : <Download size={18} />}
            Зберегти БЧС екіпажів у XLSX
          </button>
        </footer> : currentView === "bcs" ? <footer className="export-bar">
          <div>
            <b>{exportUnavailableReason ? "Експорт недоступний" : "Готово до експорту"}</b>
            {exportUnavailableReason && <span className="count-warning">{exportUnavailableReason}</span>}
            {tauriAvailable && persistenceState}
          </div>
          <button
            className="primary-button"
            onClick={exportWorkbook}
            disabled={busy || Boolean(exportUnavailableReason)}
            title={exportUnavailableReason || undefined}
          >
            {busy ? <LoaderCircle className="spin" size={18} /> : <Download size={18} />}
            Зберегти БЧС у XLSX
          </button>
        </footer> : <footer className="bcs-data-footer">{tauriAvailable && persistenceState}</footer>}
      </main>
    );
  }

  return (
    <main className="app-shell workspace-shell">
      <WorkspaceCloseGuard />
      {transientFeedback}
      {recoveryDialogs}
      <header className="app-header workspace-header">
        <div>
          <h1>{isEditor ? "Редактор" : "Шаблон БЧС"}</h1>
          <p>{isEditor ? "Створіть структуру, заповніть людей і збережіть XLSX" : "Створіть чистий XLSX під потрібну структуру"}</p>
        </div>
      </header>

      <section className="workspace-panel setup-panel">
        <div className="section-heading">
          <span className="step-number">1</span>
          <h2>Основне</h2>
        </div>
        <div className="form-grid basic-grid">
          <label className="field field-wide">
            <span>Назва підрозділу</span>
            <input
              value={unitName}
              onChange={(event) => setUnitName(event.target.value)}
              placeholder="Назва підрозділу"
            />
          </label>
          <ReportDateControl value={reportDate} onChange={changeReportDate} disabled={busy || !draftReady || draftLoadBlocked} label="Дата БЧС" previousLabel="Попередня дата БЧС" nextLabel="Наступна дата БЧС" />
          <label className="field">
            <span>Тип структури</span>
            <CustomSelect
              ariaLabel="Тип структури"
              value={structureType}
              options={structureOptions}
              onChange={changeStructureType}
            />
          </label>
          <label className="field">
            <span>Усього за штатом</span>
            <NumberStepper
              ariaLabel="Усього за штатом"
              value={authorizedStrength}
              min={1}
              max={20_000}
              onChange={setAuthorizedStrength}
            />
          </label>
        </div>
      </section>

      <section className="workspace-panel structure-panel">
        <div className="section-heading section-heading-row">
          <div className="heading-group">
            <span className="step-number">2</span>
            <div>
              <h2>Структура</h2>
              <p>Додайте або видаліть потрібні блоки.</p>
            </div>
          </div>
          <div className="metric"><b>{places}</b><span>місць створено</span></div>
        </div>

        <div className="add-block-row" aria-label="Додати блок структури">
          {quickBlockTypesForStructure(structureType).map((item) => {
            const disabled = isSingletonBlockKind(item.value) && blockExists(item.value);
            return (
              <button
                type="button"
                key={item.value}
                className="secondary-button"
                onClick={() => addBlock(item.value)}
                disabled={disabled}
              >
                <Plus size={16} /> {item.shortLabel}
              </button>
            );
          })}
        </div>

        <div className="block-list">
          {blocks.map((block, index) => {
            const requiredManagement = isRequiredManagementBlock(structureType, block.kind);
            const blockOptions = BLOCK_TYPES.filter((item) => {
              if (item.value === "unassigned") return block.kind === item.value;
              if (structureType === "company" && item.value === "companyManagement") {
                return item.value === block.kind;
              }
              if (structureType === "platoon"
                && (item.value === "companyManagement" || item.value === "platoonManagement")) {
                return item.value === block.kind;
              }
              return true;
            }).map((item) => ({
              value: item.value,
              label: item.label,
              disabled: isSingletonBlockKind(item.value) && blockExists(item.value, block.id),
            }));
            const displayName = block.name.trim() || blockNameLabel(block.kind);
            return (
              <article key={block.id} className={`structure-card ${statusClass(block.status)}`}>
                <div className="structure-card-header">
                  <div>
                    <span className="block-number">{index + 1}</span>
                    <strong>{displayName}</strong>
                  </div>
                  {!requiredManagement && (
                    <button
                      type="button"
                      className="icon-button danger-button"
                      aria-label={`Видалити ${displayName}`}
                      title="Видалити блок"
                      onClick={() => removeBlock(block.id)}
                    >
                      <Trash2 size={18} />
                    </button>
                  )}
                </div>

                <div className="block-fields">
                  <label className="field">
                    <span>Тип блоку</span>
                    <CustomSelect
                      ariaLabel="Тип блоку"
                      value={block.kind}
                      options={blockOptions}
                      onChange={(value) => changeBlockKind(block.id, value)}
                      disabled={requiredManagement}
                    />
                  </label>
                  <label className="field">
                    <span>{blockNameLabel(block.kind)}</span>
                    <input
                      value={block.name}
                      onChange={(event) => updateBlock(block.id, "name", event.target.value)}
                      placeholder={blockNamePlaceholder(block.kind)}
                    />
                  </label>
                  {block.kind === "crew" && (
                    <label className="field">
                      <span>Смуга</span>
                      <CustomSelect portal ariaLabel={"Смуга екіпажу " + block.name} placeholder="Оберіть смугу"
                        value={block.crewStrip ?? ""} options={CREW_STRIP_OPTIONS}
                        onChange={(value) => updateBlock(block.id, "crewStrip", value)} />
                    </label>
                  )}
                  {block.kind === "crew" && (
                    <label className="field">
                      <span>Назва позиції</span>
                      <input
                        value={block.positionName}
                        onChange={(event) => updateBlock(block.id, "positionName", event.target.value)}
                        placeholder="Введіть назву позиції"
                      />
                    </label>
                  )}
                  <label className="field">
                    <span>{block.kind === "crew" ? "Кількість в/с" : "Кількість людей"}</span>
                    <NumberStepper
                      ariaLabel={block.kind === "crew" ? "Кількість в/с" : "Кількість людей"}
                      value={block.slots}
                      min={1}
                      max={2_000}
                      onChange={(value) => updateOfficialSlots(block.id, value)}
                    />
                  </label>

                  {block.kind === "crew" && (
                    <>
                      <label className="field">
                        <span>Фактично осіб в екіпажі</span>
                        <NumberStepper
                          ariaLabel="Фактично осіб в екіпажі"
                          value={block.crewActual}
                          min={0}
                          max={2_000}
                          onChange={(value) => updateBlock(block.id, "crewActual", value)}
                        />
                      </label>
                      <label className="field">
                        <span>БРО</span>
                        <input
                          value={block.bro}
                          onChange={(event) => updateBlock(block.id, "bro", event.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span>Сектор роботи</span>
                        <input
                          value={block.workSector}
                          onChange={(event) => updateBlock(block.id, "workSector", event.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span>Статус екіпажу</span>
                        <CustomSelect
                          ariaLabel="Статус екіпажу"
                          value={block.status}
                          options={statusOptions}
                          onChange={(value) => updateBlock(block.id, "status", value)}
                        />
                      </label>
                      <label className="field">
                        <span>Назва БпАК</span>
                        <input
                          value={block.uavName}
                          onChange={(event) => updateBlock(block.id, "uavName", event.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span>Тип БпАК</span>
                        <CustomSelect
                          ariaLabel="Тип БпАК"
                          value={block.uavType}
                          options={uavOptions}
                          onChange={(value) => updateBlock(block.id, "uavType", value)}
                        />
                      </label>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {isEditor && (
        <section className="workspace-panel people-panel">
          <div className="section-heading">
            <span className="step-number">3</span>
            <h2>Особовий склад</h2>
          </div>

          <div className="people-groups">
            {blocks.map((block) => {
              const displayName = block.name.trim() || blockNameLabel(block.kind);
              return (
                <details
                  key={block.id}
                  className="people-group"
                  open={openBlocks.has(block.id)}
                  onToggle={(event) => {
                    const isOpen = event.currentTarget.open;
                    setOpenBlocks((current) => {
                      const next = new Set(current);
                      if (isOpen) next.add(block.id);
                      else next.delete(block.id);
                      return next;
                    });
                  }}
                >
                  <summary>
                    <Users size={17} />
                    {displayName}
                    <span>{block.slots} ос.</span>
                  </summary>
                  {openBlocks.has(block.id) && (
                    <div className="person-list">
                      {orderedPersonSlots(block, peopleBySlot).map((personIndex, rowIndex) => {
                        const key = personKey(block.id, personIndex);
                        const person = peopleBySlot[key] ?? emptyPerson(block.id);
                        return (
                          <section className="person-card" key={key}>
                            <div className="person-card-header">
                              <strong>Людина {rowIndex + 1}</strong>
                              {person.excludeFromCounts && <small className="bcs-count-note">Не враховано в чисельності</small>}
                            </div>
                            <div className="person-fields">
                              <label className="field person-name-field">
                                <span>П.І.Б.</span>
                                <input
                                  value={person.fullName}
                                  onChange={(event) => updatePerson(block.id, personIndex, "fullName", event.target.value)}
                                />
                              </label>
                              <label className="field">
                                <span>Посада</span>
                                <input
                                  value={person.position}
                                  onChange={(event) => updatePerson(block.id, personIndex, "position", event.target.value)}
                                />
                              </label>
                              <label className="field">
                                <span>Звання</span>
                                <CustomSelect
                                  ariaLabel="Звання"
                                  value={person.rank}
                                  options={rankOptions}
                                  placeholder="Не вказано"
                                  onChange={(value) => updatePerson(block.id, personIndex, "rank", value)}
                                />
                              </label>
                              <label className="field">
                                <span>Обов'язки</span>
                                <input
                                  value={person.duties}
                                  onChange={(event) => updatePerson(block.id, personIndex, "duties", event.target.value)}
                                />
                              </label>
                              <label className={`field ${person.fullName && !person.location ? "field-warning" : ""}`}>
                                <span>Де знаходиться</span>
                                <CustomSelect
                                  ariaLabel="Де знаходиться"
                                  value={person.location}
                                  options={locationOptions}
                                  onChange={(value) => updatePerson(block.id, personIndex, "location", value)}
                                />
                              </label>
                              <label className="field">
                                <span>Примітка</span>
                                <input
                                  value={person.note}
                                  onChange={(event) => updatePerson(block.id, personIndex, "note", event.target.value)}
                                />
                                {person.attachedFrom && <small className="bcs-attachment-note">{attachmentLabel(person)}</small>}
                              </label>
                            </div>
                          </section>
                        );
                      })}
                    </div>
                  )}
                </details>
              );
            })}
          </div>
        </section>
      )}

      <footer className="export-bar">
        <div>
          <b>{exportUnavailableReason ? "Експорт недоступний" : isEditor ? "Готово до експорту" : "Шаблон буде з формулами та списками"}</b>
          {exportUnavailableReason && <span className="count-warning">{exportUnavailableReason}</span>}
          {tauriAvailable && persistenceState}
        </div>
        <button
          className="primary-button"
          onClick={exportWorkbook}
          disabled={busy || Boolean(exportUnavailableReason)}
          title={exportUnavailableReason || undefined}
        >
          {busy ? <LoaderCircle className="spin" size={18} /> : <Download size={18} />}
          {isEditor ? "Зберегти БЧС у XLSX" : "Створити шаблон XLSX"}
        </button>
      </footer>
    </main>
  );
}
