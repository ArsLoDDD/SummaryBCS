import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { ArrowLeft, CalendarDays, Check, ChevronLeft, ChevronRight, CircleOff, Download, FileSpreadsheet, FileText, Upload, Minus, Plus, RefreshCw, Search, Settings2, Trash2, Users, X } from "lucide-react";
import CustomSelect from "./CustomSelect";
import { EditorDialog } from "./EditorDialog";
import { useTransientNotification } from "./notifications";
import { useEditorScroll, type EditorScrollMemory } from "./useEditorScroll";
import type { BcsEditorData } from "./bcsEditorData";
import type { SharedEditorBridge } from "./editorShared";
import type { PbdWorkspaceState } from "./pbdModel";
import { currentBcsPaymentDate } from "./paymentSources";
import { applyPaymentPersonMetadata, refreshPaymentWorkspace, resolvePaymentWorkspace } from "./paymentsWorkspaceState";
import { buildPaymentTable, exportPaymentTable, paymentCellChoice, paymentTableFileName, readPaymentTable } from "./paymentTable";
import { applyPaymentTable, importCounts, planPaymentImport, type PaymentImportPlan, type PaymentImportSelection } from "./paymentTableMerge";
import PaymentTableDialog from "./PaymentTableDialog";
import PaymentMergeButton from "./PaymentMergeButton";
import { mergePaymentDuplicates } from "./paymentNames";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";
import { registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";
import {
  PAYMENT_DAY_MARKERS, PAYMENT_OPTIONS, buildPaymentReport, createPaymentsWorkspace, currentPaymentMonth, effectivePaymentDay, effectivePaymentStatus, hasManualPaymentDay, openPaymentsMonth,
  paymentBaselineStatus, paymentBcsStatusLabel, paymentCounts, paymentDays, paymentExportIssues, paymentFileName, paymentMonthLabel, paymentStatusLabel,
  paymentTone, restorePaymentsWorkspace, serializePaymentsWorkspace, setPaymentDays, shiftPaymentMonth, syncPaymentPeople,
  updatePaymentMonth, validatePaymentsDraftPayload, type PaymentCategory,
  type PaymentDayChoice, type PaymentParameters, type PaymentPerson, type PaymentsWorkspaceState,
} from "./paymentsModel";
import "./crewRegister.css";
import "./payments.css";

const DRAFT_VARIANT = "payments-editor";
const nativeAvailable = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const message = (error: unknown) => typeof error === "string" ? error : error instanceof Error ? error.message : "Не вдалося виконати дію.";
type ReportKind = "duty" | "tenK";
type Notice = { kind: "error" | "success"; text: string } | null;
type CellSelection = { personId: string; dates: string[]; anchor: HTMLButtonElement };
type DragSelection = { personId: string; start: string; end: string; anchor: HTMLButtonElement };
type ParameterTextKey = Exclude<keyof PaymentParameters, "combatAreas">;
const CATEGORY_OPTIONS: ReadonlyArray<{ value: PaymentCategory; label: string }> = [
  { value: "regular", label: "Основний склад" }, { value: "temporary", label: "Тимчасово прибулий" },
  { value: "attached", label: "Прикомандирований" }, { value: "operational", label: "Оперативне підпорядкування" },
];
const DISCIPLINE_OPTIONS = [{ value: "none", label: "Немає" }, { value: "АЛКО", label: "АЛКО — без нарахування за місяць" }, { value: "СЗЧ", label: "СЗЧ — без нарахування за місяць" }];
const PARAMETER_FIELDS: ReadonlyArray<{ key: ParameterTextKey; label: string; multiline?: boolean }> = [
  { key: "unitShortName", label: "Коротка назва підрозділу" }, { key: "unitFullNameGenitive", label: "Повна назва підрозділу у родовому відмінку" },
  { key: "militaryUnit", label: "Номер військової частини" }, { key: "corpsUnitCode", label: "Номер військової частини органу управління" },
  { key: "signerPosition", label: "Посада підписанта" }, { key: "signerRank", label: "Звання підписанта" },
  { key: "signerFullName", label: "ПІБ підписанта" }, { key: "corpsOrderReference", label: "Бойове розпорядження органу управління: номер і дата" },
  { key: "unitOrderReference", label: "Бойовий наказ військової частини: номер і дата" },
  { key: "basisSecond", label: "Підстава — пункт 2", multiline: true }, { key: "basisThird", label: "Підстава — пункт 3", multiline: true },
  { key: "sectionThreeFirst", label: "Після розділу III — блок 1", multiline: true },
  { key: "sectionThreeSecond", label: "Після розділу III — блок 2", multiline: true },
  { key: "sectionThreeThird", label: "Після розділу III — блок 3", multiline: true },
];

/** Unreadable saved data must never be replaced with a new empty month. */
export async function readPaymentsWorkspace(load: () => Promise<string | null>, unitName: string, data?: BcsEditorData, month = currentPaymentMonth()): Promise<PaymentsWorkspaceState> {
  const payload = await load();
  return payload === null ? createPaymentsWorkspace(month, unitName, data) : restorePaymentsWorkspace(JSON.parse(payload));
}

export function filterPaymentPeople(people: readonly PaymentPerson[], query: string): PaymentPerson[] {
  const words = query.trim().toLocaleLowerCase("uk").split(/\s+/u).filter(Boolean);
  return people.filter((person) => {
    const text = [person.fullName, person.rank, person.position, person.unitName, person.taxId].join(" ").toLocaleLowerCase("uk");
    return words.every((word) => text.includes(word));
  });
}

export function paymentSelectionDates(days: readonly string[], start: string, end: string): string[] {
  const first = days.indexOf(start); const last = days.indexOf(end);
  if (first < 0 || last < 0) return [];
  return days.slice(Math.min(first, last), Math.max(first, last) + 1);
}

export { paymentBcsStatusLabel } from "./paymentsModel";

export function paymentCellLabel(person: PaymentPerson, date: string): string {
  if (person.discipline) return person.discipline;
  if (person.dayMarkers?.[date]) return person.dayMarkers[date];
  const automatic = person.automaticDays?.[date]; const manual = hasManualPaymentDay(person, date);
  const marker = !manual && automatic?.source === "bcs" ? paymentBcsStatusLabel(automatic.bcsLocation) : "";
  if (marker) return marker;
  if (!manual && automatic?.status === "БР30") return "БР 30";
  if (!manual && automatic?.source === "pbd") return automatic.status === "БР" ? "100" : paymentStatusLabel(automatic.status);
  return paymentStatusLabel(effectivePaymentStatus(person, date));
}

export { paymentCellChoice } from "./paymentTable";

const PaymentRow = memo(function PaymentRow({ person, days, disabled, selectedStart, selectedEnd, onBegin, onExtend, onOpen, onPerson }: {
  person: PaymentPerson; days: string[]; disabled: boolean; selectedStart: string; selectedEnd: string;
  onBegin: (event: React.MouseEvent<HTMLButtonElement>, id: string, date: string) => void;
  onExtend: (event: React.MouseEvent<HTMLButtonElement>, id: string, date: string) => void;
  onOpen: (anchor: HTMLButtonElement, id: string, date: string) => void;
  onPerson: (person: PaymentPerson) => void;
}) {
  return <tr className={!person.includedInReport ? "payment-person-excluded" : undefined}>
    <th scope="row"><button type="button" className="payment-person-button" disabled={disabled} onClick={() => onPerson(person)} aria-label={`Реквізити виплат: ${person.fullName}`}>
      <strong>{person.fullName || "ПІБ не вказано"}</strong><span>{[person.rank, person.position].filter(Boolean).join(" · ")}</span>
      <small>{person.unitName}{!person.includedInReport && " · Не включено до рапорту"}</small>
    </button></th>
    {days.map((date) => {
      const value = effectivePaymentStatus(person, date);
      const manual = hasManualPaymentDay(person, date);
      const automatic = person.automaticDays?.[date];
      const bcsLabel = !person.discipline ? person.dayMarkers?.[date] ?? (!manual && automatic?.source === "bcs" ? paymentBcsStatusLabel(automatic.bcsLocation) : "") : "";
      const label = paymentCellLabel(person, date);
      const selected = selectedStart && date >= selectedStart && date <= selectedEnd;
      const tone = person.discipline ? "danger" : paymentTone(value);
      return <td key={date} className={`payment-tone-${tone}${selected ? " payment-cell-selected" : ""}${manual && !person.discipline ? " payment-cell-manual" : ""}`}>
        <button type="button" data-payment-cell="true" disabled={disabled}
          aria-label={`${person.fullName}, ${date.split("-").reverse().join(".")}: ${label || "не заповнено"}`}
          aria-haspopup="dialog" aria-pressed={Boolean(selected)}
          onMouseDown={(event) => onBegin(event, person.id, date)} onMouseEnter={(event) => onExtend(event, person.id, date)}
          onClick={(event) => { if (event.detail === 0) onOpen(event.currentTarget, person.id, date); }}>
          <span className={bcsLabel ? "payment-bcs-status-primary" : value === "ПУСТО" && !person.discipline ? "payment-zero-mark" : undefined}>{label}</span>{manual && !person.discipline && (value === "БР" || value === "БР30") && <small>{value === "БР" ? "100" : "30"}</small>}
        </button>
      </td>;
    })}
  </tr>;
});

export function PaymentCellChoices({ other, selected, disabled, onChange, onOther }: { other: boolean; selected?: PaymentDayChoice; disabled: boolean; onChange: (value: PaymentDayChoice) => void; onOther: () => void }) {
  return <div className={`payment-choices${other ? " payment-other-choices" : ""}`}>
    {other ? PAYMENT_DAY_MARKERS.map((option) => <button type="button" key={option.value} disabled={disabled} className="payment-choice payment-tone-neutral" aria-pressed={selected === option.value} onClick={() => onChange(option.value)}>
      <strong>{option.value}</strong>{option.label !== option.value && <span>{option.label}</span>}{selected === option.value && <Check size={15} className="payment-choice-check" />}
    </button>) : <>
      {PAYMENT_OPTIONS.map((option) => <button type="button" key={option.value} disabled={disabled} className={`payment-choice payment-tone-${option.tone}`} aria-pressed={selected === option.value} onClick={() => onChange(option.value)}>
        <strong>{option.value === "ПУСТО" ? <CircleOff size={19} /> : option.label}</strong><span>{option.detail}</span>{selected === option.value && <Check size={15} className="payment-choice-check" />}
      </button>)}
      <button type="button" className="payment-choice payment-other-toggle" disabled={disabled} onClick={onOther}><strong>Інше</strong></button>
    </>}
  </div>;
}

function PaymentCellPopover({ selection, person, onClose, onChange }: { selection: CellSelection; person: PaymentPerson; onClose: () => void; onChange: (value: PaymentDayChoice | "") => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const [other, setOther] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({ left: 12, top: 12, visibility: "hidden" });
  useLayoutEffect(() => {
    const locate = () => {
      if (!selection.anchor.isConnected) { onClose(); return; }
      const anchor = selection.anchor.getBoundingClientRect();
      const bounds = panel.current?.getBoundingClientRect();
      const width = bounds?.width ?? 350; const height = bounds?.height ?? 270;
      const left = Math.max(12, Math.min(anchor.left, window.innerWidth - width - 12));
      const top = anchor.bottom + height + 20 <= window.innerHeight ? anchor.bottom + 6 : Math.max(12, anchor.top - height - 6);
      setPosition({ top, left, visibility: "visible" });
    };
    locate(); window.addEventListener("resize", locate);
    return () => window.removeEventListener("resize", locate);
  }, [selection, onClose, other]);
  useEffect(() => {
    const anchor = selection.anchor;
    panel.current?.querySelector<HTMLButtonElement>(".payment-choice")?.focus();
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !panel.current?.contains(event.target)) onClose(); };
    const keyboard = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } };
    document.addEventListener("pointerdown", outside); document.addEventListener("keydown", keyboard);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", keyboard); if (anchor.isConnected) anchor.focus({ preventScroll: true }); };
  }, [selection.anchor, onClose, other]);
  const same = selection.dates.every((date) => paymentCellChoice(person, date) === paymentCellChoice(person, selection.dates[0]));
  const selected = same ? paymentCellChoice(person, selection.dates[0]) : undefined;
  const hasAutomatic = selection.dates.some((date) => person.automaticDays?.[date] || paymentBaselineStatus(person, date));
  const sourceDetails = selection.dates.map((date) => ({ date, ...effectivePaymentDay(person, date) }));
  return createPortal(<div ref={panel} className="payment-cell-popover" role="dialog" aria-label={other ? "Інші позначки за обрані дні" : "Встановити виплату за обрані дні"} style={position}>
    <header><div><strong>{person.fullName}</strong><span>{selection.dates.length === 1 ? selection.dates[0].split("-").reverse().join(".") : `${selection.dates[0].slice(-2)}–${selection.dates[selection.dates.length - 1].slice(-2)} · ${selection.dates.length} днів`}</span></div><button type="button" onClick={onClose} aria-label="Закрити вибір виплати"><X size={18} /></button></header>
    {other ? <button type="button" className="payment-other-back" onClick={() => setOther(false)}><ArrowLeft size={16} />Назад до виплат</button> : <div className="payment-source-details" aria-label="Підстави нарахування">{sourceDetails.map((day) => <p key={day.date}>{selection.dates.length > 1 && <strong>{day.date.split("-").reverse().join(".")} · </strong>}{day.details}</p>)}</div>}
    {person.discipline && <p className="payment-choice-help">Діє {person.discipline} за місяць. Зміна денних виплат доступна після скасування цього рішення у картці людини.</p>}
    <PaymentCellChoices other={other} selected={selected} disabled={Boolean(person.discipline)} onChange={onChange} onOther={() => setOther(true)} />
    <button type="button" className="payment-clear-choice" disabled={Boolean(person.discipline)} onClick={() => onChange("")}><RefreshCw size={15} />{hasAutomatic ? "Повернути автоматичні значення" : "Прибрати ручні значення"}</button>
    <p className="payment-choice-help">{other ? "Ручна позначка не змінює БЧС або ПБД." : "Щоб не нараховувати за обрані дні, оберіть «Без виплати». Ручний вибір не змінює БЧС або ПБД."}</p>
  </div>, document.body);
}

export default function PaymentsWorkspace({ source, pbdSource = null, onOpenData, active = true }: { source: SharedEditorBridge | null; pbdSource?: PbdWorkspaceState | null; onOpenData: () => void; active?: boolean }) {
  const native = nativeAvailable();
  const initialData = source?.ready && !source.blocked ? source.data : undefined;
  const [workspace, setWorkspace] = useState(() => createPaymentsWorkspace(currentPaymentMonth(), source?.unitName ?? "", initialData));
  const [ready, setReady] = useState(!native); const [blocked, setBlocked] = useState(false); const [loadAttempt, setLoadAttempt] = useState(0);
  const [today, setToday] = useState(() => currentBcsPaymentDate());
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "error">("saved"); const [notice, setNotice] = useState<Notice>(null);
  useTransientNotification(notice?.kind, notice?.text, notice);
  const [query, setQuery] = useState(""); const [zoom, setZoom] = useState(100); const [selection, setSelection] = useState<CellSelection | null>(null);
  const [dragPreview, setDragPreview] = useState<{ personId: string; start: string; end: string } | null>(null);
  const [personDraft, setPersonDraft] = useState<PaymentPerson | null>(null); const [confirmPerson, setConfirmPerson] = useState<PaymentPerson | null>(null);
  const [parametersDraft, setParametersDraft] = useState<PaymentParameters | null>(null); const [reportsOpen, setReportsOpen] = useState(false); const [exporting, setExporting] = useState(false);
  const [tableAction, setTableAction] = useState<"import" | "export" | null>(null);
  const [pendingImport, setPendingImport] = useState<{
    state: PaymentsWorkspaceState; plan: PaymentImportPlan; fileName: string; unitName: string; base: string;
  } | null>(null);
  const [warningsOpen, setWarningsOpen] = useState(false);
  const drag = useRef<DragSelection | null>(null); const table = useRef<HTMLTableElement>(null);
  const hoveredColumn = useRef<{ column: HTMLTableColElement; header: HTMLTableCellElement | null } | null>(null);
  const readPromise = useRef<Promise<PaymentsWorkspaceState> | null>(null); const exportPromise = useRef<Promise<void> | null>(null);
  const readyRef = useRef(ready); const blockedRef = useRef(blocked); const saveGeneration = useRef(0); const browserInitialized = useRef(Boolean(initialData));
  readyRef.current = ready; blockedRef.current = blocked;
  const saveQueue = useMemo(() => new WorkspaceSaveQueue((payload) => invoke<void>("save_workspace_draft", { variant: DRAFT_VARIANT, payload: validatePaymentsDraftPayload(payload) })), []);
  const baselineRoster = source?.ready && !source.blocked ? source.paymentRosterData : undefined;
  const calculation = useMemo(() => {
    if (!ready || blocked) return { state: workspace, warnings: [], error: "" };
    try { return { ...resolvePaymentWorkspace(workspace, pbdSource, today, source), error: "" }; }
    catch (error: unknown) { return { state: workspace, warnings: [], error: `Не вдалося оновити виплати з БЧС: ${message(error)}` }; }
  }, [ready, blocked, workspace, pbdSource, today, source]);
  const resolvedWorkspace = calculation.state;
  const payload = useMemo(() => serializePaymentsWorkspace(resolvedWorkspace), [resolvedWorkspace]); const latestPayload = useRef(payload); latestPayload.current = payload;
  const month = resolvedWorkspace.months[resolvedWorkspace.selectedMonth]; const days = useMemo(() => paymentDays(month.month), [month.month]);
  const [scrollMemory] = useState<EditorScrollMemory>(() => new Map());
  const { element: viewport, bindings: scroll, resetTop } = useEditorScroll(scrollMemory, month.month);
  const monthRef = useRef(month); monthRef.current = month; const disabled = !ready || blocked || exporting || !!tableAction || !!pendingImport;
  const disabledRef = useRef(disabled); disabledRef.current = disabled;
  const sourceAvailable = Boolean(source?.ready && !source.blocked && !source.busy);
  const filtered = useMemo(() => filterPaymentPeople(month.people, query), [month.people, query]);
  const ownPeople = filtered.filter((person) => person.category === "regular"); const externalPeople = filtered.filter((person) => person.category !== "regular");
  const issues = useMemo(() => paymentExportIssues(month), [month]);
  const selectedPerson = selection ? month.people.find((person) => person.id === selection.personId) : undefined;

  useEffect(() => { if (resolvedWorkspace !== workspace) setWorkspace((current) => current === workspace ? resolvedWorkspace : current); }, [resolvedWorkspace, workspace]);
  useEffect(() => { if (calculation.error) setNotice({ kind: "error", text: calculation.error }); }, [calculation.error]);
  useEffect(() => {
    const updateDate = () => setToday(currentBcsPaymentDate());
    const timer = window.setInterval(updateDate, 30_000);
    window.addEventListener("focus", updateDate);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", updateDate); };
  }, []);
  useEffect(() => {
    if (!native) {
      if (source?.ready && !source.blocked && !browserInitialized.current) {
        browserInitialized.current = true;
        setWorkspace((current) => updatePaymentMonth(current, (record) => syncPaymentPeople({ ...record, parameters: { ...record.parameters, unitShortName: record.parameters.unitShortName || source.unitName } }, source.data)));
      }
      return;
    }
    if (!source?.ready || readyRef.current) return;
    let disposed = false;
    if (!readPromise.current) readPromise.current = readPaymentsWorkspace(() => invoke<string | null>("load_workspace_draft", { variant: DRAFT_VARIANT }), source.unitName, source.blocked ? undefined : source.data);
    void readPromise.current.then((restored) => { if (!disposed) { setWorkspace(restored); setBlocked(false); setNotice(null); setSaveStatus("saved"); } })
      .catch((error: unknown) => { if (!disposed) { setBlocked(true); setNotice({ kind: "error", text: `${message(error)} Збережені виплати не перезаписано. Повторіть завантаження.` }); } })
      .finally(() => { if (!disposed) setReady(true); });
    return () => { disposed = true; };
  }, [native, source?.ready, source?.blocked, source?.unitName, source?.data, loadAttempt]);
  useEffect(() => {
    if (!native || !ready || blocked) return;
    const generation = ++saveGeneration.current; setSaveStatus("saving");
    void saveQueue.enqueue(payload).then(() => { if (generation === saveGeneration.current) setSaveStatus("saved"); })
      .catch((error: unknown) => { if (generation === saveGeneration.current) { setSaveStatus("error"); setNotice({ kind: "error", text: `Зміни виплат ще не збережені: ${message(error)}` }); } });
  }, [native, ready, blocked, payload, saveQueue]);
  useEffect(() => {
    if (!native) return;
    return registerWorkspaceFlush(async () => { await exportPromise.current; if (!readyRef.current || blockedRef.current) return; await saveQueue.enqueue(latestPayload.current); await saveQueue.flush(); });
  }, [native, saveQueue]);
  const closeSelection = useCallback(() => setSelection(null), []);
  const changeZoom = useCallback((value: number) => { setSelection(null); setZoom(Math.max(50, Math.min(150, value))); }, []);
  useEffect(() => {
    const element = viewport.current;
    if (!element || !active) return;
    const wheel = (event: WheelEvent) => { if (!event.ctrlKey && !event.metaKey) return; event.preventDefault(); setSelection(null); setZoom((current) => Math.max(50, Math.min(150, current + (event.deltaY < 0 ? 10 : -10)))); };
    element.addEventListener("wheel", wheel, { passive: false }); return () => element.removeEventListener("wheel", wheel);
  }, [active, viewport]);
  const openCell = useCallback((anchor: HTMLButtonElement, personId: string, date: string) => { if (!disabledRef.current) setSelection({ personId, dates: [date], anchor }); }, []);
  const beginSelection = useCallback((event: React.MouseEvent<HTMLButtonElement>, personId: string, date: string) => {
    if (event.button !== 0 || disabledRef.current) return; event.preventDefault(); setSelection(null);
    drag.current = { personId, start: date, end: date, anchor: event.currentTarget }; setDragPreview({ personId, start: date, end: date });
  }, []);
  const extendSelection = useCallback((event: React.MouseEvent<HTMLButtonElement>, personId: string, date: string) => {
    const current = drag.current; if (!current || current.personId !== personId || event.buttons !== 1 || current.end === date) return;
    current.end = date; current.anchor = event.currentTarget; setDragPreview({ personId, start: current.start < date ? current.start : date, end: current.start > date ? current.start : date });
  }, []);
  useEffect(() => {
    const finish = () => { const current = drag.current; drag.current = null; setDragPreview(null); if (current && !disabledRef.current) setSelection({ personId: current.personId, dates: paymentSelectionDates(paymentDays(monthRef.current.month), current.start, current.end), anchor: current.anchor }); };
    const cancel = () => { drag.current = null; setDragPreview(null); };
    document.addEventListener("mouseup", finish); window.addEventListener("blur", cancel);
    return () => { document.removeEventListener("mouseup", finish); window.removeEventListener("blur", cancel); };
  }, []);
  const openPerson = useCallback((person: PaymentPerson) => { setSelection(null); setPersonDraft({ ...person }); }, []);
  const clearHover = useCallback(() => { hoveredColumn.current?.column.classList.remove("payment-column-hover"); hoveredColumn.current?.header?.classList.remove("payment-column-hover"); hoveredColumn.current = null; }, []);
  const hoverColumn = useCallback((event: React.PointerEvent<HTMLTableElement>) => {
    const cell = event.target instanceof Element ? event.target.closest("td") : null; if (!(cell instanceof HTMLTableCellElement)) return;
    const column = event.currentTarget.querySelectorAll<HTMLTableColElement>("col").item(cell.cellIndex); if (!column || hoveredColumn.current?.column === column) return;
    clearHover(); const header = event.currentTarget.tHead?.rows.item(0)?.cells.item(cell.cellIndex) ?? null; column.classList.add("payment-column-hover"); header?.classList.add("payment-column-hover"); hoveredColumn.current = { column, header };
  }, [clearHover]);

  function changeMonth(value: string) {
    if (disabled) return;
    try { paymentDays(value); setWorkspace((current) => openPaymentsMonth(refreshPaymentWorkspace(current, pbdSource, today, baselineRoster).state, value, source?.unitName ?? "", sourceAvailable ? source?.data : undefined)); setSelection(null); setPersonDraft(null); setNotice(null); }
    catch (error: unknown) { setNotice({ kind: "error", text: message(error) }); }
  }
  function applyDays(status: PaymentDayChoice | "") {
    if (!selection || disabled) return;
    if (selectedPerson?.discipline) return;
    try {
      const { personId, dates } = selection; const expectedMonth = month.month;
      setWorkspace((current) => current.selectedMonth !== expectedMonth ? current : updatePaymentMonth(refreshPaymentWorkspace(current, pbdSource, today, baselineRoster).state, (record) => setPaymentDays(record, personId, dates, status)));
      setSelection(null);
    }
    catch (error: unknown) { setNotice({ kind: "error", text: message(error) }); }
  }
  function shiftMonth(direction: -1 | 1) {
    try { changeMonth(shiftPaymentMonth(month.month, direction)); }
    catch (error: unknown) { setNotice({ kind: "error", text: message(error) }); }
  }
  function applyPerson(person: PaymentPerson) {
    setWorkspace((current) => applyPaymentPersonMetadata(refreshPaymentWorkspace(current, pbdSource, today, baselineRoster).state, person));
    setPersonDraft(null); setConfirmPerson(null);
  }
  function savePerson() {
    if (!personDraft || disabled) return;
    const original = month.people.find((person) => person.id === personDraft.id);
    if (original && original.discipline !== personDraft.discipline) { setConfirmPerson(personDraft); return; }
    applyPerson(personDraft);
  }
  function refreshPeople() {
    if (!sourceAvailable || !source || disabled) return;
    try { const expectedMonth = month.month; setWorkspace((current) => current.selectedMonth !== expectedMonth ? current : updatePaymentMonth(refreshPaymentWorkspace(current, pbdSource, today, baselineRoster).state, (record) => syncPaymentPeople(record, source.data))); setNotice({ kind: "success", text: "Список оновлено з Даних. Ручні значення та раніше збережені військовослужбовці залишились без змін." }); }
    catch (error: unknown) { setNotice({ kind: "error", text: message(error) }); }
  }
  async function retrySave() { setSaveStatus("saving"); try { await saveQueue.enqueue(latestPayload.current); await saveQueue.flush(); setSaveStatus("saved"); } catch (error: unknown) { setSaveStatus("error"); setNotice({ kind: "error", text: message(error) }); } }
  function retryLoad() { readPromise.current = null; readyRef.current = false; setReady(false); setBlocked(false); setLoadAttempt((value) => value + 1); }
  function mergeRows(keepId: string, oldId: string) {
    if (disabled) return;
    try {
      const next = mergePaymentDuplicates(resolvedWorkspace, keepId, oldId, baselineRoster);
      validatePaymentsDraftPayload(serializePaymentsWorkspace(next));
      setWorkspace(next);
      setSelection(null);
      setNotice({ kind: "success", text: "Рядки об’єднано. Виплати збережено під обраним ПІБ." });
    } catch (error) { setNotice({ kind: "error", text: message(error) }); }
  }

  function transferTable(action: "import" | "export") {
    if (!native || disabled || calculation.error) return;
    const filters = [{ name: "Таблиця виплат Excel", extensions: ["xlsx"] }];
    const operation = trackWorkspaceOperation(exportPromise, async () => {
      setTableAction(action); setSelection(null); setNotice(null);
      try {
        await saveQueue.enqueue(payload);
        await saveQueue.flush();
        if (action === "export") {
          const path = await save({ title: "Експорт таблиці виплат", defaultPath: paymentTableFileName(month, source?.unitName), filters });
          if (!path) return;
          const saved = await exportPaymentTable(buildPaymentTable(month, source?.unitName), path);
          setNotice({ kind: "success", text: "Таблицю виплат збережено · " + saved });
          return;
        }
        const path = await open({ title: "Імпорт таблиці виплат із Редактора", multiple: false, directory: false, filters });
        if (!path) return;
        const table = await readPaymentTable(path);
        const target = table.month === resolvedWorkspace.selectedMonth ? resolvedWorkspace
          : resolvePaymentWorkspace(openPaymentsMonth(resolvedWorkspace, table.month, source?.unitName ?? "",
            sourceAvailable ? source?.data : undefined), pbdSource, today, source).state;
        const plan = planPaymentImport(target.months[table.month], table);
        setPendingImport({ state: target, plan, fileName: path.split(/[\\/]/u).at(-1) ?? "", unitName: table.unitName, base: payload });
      } catch (error) { setNotice({ kind: "error", text: message(error) }); }
      finally { setTableAction(null); }
    });
    void operation.catch(() => undefined);
  }

  function confirmImport(selection: PaymentImportSelection) {
    if (!pendingImport || pendingImport.base !== latestPayload.current || !ready || blocked || calculation.error) return;
    try {
      const { plan, state } = pendingImport;
      const result = applyPaymentTable(plan, selection);
      if (result === plan.month) return;
      const next = updatePaymentMonth(state, () => result);
      validatePaymentsDraftPayload(serializePaymentsWorkspace(next));
      const counts = importCounts(plan, selection);
      setWorkspace(next);
      setPendingImport(null); setQuery(""); resetTop();
      setNotice({ kind: "success", text: "Імпортовано за " + paymentMonthLabel(result.month) +
        ". Нових осіб — " + counts.added + ", заповнено клітинок — " + counts.days + ", замінено — " + counts.overwritten + "." });
    } catch (error) { setNotice({ kind: "error", text: message(error) }); }
  }

  function exportReport(kind: ReportKind) {
    if (!native || disabled || issues.length) return;
    const snapshot = month; setReportsOpen(false);
    const operation = trackWorkspaceOperation(exportPromise, async () => {
      setExporting(true); setNotice(null);
      try {
        await saveQueue.enqueue(latestPayload.current); await saveQueue.flush();
        const selected = await save({ title: kind === "duty" ? "Зберегти рапорт на ДВ" : "Зберегти рапорт на 10к", defaultPath: paymentFileName(snapshot, kind), filters: [{ name: "Excel", extensions: ["xlsx"] }] });
        if (!selected) return;
        const outputPath = /\.xlsx$/iu.test(selected) ? selected : `${selected}.xlsx`;
        const path = await invoke<string>("payments_export_report", { report: buildPaymentReport(snapshot, kind), outputPath });
        setNotice({ kind: "success", text: `Рапорт збережено: ${path}` });
      } catch (error: unknown) { setNotice({ kind: "error", text: message(error) }); throw error; }
      finally { setExporting(false); }
    });
    void operation.catch(() => undefined);
  }
  function row(person: PaymentPerson) {
    const chosen = dragPreview?.personId === person.id ? dragPreview : selection?.personId === person.id ? { start: selection.dates[0], end: selection.dates[selection.dates.length - 1] } : undefined;
    return <PaymentRow key={person.id} person={person} days={days} disabled={disabled} selectedStart={chosen?.start ?? ""} selectedEnd={chosen?.end ?? ""} onBegin={beginSelection} onExtend={extendSelection} onOpen={openCell} onPerson={openPerson} />;
  }
  if (!active) return null;
  return <section className="crew-register payments-workspace" aria-label="Облік виплат">
    <header className="crew-register-header"><div><h2>Виплати</h2><span className={`crew-register-status${saveStatus === "error" ? " error" : ""}`}>{!native ? "Перегляд у браузері · без збереження на диск" : !ready ? "Завантаження виплат…" : blocked ? "Збережені дані недоступні" : saveStatus === "saving" ? "Збереження…" : saveStatus === "error" ? "Зміни не збережено" : "Зміни збережено"}</span></div>
      <div className="crew-register-actions">
        {blocked && <button type="button" className="crew-button" onClick={retryLoad}><RefreshCw size={16} />Повторити завантаження</button>}
        {saveStatus === "error" && !blocked && <button type="button" className="crew-button" onClick={() => void retrySave()}>Повторити збереження</button>}
        {calculation.warnings.length > 0 && <button type="button" className="crew-button" onClick={() => setWarningsOpen(true)}>Перевірити дані ({calculation.warnings.length})</button>}
        <PaymentMergeButton state={resolvedWorkspace} roster={baselineRoster} disabled={disabled || !!calculation.error} onMerge={mergeRows} />
        <button type="button" className="crew-button" disabled={disabled || !native || !!calculation.error}
          aria-description="Додати таблицю виплат із Редактора у форматі XLSX" onClick={() => transferTable("import")}>
          <Upload size={16} />{tableAction === "import" ? "Читання…" : "Імпорт виплат"}</button>
        <button type="button" className="crew-button" disabled={disabled || !native || !month.people.length || !!calculation.error}
          aria-description="Зберегти місячну таблицю XLSX для іншого Редактора або Зведення" onClick={() => transferTable("export")}>
          <FileSpreadsheet size={16} />{tableAction === "export" ? "Збереження…" : "Експорт таблиці"}</button>
        <button type="button" className="crew-button" disabled={disabled} onClick={() => setParametersDraft({ ...month.parameters, combatAreas: [...month.parameters.combatAreas] })}><Settings2 size={17} />Параметри РДВ</button><button type="button" className="crew-button primary" disabled={disabled || !native || !month.people.length} onClick={() => setReportsOpen(true)}><Download size={17} />{exporting ? "Формування…" : "Сформувати рапорт"}</button>
      </div>
    </header>
    <div className="payments-toolbar"><div className="payments-month-navigation" role="group" aria-label="Перехід між місяцями"><button className="crew-button icon" type="button" aria-label="Попередній місяць" disabled={disabled || month.month === "2000-01"} onClick={() => shiftMonth(-1)}><ChevronLeft size={20} /></button><label className="payments-month-label"><CalendarDays size={18} /><strong>{paymentMonthLabel(month.month)}</strong><input aria-label="Місяць виплат" type="month" min="2000-01" max="2200-12" value={month.month} disabled={disabled} onChange={(event) => { if (event.target.value) changeMonth(event.target.value); }} /></label><button className="crew-button icon" type="button" aria-label="Наступний місяць" disabled={disabled || month.month === "2200-12"} onClick={() => shiftMonth(1)}><ChevronRight size={20} /></button></div>
      <label className="payments-search"><Search size={17} /><input aria-label="Пошук військовослужбовця у виплатах" placeholder="Пошук військовослужбовця" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <button type="button" className="crew-button" disabled={disabled || !sourceAvailable} onClick={refreshPeople}><RefreshCw size={16} />Оновити список із Даних</button>
      <div className="payments-zoom" role="group" aria-label="Масштаб таблиці виплат"><button className="crew-button icon" type="button" aria-label="Зменшити масштаб" disabled={zoom <= 50} onClick={() => changeZoom(zoom - 10)}><Minus size={16} /></button><button className="crew-button" type="button" aria-label="Відновити масштаб 100 відсотків" onClick={() => changeZoom(100)}>{zoom}%</button><button className="crew-button icon" type="button" aria-label="Збільшити масштаб" disabled={zoom >= 150} onClick={() => changeZoom(zoom + 10)}><Plus size={16} /></button></div>
    </div>
    <div className="payments-table-viewport" ref={scroll.ref} onScroll={(event) => { scroll.onScroll(event); if (selection) closeSelection(); }} aria-busy={!ready}>
      <table ref={table} className="payments-matrix" style={{ "--payment-zoom": zoom / 100, "--payment-day-count": days.length } as CSSProperties} onPointerOver={hoverColumn} onPointerLeave={clearHover}>
        <colgroup><col className="payment-person-column" />{days.map((date) => <col className="payment-day-column" key={date} />)}</colgroup>
        <thead><tr><th scope="col">Військовослужбовці <small>{month.people.length}</small></th>{days.map((date) => <th scope="col" key={date}>{Number(date.slice(-2))}</th>)}</tr></thead>
        <tbody>{ownPeople.map(row)}{externalPeople.length > 0 && <tr className="payments-external-divider"><th colSpan={days.length + 1}>Тимчасово прибулі, прикомандировані та оперативне підпорядкування</th></tr>}{externalPeople.map(row)}</tbody>
      </table>
      {ready && !blocked && !filtered.length && <div className="payments-empty"><Users size={24} /><strong>{query ? "Нікого не знайдено" : "Додайте військовослужбовців у Даних"}</strong>{!query && <><span>Без підтверджених даних або ручного вибору день залишається незаповненим.</span><button type="button" className="crew-button" onClick={onOpenData}>Відкрити Дані</button></>}</div>}
    </div>
    {pendingImport && <PaymentTableDialog plan={pendingImport.plan} currentMonth={month.month} fileName={pendingImport.fileName}
      unitName={pendingImport.unitName} stale={pendingImport.base !== payload || !!calculation.error || blocked}
      onClose={() => setPendingImport(null)} onApply={confirmImport} />}
    {selection && selectedPerson && !disabled && <PaymentCellPopover selection={selection} person={selectedPerson} onClose={closeSelection} onChange={applyDays} />}
    {warningsOpen && <EditorDialog title="Перевірка джерел виплат" className="payments-parameters-dialog" onClose={() => setWarningsOpen(false)} showCancel={false} submitLabel="Закрити" onSubmit={(event) => { event.preventDefault(); setWarningsOpen(false); }}>
      {calculation.warnings.length ? <ul className="payments-validation-list">{calculation.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul> : <p>Зауважень до джерел немає.</p>}
    </EditorDialog>}
    {personDraft && <EditorDialog title={`Реквізити виплат · ${personDraft.fullName}`} onClose={() => setPersonDraft(null)} onSubmit={(event) => { event.preventDefault(); savePerson(); }} className="payments-person-dialog">
      <div className="payments-person-details"><strong>{personDraft.rank}</strong><span>{personDraft.position}</span><span>{personDraft.unitName}</span></div>
      <div className="payments-form-grid"><label><span>ІПН для рапорту</span><input aria-label="ІПН для рапорту" inputMode="numeric" value={personDraft.taxId} onChange={(event) => setPersonDraft({ ...personDraft, taxId: event.target.value })} /></label><label><span>Категорія обліку</span><CustomSelect ariaLabel="Категорія обліку для виплат" value={personDraft.category} options={CATEGORY_OPTIONS} portal onChange={(category) => setPersonDraft({ ...personDraft, category })} /></label></div>
      <label className="payments-checkbox"><input type="checkbox" checked={personDraft.includedInReport} onChange={(event) => setPersonDraft({ ...personDraft, includedInReport: event.target.checked })} /><span>Включати до рапортів за цей місяць</span></label>
      <label className="payments-discipline-field"><span>Ненарахування за весь місяць</span><CustomSelect ariaLabel="Дисциплінарний стан місяця" value={personDraft.discipline || "none"} options={DISCIPLINE_OPTIONS} portal onChange={(value) => setPersonDraft({ ...personDraft, discipline: value === "АЛКО" || value === "СЗЧ" ? value : "" })} /></label>
      <p className="payments-field-help">АЛКО та СЗЧ обираються вручну з підтвердженням. Вони виключають оплачувані періоди за весь місяць. Попередні ручні значення зберігаються.</p>
      <div className="payments-person-counts">Днів: 100 — {paymentCounts(personDraft, month.month).hundred}, 30 — {paymentCounts(personDraft, month.month).thirty}, 10 — {paymentCounts(personDraft, month.month).ten}. Не заповнено — {paymentCounts(personDraft, month.month).unfilled}.</div>
    </EditorDialog>}
    {confirmPerson && <EditorDialog title="Підтвердити зміну ненарахування" onClose={() => setConfirmPerson(null)} submitLabel="Підтвердити" destructive={Boolean(confirmPerson.discipline)} onSubmit={(event) => { event.preventDefault(); applyPerson(confirmPerson); }} className="payments-confirm-dialog"><p><strong>{confirmPerson.fullName}</strong></p><p>{confirmPerson.discipline ? `Застосувати ${confirmPerson.discipline} за весь ${paymentMonthLabel(month.month)}? Ця людина потрапить до таблиці ненарахувань, а не до оплачуваних періодів.` : "Зняти ненарахування за цей місяць? Раніше внесені суми знову враховуватимуться у рапортах."}</p></EditorDialog>}
    {parametersDraft && <EditorDialog title={`Параметри РДВ · ${paymentMonthLabel(month.month)}`} onClose={() => setParametersDraft(null)} onSubmit={(event) => { event.preventDefault(); setWorkspace((current) => updatePaymentMonth(current, (record) => ({ ...record, parameters: parametersDraft }))); setParametersDraft(null); }} className="payments-parameters-dialog">
      <div className="payments-form-grid">{PARAMETER_FIELDS.map((field) => <label className={field.multiline ? "payments-form-wide" : undefined} key={field.key}><span>{field.label}</span>{field.multiline ? <textarea rows={3} value={parametersDraft[field.key]} onChange={(event) => setParametersDraft({ ...parametersDraft, [field.key]: event.target.value })} /> : <input value={parametersDraft[field.key]} onChange={(event) => setParametersDraft({ ...parametersDraft, [field.key]: event.target.value })} />}</label>)}</div>
      <section className="payments-combat-areas"><h4>Райони виконання бойових завдань</h4>{parametersDraft.combatAreas.map((area, index) => <div key={index}><label><span>Район {index + 1}</span><input value={area} onChange={(event) => setParametersDraft({ ...parametersDraft, combatAreas: parametersDraft.combatAreas.map((value, item) => item === index ? event.target.value : value) })} /></label><button type="button" className="bcs-data-icon-button" aria-label={`Видалити район ${index + 1}`} onClick={() => setParametersDraft({ ...parametersDraft, combatAreas: parametersDraft.combatAreas.filter((_, item) => item !== index) })}><Trash2 size={17} /></button></div>)}<button type="button" className="bcs-data-button" onClick={() => setParametersDraft({ ...parametersDraft, combatAreas: [...parametersDraft.combatAreas, ""] })}><Plus size={16} />Додати район</button></section>
    </EditorDialog>}
    {reportsOpen && <EditorDialog title={`Сформувати рапорт · ${paymentMonthLabel(month.month)}`} onClose={() => setReportsOpen(false)} onSubmit={(event) => { event.preventDefault(); setReportsOpen(false); }} submitLabel="Закрити" showCancel={false} className="payments-report-dialog">
      {issues.length > 0 && <div className="payments-report-issues" role="alert"><strong>Перед формуванням перевірте:</strong><ul>{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul><button type="button" className="bcs-data-button" onClick={() => { setReportsOpen(false); setParametersDraft({ ...month.parameters, combatAreas: [...month.parameters.combatAreas] }); }}>Відкрити параметри РДВ</button></div>}
      <div className="payments-report-options"><button type="button" disabled={Boolean(issues.length) || exporting || !native} onClick={() => exportReport("duty")}><FileText size={22} /><span><strong>Рапорт на ДВ</strong><small>100 та 30 тисяч, ненарахування й прикомандировані</small></span></button><button type="button" disabled={Boolean(issues.length) || exporting || !native} onClick={() => exportReport("tenK")}><FileText size={22} /><span><strong>Рапорт на 10к</strong><small>10 тисяч та ненарахування</small></span></button></div>
    </EditorDialog>}
  </section>;
}
