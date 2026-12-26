import { useEffect, useMemo, useState, type ReactNode, type Ref } from "react";
import { ArrowDown, ArrowUp, Check, Plus, Search, Trash2, Users } from "lucide-react";
import CustomSelect from "./CustomSelect";
import { EditorDialog } from "./EditorDialog";
import { isEditorKsp, type BcsEditorData, type BcsPosition } from "./bcsEditorData";
import type { SharedEditorBridge } from "./editorShared";
import { PBD_SECTIONS, PBD_TEXT_LIMIT, type PbdDay, type PbdParticipant } from "./pbdModel";
import PbdReferenceDialog from "./PbdReferenceDialog";
import { PBD_KSP_KEYS, refreshPbdKspReferences } from "./PbdKspReference";
import {
  pbdMissingCrewFields, pbdPositionsInSector, pbdReferenceCrew, pbdReferencePosition, pbdWorkSectors,
  type PbdReferenceCompletion, type PbdReferenceEditResult,
} from "./pbdReferences";
import {
  PBD_EVENT_TYPES, PBD_CREW_DUTY_TASKS, createPbdDuty, createPbdMember, createPbdPeriod, createPbdStrip, createPbdTypedEvent,
  emptyPbdStructured, formatPbdPeriod, pbdTypedEventText, type PbdCrew, type PbdMember, type PbdPeriod,
  type PbdStructured, type PbdStructuredBlock, type PbdTypedEventKind,
} from "./pbdStructured";

function Field({ label, value, onChange, disabled, type = "text" }: { label: string; value: string; onChange: (value: string) => void; disabled: boolean; type?: string }) {
  return <label className="pbd-field"><span>{label}</span><input aria-label={label} type={type} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} /></label>;
}
function Remove({ label, disabled, onClick, confirm = false }: { label: string; disabled: boolean; onClick: () => void; confirm?: boolean }) {
  const [open, setOpen] = useState(false);
  return <><button type="button" className="pbd-icon-danger" aria-label={label} title={label} disabled={disabled} onClick={() => confirm ? setOpen(true) : onClick()}><Trash2 size={15} /></button>{open && <EditorDialog title="Видалити запис із ПБД?" destructive submitLabel="Видалити" onClose={() => setOpen(false)} onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); setOpen(false); if (!disabled) onClick(); }}><p>{label}. Запис і його вкладені дані буде прибрано лише з донесення за обрану добу. Склад екіпажу та довідники не змінюються.</p></EditorDialog>}</>;
}
function Add({ children, disabled, onClick }: { children: ReactNode; disabled: boolean; onClick: () => void }) {
  return <button type="button" className="crew-button" disabled={disabled} onClick={onClick}><Plus size={15} />{children}</button>;
}
function move<T>(items: T[], index: number, offset: number): T[] {
  if (index + offset < 0 || index + offset >= items.length) return items;
  const result = [...items]; [result[index], result[index + offset]] = [result[index + offset], result[index]]; return result;
}
function Facts({ rows }: { rows: [string, string][] }) {
  return <dl className="pbd-reference-facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value.trim() || "Не заповнено в Даних"}</dd></div>)}</dl>;
}
export function PbdPeriodsEditor({ periods, date, disabled, label, onChange }: { periods: PbdPeriod[]; date: string; disabled: boolean; label: string; onChange: (periods: PbdPeriod[]) => void }) {
  return <div className="pbd-periods-editor">{periods.map((period, index) => <div className="pbd-period-row" key={period.id}><div className="pbd-field-grid">{([
    ["startDate", "З дати", "date"], ["startTime", "З часу", "time"], ["endDate", "До дати", "date"], ["endTime", "До часу", "time"],
  ] as const).map(([key, title, type]) => <Field key={key} label={title + " · " + label + " · " + (index + 1)} type={type} value={period[key]} disabled={disabled} onChange={(value) => onChange(periods.map((item) => item.id === period.id ? { ...item, [key]: value } : item))} />)}</div><Remove label={"Прибрати період " + (index + 1) + " · " + label} disabled={disabled} onClick={() => onChange(periods.filter((item) => item.id !== period.id))} /></div>)}<Add disabled={disabled} onClick={() => onChange([...periods, createPbdPeriod(date)])}>Період участі</Add></div>;
}
function PeoplePicker({ participants, disabled, label, onChoose, excluded = [] }: { participants: PbdParticipant[]; disabled: boolean; label: string; onChoose: (person: PbdParticipant) => void; excluded?: string[] }) {
  const [search, setSearch] = useState("");
  const terms = search.trim().toLocaleLowerCase("uk").split(/\s+/u).filter(Boolean);
  const options = participants.filter((person) => !excluded.includes(person.id) && terms.every((term) => [person.fullName, person.callsign, person.position, person.unitName].join(" ").toLocaleLowerCase("uk").includes(term)));
  return <div className="pbd-person-picker"><label className="pbd-people-search"><Search size={14} /><input aria-label={"Пошук · " + label} type="search" value={search} placeholder="ПІБ, позивний, підрозділ" disabled={disabled} onChange={(event) => setSearch(event.target.value)} /></label><CustomSelect ariaLabel={label} value="" disabled={disabled || !options.length} portal options={options.map((person) => ({ value: person.id, label: [person.rank, person.fullName, person.callsign ? "(" + person.callsign + ")" : "", person.unitName].filter(Boolean).join(" · ") }))} placeholder={options.length ? "Обрати військовослужбовця" : "Немає доступних людей"} onChange={(id) => { const person = options.find((item) => item.id === id); if (person) onChoose({ ...person }); }} /></div>;
}

export function PbdMembersEditor({ members, participants, date, disabled, onChange, periods = true, roles = false, reportOnly = false }: {
  members: PbdMember[]; participants: PbdParticipant[]; date: string; disabled: boolean; onChange: (members: PbdMember[]) => void; periods?: boolean; roles?: boolean; reportOnly?: boolean;
}) {
  const included = members.filter((member) => member.included !== false).length;
  return <section className="pbd-members-editor"><h4><Users size={15} />{reportOnly ? "Фактичний склад · до ПБД " + included + " із " + members.length : "Залучений особовий склад · " + members.length}</h4>
    {!reportOnly && <PeoplePicker participants={participants} label="Додати учасника" disabled={disabled} excluded={members.map((member) => member.person.id)} onChoose={(person) => onChange([...members, createPbdMember(person, date)])} />}
    {members.map((member) => <div className={"pbd-member-record" + (member.included === false ? " is-excluded" : "")} key={member.id}>
      {reportOnly && <label className="pbd-report-member-check"><input type="checkbox" aria-label={"Подавати в ПБД · " + member.person.fullName} checked={member.included !== false} disabled={disabled} onChange={(event) => onChange(members.map((item) => item.id === member.id ? { ...item, included: event.target.checked } : item))} /><span>{[member.person.rank, member.person.fullName].filter(Boolean).join(" ")}{member.person.callsign ? " (" + member.person.callsign + ")" : ""}</span></label>}
      {(member.included !== false || !reportOnly) && <details className="pbd-member-row" open={!periods}><summary>{reportOnly ? <>Періоди участі<small>{member.periods.map(formatPbdPeriod).join(", ") || "Час участі не вказано"}</small></> : [member.person.rank, member.person.fullName].filter(Boolean).join(" ") + (member.person.callsign ? " (" + member.person.callsign + ")" : "")}</summary><div className="pbd-member-content"><div className="pbd-compact-heading"><small>{[member.person.position, member.person.unitName].filter(Boolean).join(" · ")}</small>{!reportOnly && <Remove label={"Прибрати учасника " + member.person.fullName} disabled={disabled} onClick={() => onChange(members.filter((item) => item.id !== member.id))} />}</div>{roles && <CustomSelect ariaLabel={"Участь · " + member.person.fullName} value={member.role} disabled={disabled} portal options={[{ value: "task", label: "Виконання завдання" }, { value: "guard", label: "Охорона та оборона групи" }]} onChange={(role) => onChange(members.map((item) => item.id === member.id ? { ...item, role } : item))} />}{periods && <PbdPeriodsEditor periods={member.periods} date={date} disabled={disabled} label={member.person.fullName} onChange={(periods) => onChange(members.map((item) => item.id === member.id ? { ...item, periods } : item))} />}</div></details>}
    </div>)}
    <small className="pbd-snapshot-help">{reportOnly ? "Галочка визначає лише подання за цю добу. Виключення з ПБД не видаляє людину з фактичного складу екіпажу, зберігає її знімок і періоди." : "Зберігається знімок ПІБ, звання та посади, включно з прикомандированими й тимчасово прибулими."}</small>
  </section>;
}

/** Fill only unresolved reference facts. Never replace report participation or captured facts. */
export function mergePbdCrewReferences(current: PbdCrew, canonical: PbdCrew): PbdCrew {
  const next = { ...current };
  for (const key of ["crewName", "unitName", "positionName", "mgrs", "locality", "task", "taskArea", "sourceCrewId", "sourcePositionId", "uavKind", "battleOrder"] as const) {
    if (!next[key]?.trim() && canonical[key]) next[key] = canonical[key];
  }
  if (!next.uavs.length) next.uavs = canonical.uavs.map((uav) => ({ ...uav }));
  else next.uavs = next.uavs.map((uav, index) => {
    const candidate = canonical.uavs.find((item) => item.id === uav.id) ?? canonical.uavs.find((item) => item.name.trim() && item.name === uav.name) ?? (!uav.name.trim() ? canonical.uavs[index] : undefined);
    return candidate ? { ...uav, name: uav.name.trim() ? uav.name : candidate.name, serialNumber: uav.serialNumber.trim() ? uav.serialNumber : candidate.serialNumber } : uav;
  });
  if (next.inBro === undefined && canonical.inBro !== undefined) next.inBro = canonical.inBro;
  // New BRO wording is opt-in for old snapshots, never a silent history rewrite.
  if (current.broScope !== undefined || current.inBro === undefined) {
    for (const key of ["broUnit", "responsibilityUnit", "interactionUnit"] as const) if (!next[key]?.trim() && canonical[key]) next[key] = canonical[key];
    if (next.broScope === undefined && canonical.broScope !== undefined) next.broScope = canonical.broScope;
  }
  if (next.dutyTask === undefined && !current.task.trim() && canonical.dutyTask !== undefined) next.dutyTask = canonical.dutyTask;
  return next;
}

type MissingKey = ReturnType<typeof pbdMissingCrewFields>[number]["key"];
/** Explicit reference edits replace facts only; participation and flight evidence belong to this report. */
export function replacePbdCrewReferences(current: PbdCrew, canonical: PbdCrew): PbdCrew {
  return { ...canonical, id: current.id, unitName: current.unitName, members: current.members, flightState: current.flightState, flights: current.flights, dutyTask: current.dutyTask };
}
export type ReferenceEditorTarget = { kind: "strip" | "position" | "crew" | "duty" | "event"; stripId?: string; crewId?: string; reportCrewId?: string; reportPositionId?: string; positionId?: string; dutyId?: string; eventId?: string };
type ReferenceLink = { kind: "crew" | "position"; stripId: string; reportId: string; sourceId: string };
export function linkPbdReferenceSelection(value: PbdStructured, target: ReferenceLink, data: BcsEditorData): PbdStructured {
  if (target.kind === "crew" && !data.blocks.some((block) => block.kind === "crew" && block.id === target.sourceId)
    || target.kind === "position" && !data.positions.some((position) => position.id === target.sourceId && !isEditorKsp(position))) throw new Error("Вибраний запис уже недоступний. Оберіть інший.");
  return { ...value, strips: value.strips.map((strip) => strip.id !== target.stripId ? strip : target.kind === "crew"
    ? { ...strip, crews: strip.crews.map((crew) => crew.id === target.reportId ? { ...crew, sourceCrewId: target.sourceId, sourcePositionId: data.positionByBlock[target.sourceId] } : crew) }
    : { ...strip, positions: strip.positions.map((position) => position.id === target.reportId ? { ...position, sourcePositionId: target.sourceId } : position) }) };
}
export function refreshPbdReferenceSelection(value: PbdStructured, target: ReferenceEditorTarget, result: PbdReferenceEditResult, date: string, unitName: string): PbdStructured {
  const position = result.data.positions.find((item) => item.id === result.positionId);
  if (!position) return value;
  const context = { sourcePositionId: position.id, positionName: position.name, mgrs: position.mgrs ?? "", locality: position.locality ?? "", inBro: position.inBro ?? isEditorKsp(position) };
  if (target.kind === "duty") return { ...value, duties: value.duties.map((duty) => duty.id === target.dutyId ? { ...duty, sourcePositionId: position.id, mgrs: context.mgrs, locality: context.locality, inBro: context.inBro, kspName: position.name } : duty) };
  if (target.kind === "event") {
    const canonical = target.crewId ? pbdReferenceCrew(result.data, result.flightPlanByBlock, target.crewId, date, unitName) : null;
    return { ...value, events: value.events.map((event) => event.id !== target.eventId ? event : { ...event, ...context, ...(canonical ? { sourceCrewId: canonical.sourceCrewId, crewName: canonical.crewName, task: canonical.task } : {}) }) };
  }
  const strips = value.strips.map((strip) => ({ ...strip, positions: [...strip.positions], crews: [...strip.crews] }));
  const sector = position.workSector.trim();
  const key = (text: string) => text.trim().replace(/\s+/gu, " ").toLocaleUpperCase("uk");
  let destination = strips.find((strip) => key(strip.name) === key(sector));
  if (!destination) { destination = { ...createPbdStrip(), name: sector, sourceSector: sector }; strips.push(destination); }
  if (target.kind === "crew") {
    const original = strips.find((strip) => strip.id === target.stripId);
    const index = original?.crews.findIndex((crew) => crew.id === target.reportCrewId) ?? -1;
    const current = index >= 0 ? original?.crews[index] : undefined;
    const canonical = target.crewId ? pbdReferenceCrew(result.data, result.flightPlanByBlock, target.crewId, date, current?.unitName ?? unitName) : null;
    if (!original || !current || !canonical) return value;
    original.crews.splice(index, 1);
    destination.crews.splice(destination.id === original.id ? index : destination.crews.length, 0, replacePbdCrewReferences(current, canonical));
    const refreshedPosition = pbdReferencePosition(result.data, position.id, result.flightPlanByBlock);
    if (refreshedPosition) destination.positions = destination.positions.map((item) => item.sourcePositionId === position.id ? { ...refreshedPosition, id: item.id } : item);
  } else {
    const snapshot = pbdReferencePosition(result.data, position.id, result.flightPlanByBlock);
    if (!snapshot) return value;
    const original = strips.find((strip) => strip.id === target.stripId);
    const index = original?.positions.findIndex((item) => item.id === target.reportPositionId) ?? -1;
    const current = index >= 0 ? original?.positions[index] : undefined;
    if (current && original) original.positions.splice(index, 1);
    if (!destination.positions.some((item) => item.sourcePositionId === position.id)) destination.positions.splice(current && destination.id === original?.id ? index : destination.positions.length, 0, { ...snapshot, ...(current ? { id: current.id } : {}) });
  }
  return { ...value, strips };
}
function completionRequest(crewId: string, positionId: string | undefined, values: Partial<Record<MissingKey, string>>): PbdReferenceCompletion {
  return { crewId, positionId,
    crew: { ...(values.crewName?.trim() ? { name: values.crewName.trim() } : {}), ...(values.uavName?.trim() ? { uavName: values.uavName.trim() } : {}) },
    position: { ...(values.positionName?.trim() ? { name: values.positionName.trim() } : {}), ...(values.mgrs?.trim() ? { mgrs: values.mgrs.trim() } : {}), ...(values.locality?.trim() ? { locality: values.locality.trim() } : {}), ...Object.fromEntries((["broUnit", "responsibilityUnit", "interactionUnit"] as const).filter((key) => values[key]?.trim()).map((key) => [key, values[key]!.trim()])) },
    flight: { ...(values.boardNumber?.trim() ? { boardNumber: values.boardNumber.trim() } : {}), ...(values.area?.trim() ? { area: values.area.trim() } : {}), ...(values.task?.trim() ? { task: values.task.trim() } : {}) },
  };
}
const positionLabel = (position: BcsPosition) => [position.name || "Без назви", position.locality].filter(Boolean).join(" · ");
function legacyMode(day: PbdDay, value: PbdStructured, block: PbdStructuredBlock) {
  return (value.modes[block] ?? (day.values[block]?.trim() ? "manual" : "structured")) === "manual" && Boolean(day.values[block]?.trim());
}
function LegacyBlock({ block, title, day, value, disabled, onReplace }: { block: PbdStructuredBlock; title: string; day: PbdDay; value: PbdStructured; disabled: boolean; onReplace: () => void }) {
  if (!legacyMode(day, value, block)) return null;
  return <div className="pbd-legacy-reference"><strong>{title}: попередній текст</strong><p>Цей збережений текст не редагується. Щоб замінити його даними довідників, застосуйте конструктор.</p><details><summary>Показати збережений текст</summary><pre>{day.values[block]}</pre></details><button type="button" className="crew-button" disabled={disabled} onClick={onReplace}>Замінити конструктором</button></div>;
}

export default function PbdStructuredEditor({ day, data: suppliedData, participants, disabled, onChange, onValue, source, crewsRef }: {
  day: PbdDay; data: BcsEditorData | null; participants: PbdParticipant[]; disabled: boolean;
  crewsRef?: Ref<HTMLDetailsElement>;
  onChange: (structured: PbdStructured) => void; onValue: (key: string, value: string) => void;
  source?: SharedEditorBridge | null; onOpenData?: () => void;
}) {
  const data = source ? source.ready && !source.blocked ? source.data : null : suppliedData;
  const value = day.structured ?? emptyPbdStructured();
  const sectors = data ? pbdWorkSectors(data) : [];
  const kspPositions = data?.positions.filter(isEditorKsp) ?? [];
  const canWrite = Boolean(source?.ready && !source.blocked && !source.busy && source.completePbdReferences);
  const canEdit = Boolean(source?.ready && !source.blocked && !source.busy && source.editPbdReferences);
  const [referenceEdit, setReferenceEdit] = useState<ReferenceEditorTarget | null>(null);
  const [pendingLink, setPendingLink] = useState<ReferenceLink | null>(null);
  const [linkError, setLinkError] = useState("");
  useEffect(() => { setReferenceEdit(null); setPendingLink(null); }, [day.date]);
  const [editCrew, setEditCrew] = useState<{ strip: string; crew: string } | null>(null);
  const [editEventId, setEditEventId] = useState<string | null>(null);
  const [eventKind, setEventKind] = useState<PbdTypedEventKind>("arrival");
  const [pendingCatalog, setPendingCatalog] = useState<PbdStructured | null>(null);
  const [missingDraft, setMissingDraft] = useState<Partial<Record<MissingKey, string>>>({});
  const [completionError, setCompletionError] = useState("");
  const [closeMissing, setCloseMissing] = useState(false);
  const selectedStrip = value.strips.find((strip) => strip.id === editCrew?.strip);
  const selectedCrew = selectedStrip?.crews.find((crew) => crew.id === editCrew?.crew);
  const selectedEvent = value.events.find((event) => event.id === editEventId);
  const reference = useMemo(() => {
    if (!data || !selectedCrew?.sourceCrewId) return { canonical: null, missing: [], error: "" };
    try {
      return {
        canonical: pbdReferenceCrew(data, source?.flightPlanByBlock, selectedCrew.sourceCrewId, day.date, day.values.unit_short_name ?? "", selectedCrew.sourcePositionId),
        missing: pbdMissingCrewFields(data, source?.flightPlanByBlock, selectedCrew.sourceCrewId, selectedCrew.sourcePositionId).filter((field) => selectedCrew.dutyTask !== "propertyGuard" || field.key !== "area" && field.key !== "task"), error: "",
      };
    } catch (error: unknown) { return { canonical: null, missing: [], error: error instanceof Error ? error.message : String(error) }; }
  }, [data, source?.flightPlanByBlock, selectedCrew?.sourceCrewId, selectedCrew?.sourcePositionId, selectedCrew?.dutyTask, day.date, day.values.unit_short_name]);
  const missingFields = reference.missing;
  const positionsFor = (sector: string) => data ? pbdPositionsInSector(data, sector).filter((position) => !isEditorKsp(position)) : [];
  const selectedId = selectedCrew?.id;
  useEffect(() => { setMissingDraft({}); setCompletionError(""); setCloseMissing(false); }, [selectedId]);
  // A report snapshot is changed only by an explicit add/assign/link/save action.
  // A passive merge here could replay an older report after the source bridge
  // publishes its update, undoing an explicit reference edit in the same batch.

  function applyCatalog(next: PbdStructured, blocks: readonly PbdStructuredBlock[]) {
    const changed = { ...next, catalogVersion: 1 as const, modes: { ...next.modes, ...Object.fromEntries(blocks.map((block) => [block, "structured" as const])) } };
    if (blocks.some((block) => legacyMode(day, value, block))) setPendingCatalog(changed);
    else onChange(changed);
  }
  function updateStrip(id: string, patch: Partial<PbdStructured["strips"][number]>) {
    onChange({ ...value, strips: value.strips.map((strip) => strip.id === id ? { ...strip, ...patch } : strip) });
  }
  function changeCrew(patch: Partial<PbdCrew>) {
    if (!selectedStrip || !selectedCrew) return;
    updateStrip(selectedStrip.id, { crews: selectedStrip.crews.map((crew) => crew.id === selectedCrew.id ? { ...crew, ...patch } : crew) });
  }
  function addCrew(stripId: string, crewId: string) {
    const strip = value.strips.find((item) => item.id === stripId);
    if (!strip || !data) return;
    const crew = pbdReferenceCrew(data, source?.flightPlanByBlock, crewId, day.date, day.values.unit_short_name ?? "");
    if (!crew) return;
    applyCatalog({ ...value, strips: value.strips.map((item) => item.id === stripId ? { ...strip, crews: [...strip.crews, crew] } : item) }, ["force_composition", "positions", "flight_operations"]);
    setEditCrew({ strip: stripId, crew: crew.id });
  }
  function saveMissing(close = false) {
    if (!selectedCrew?.sourceCrewId || !source?.completePbdReferences || !canWrite) return false;
    try {
      const supplied = Object.fromEntries(missingFields.filter((field) => missingDraft[field.key]?.trim()).map((field) => [field.key, missingDraft[field.key]!.trim()]));
      if (!Object.keys(supplied).length) { setCompletionError("Заповніть відсутні реквізити або перейдіть до Даних."); return false; }
      const result = source.completePbdReferences(completionRequest(selectedCrew.sourceCrewId, selectedCrew.sourcePositionId, supplied));
      const canonical = pbdReferenceCrew(result.data, result.flightPlanByBlock, selectedCrew.sourceCrewId, day.date, day.values.unit_short_name ?? "", selectedCrew.sourcePositionId);
      if (canonical) changeCrew(mergePbdCrewReferences(selectedCrew, canonical));
      setMissingDraft({}); setCompletionError(""); setCloseMissing(false);
      if (close) setEditCrew(null);
      return true;
    } catch (error: unknown) { setCompletionError(error instanceof Error ? error.message : String(error)); return false; }
  }
  function closeCrew() {
    if (missingFields.some((field) => missingDraft[field.key]?.trim())) setCloseMissing(true);
    else setEditCrew(null);
  }
  function assignCrewPosition(positionId: string) {
    if (!selectedCrew?.sourceCrewId || !source?.completePbdReferences || !canWrite) return;
    try {
      const result = source.completePbdReferences({ crewId: selectedCrew.sourceCrewId, positionId });
      const canonical = pbdReferenceCrew(result.data, result.flightPlanByBlock, selectedCrew.sourceCrewId, day.date, day.values.unit_short_name ?? "", positionId);
      if (canonical) changeCrew(mergePbdCrewReferences(selectedCrew, canonical));
      setCompletionError("");
    } catch (error: unknown) { setCompletionError(error instanceof Error ? error.message : String(error)); }
  }
  const changeEvent = (patch: Partial<NonNullable<typeof selectedEvent>>) => { if (selectedEvent) onChange({ ...value, events: value.events.map((event) => event.id === selectedEvent.id ? { ...event, ...patch } : event) }); };
  function selectEventPosition(positionId: string) {
    if (!data) return;
    const position = pbdReferencePosition(data, positionId, source?.flightPlanByBlock);
    if (position) changeEvent({ sourcePositionId: positionId, positionName: position.positionName, mgrs: position.mgrs, locality: position.locality, inBro: position.inBro });
  }
  function selectEventCrew(crewId: string) {
    if (!data) return;
    const crew = pbdReferenceCrew(data, source?.flightPlanByBlock, crewId, day.date, day.values.unit_short_name ?? "");
    if (crew) changeEvent({ sourceCrewId: crewId, sourcePositionId: crew.sourcePositionId, crewName: crew.crewName, positionName: crew.positionName, mgrs: crew.mgrs, locality: crew.locality, unitName: crew.unitName, task: crew.task, members: crew.members, inBro: crew.inBro });
  }
  function addDuty(kind: "command" | "guard") {
    const duty = createPbdDuty(kind, day.date, day.values);
    const position = kspPositions.find((item) => item.id === day.kspPositionId) ?? kspPositions.find((item) => item.name === day.values.ksp_name) ?? (kspPositions.length === 1 ? kspPositions[0] : undefined);
    if (position) { duty.sourcePositionId = position.id; duty.kspName = position.name; duty.mgrs = position.mgrs ?? ""; duty.locality = position.locality ?? ""; duty.inBro = position.inBro ?? true; }
    applyCatalog({ ...value, duties: [...value.duties, duty] }, [kind === "command" ? "command_duties" : "guard_duties"]);
  }
  function saveReference(result: PbdReferenceEditResult) {
    if (!referenceEdit) return;
    let refreshed = refreshPbdReferenceSelection(value, referenceEdit, result, day.date, day.values.unit_short_name ?? "");
    const position = result.data.positions.find((item) => item.id === result.positionId);
    if (position && isEditorKsp(position) && day.kspPositionId === position.id) {
      const refreshedDay = refreshPbdKspReferences({ ...day, structured: refreshed }, position);
      for (const key of PBD_KSP_KEYS) onValue(key, refreshedDay.values[key] ?? "");
      refreshed = refreshedDay.structured!;
    }
    if ((referenceEdit.kind === "strip" || referenceEdit.kind === "position") && !referenceEdit.reportPositionId) applyCatalog(refreshed, ["positions"]);
    else onChange(refreshed);
    if (referenceEdit.kind === "crew") {
      const strip = refreshed.strips.find((row) => row.crews.some((crew) => crew.id === referenceEdit.reportCrewId));
      if (strip && referenceEdit.reportCrewId) setEditCrew({ strip: strip.id, crew: referenceEdit.reportCrewId });
      setMissingDraft({}); setCompletionError("");
    }
    setReferenceEdit(null);
  }
  const legacy = (block: PbdStructuredBlock, title: string) => {
    if (day.importedWord && value.modes[block] !== "structured") {
      const label = PBD_SECTIONS.flatMap((section) => section.fields).find((field) => field.key === block)?.label ?? title;
      return <label className="pbd-field pbd-field-wide"><span>{label}</span>
        <textarea aria-label={label} rows={block === "flight_operations" ? 9 : 4} maxLength={PBD_TEXT_LIMIT}
          value={day.values[block] ?? ""} disabled={disabled} onChange={(event) => onValue(block, event.target.value)} />
      </label>;
    }
    return <LegacyBlock block={block} title={title} day={day} value={value} disabled={disabled} onReplace={() => applyCatalog(value, [block])} />;
  };
  const allCrews = data?.blocks.filter((block) => block.kind === "crew") ?? [];
  const selectedEventKsp = selectedEvent?.kind === "kspCommand" || selectedEvent?.kind === "kspGuard";
  const selectedEventCrew = selectedEvent?.kind === "arrival" || selectedEvent?.kind === "departure";
  const selectedEventPositions = selectedEventKsp ? kspPositions : data?.positions.filter((position) => !isEditorKsp(position)) ?? [];
  const eventPositionOptions = selectedEventPositions.map((position) => ({ value: position.id, label: positionLabel(position) }));
  const missingRecord = useMemo(() => Object.fromEntries(missingFields.map((field) => [field.key, field.label])), [missingFields]);

  return <>
    {!data && <div className="pbd-legacy-reference">Довідники недоступні. Збережені записи донесення залишено без змін; нові смуги, позиції й екіпажі додаються тільки з Даних.</div>}
    <details className="pbd-section"><summary>2.2. Склад та бойовий порядок</summary><div className="pbd-section-content pbd-structured-stack">{legacy("force_composition", "Склад та бойовий порядок")}<p className="pbd-snapshot-help">Кількість, типи екіпажів, БРО та смуги формуються з вибраних нижче екіпажів. Реквізити можна доповнювати й редагувати тут.</p></div></details>
    <details ref={crewsRef} className="pbd-section" open><summary>3.3. Позиції та екіпажі по смугах · {day.importedWord && value.modes.flight_operations !== "structured" ? "текст із Word" : value.strips.length}</summary><div className="pbd-section-content pbd-structured-stack">
      <small className="pbd-snapshot-help">{day.importedWord && value.modes.flight_operations !== "structured"
        ? "Текст із Word можна редагувати тут. Додавання смуги перемкне відповідні блоки на дані конструктора."
        : value.strips.length ? "Натисніть назву екіпажу або додайте його до смуги." : "Додайте смугу й оберіть екіпаж."} У картці екіпажу позначте учасників, періоди участі та наявність вильотів.</small>
      {legacy("positions", "Положення підрозділів")}{legacy("flight_operations", "Виконання завдань екіпажами")}
      {value.strips.map((strip, stripIndex) => {
        const positions = positionsFor(strip.name);
        const crewOptions = allCrews.map((crew) => {
          const assigned = data?.positions.find((position) => position.id === data.positionByBlock[crew.id]);
          const alreadyAdded = strip.crews.some((item) => item.sourceCrewId === crew.id && item.sourcePositionId === assigned?.id);
          const reason = alreadyAdded ? "уже додано" : !assigned ? (positions.length ? "" : "немає позиції в цьому секторі") : assigned.workSector !== strip.name ? "інший сектор роботи" : isEditorKsp(assigned) ? "позиція є КСП" : "";
          return { value: crew.id, label: [crew.name, assigned?.name, reason].filter(Boolean).join(" · "), disabled: Boolean(reason) };
        });
        return <details className="pbd-structured-row pbd-strip" key={strip.id} open><summary>{strip.name || "Сектор не вибрано"} · позицій {strip.positions.length} · екіпажів {strip.crews.length}</summary><div className="pbd-strip-content">
          <div className="pbd-compact-heading"><div className="pbd-inline-actions"><button type="button" className="crew-button icon" aria-label={"Смуга " + (stripIndex + 1) + " вище"} disabled={disabled || stripIndex === 0} onClick={() => onChange({ ...value, strips: move(value.strips, stripIndex, -1) })}><ArrowUp size={14} /></button><button type="button" className="crew-button icon" aria-label={"Смуга " + (stripIndex + 1) + " нижче"} disabled={disabled || stripIndex === value.strips.length - 1} onClick={() => onChange({ ...value, strips: move(value.strips, stripIndex, 1) })}><ArrowDown size={14} /></button></div><Remove confirm label={"Видалити смугу " + (stripIndex + 1)} disabled={disabled} onClick={() => onChange({ ...value, strips: value.strips.filter((row) => row.id !== strip.id) })} /></div>
          <Facts rows={[["Сектор роботи", strip.name]]} />
          {strip.positions.map((position, index) => <div className="pbd-structured-subrow" key={position.id}><div className="pbd-compact-heading"><strong>{position.positionName || "Позиція " + (index + 1)}</strong><Remove confirm label={"Видалити позицію " + (index + 1) + " · смуга " + (stripIndex + 1)} disabled={disabled} onClick={() => updateStrip(strip.id, { positions: strip.positions.filter((item) => item.id !== position.id) })} /></div><Facts rows={[["БпАК", position.uavName], ["Координати MGRS", position.mgrs], ["Район / населений пункт", position.locality]]} /><button type="button" className="crew-button" disabled={disabled || !canEdit || !data?.positions.some((item) => item.id === position.sourcePositionId)} onClick={() => setReferenceEdit({ kind: "position", stripId: strip.id, positionId: position.sourcePositionId, reportPositionId: position.id })}>Редагувати реквізити</button></div>)}
          {strip.positions.filter((position) => !data?.positions.some((item) => item.id === position.sourcePositionId)).map((position) => <label className="pbd-field" key={position.id}><span>Пов’язати знімок «{position.positionName || "Позиція"}» з позицією</span><CustomSelect portal ariaLabel={"Пов’язати позицію · " + position.positionName} value="" placeholder="Обрати актуальну позицію" disabled={disabled || !data?.positions.some((item) => !isEditorKsp(item))} options={(data?.positions.filter((item) => !isEditorKsp(item)) ?? []).map((item) => ({ value: item.id, label: [positionLabel(item), item.workSector].filter(Boolean).join(" · ") }))} onChange={(sourceId) => { setLinkError(""); setPendingLink({ kind: "position", stripId: strip.id, reportId: position.id, sourceId }); }} /></label>)}
          <CustomSelect ariaLabel={"Додати позицію · смуга " + (stripIndex + 1)} value="" disabled={disabled || !data || !positions.length && !canEdit} portal placeholder="Додати позицію" options={[...positions.map((position) => ({ value: position.id, label: positionLabel(position), disabled: strip.positions.some((item) => item.sourcePositionId === position.id) })), { value: "__new__", label: "Нова позиція", disabled: !canEdit }]} onChange={(positionId) => {
            if (positionId === "__new__") { setReferenceEdit({ kind: "position", stripId: strip.id }); return; }
            if (!data) return; const position = pbdReferencePosition(data, positionId, source?.flightPlanByBlock); if (!position) return;
            applyCatalog({ ...value, strips: value.strips.map((row) => row.id === strip.id ? { ...strip, positions: [...strip.positions, position] } : row) }, ["positions"]);
          }} />
          <div className="pbd-crew-list">{strip.crews.map((crew, crewIndex) => <div key={crew.id}><button type="button" className="pbd-crew-open" disabled={disabled} onClick={() => setEditCrew({ strip: strip.id, crew: crew.id })}><strong>{crew.crewName || "Екіпаж без назви"}</strong><small>{crew.positionName || "Позиція не вказана"} · до ПБД {crew.members.filter((member) => member.included !== false).length} із {crew.members.length} ос. · {crew.flightState === "recorded" ? crew.flights.length + " вильотів" : crew.flightState === "none" ? "Без вильотів" : "Вильоти не внесено"}</small></button><button type="button" className="crew-button icon" aria-label={"Екіпаж " + (crewIndex + 1) + " вище · смуга " + (stripIndex + 1)} disabled={disabled || crewIndex === 0} onClick={() => updateStrip(strip.id, { crews: move(strip.crews, crewIndex, -1) })}><ArrowUp size={14} /></button><Remove confirm label={"Видалити екіпаж " + (crew.crewName || crewIndex + 1)} disabled={disabled} onClick={() => updateStrip(strip.id, { crews: strip.crews.filter((item) => item.id !== crew.id) })} /></div>)}</div>
          <CustomSelect ariaLabel={"Додати екіпаж · смуга " + (stripIndex + 1)} value="" disabled={disabled || !crewOptions.some((item) => !item.disabled)} portal placeholder="Додати екіпаж" options={crewOptions} onChange={(crewId) => addCrew(strip.id, crewId)} />
        </div></details>;
      })}
      <CustomSelect ariaLabel="Додати смугу" value="" disabled={disabled || !data || !canEdit && !sectors.some((sector) => !value.strips.some((strip) => strip.name === sector))} portal placeholder="Додати смугу" options={[...sectors.map((sector) => ({ value: sector, label: sector, disabled: value.strips.some((strip) => strip.name === sector) })), { value: "__new__", label: "Нова смуга та позиція", disabled: !canEdit }]} onChange={(sector) => { if (sector === "__new__") { setReferenceEdit({ kind: "strip" }); return; } const strip = { ...createPbdStrip(), name: sector, sourceSector: sector }; applyCatalog({ ...value, strips: [...value.strips, strip] }, []); }} />
      <small className="pbd-snapshot-help">Смуга — спільний сектор роботи позиції. Додати позицію або змінити її реквізити можна безпосередньо в донесенні.</small>
      {source && !canEdit && <p className="pbd-snapshot-help" role="status">{source.blocked ? "Дані підрозділу не вдалося відкрити. Редагування недоступне, щоб не пошкодити збережені записи." : source.busy ? "Дочекайтеся завершення поточної дії для редагування реквізитів." : "Дані підрозділу ще завантажуються."}</p>}
    </div></details>
    <details className="pbd-section"><summary>КСП · управління боєм та охорона</summary><div className="pbd-section-content pbd-structured-stack">
      {legacy("command_duties", "Позмінне управління боєм")}{legacy("guard_duties", "Охорона та оборона КСП")}
      {value.duties.map((duty, index) => <details className="pbd-structured-row" key={duty.id} open><summary>{duty.kind === "command" ? "Управління боєм" : "Охорона КСП"} · {duty.person?.fullName || "Оберіть військовослужбовця"}</summary><div className="pbd-strip-content">
        <div className="pbd-compact-heading"><strong>{duty.kspName || "КСП не вибрано"}</strong><Remove confirm label={"Видалити чергування КСП " + (index + 1)} disabled={disabled} onClick={() => onChange({ ...value, duties: value.duties.filter((item) => item.id !== duty.id) })} /></div>
        <CustomSelect ariaLabel={"КСП чергування " + (index + 1)} value={duty.sourcePositionId ?? ""} disabled={disabled || !kspPositions.length} portal placeholder="Обрати КСП із Даних" options={kspPositions.map((position) => ({ value: position.id, label: positionLabel(position) }))} onChange={(positionId) => {
          const position = kspPositions.find((item) => item.id === positionId); if (!position) return;
          applyCatalog({ ...value, duties: value.duties.map((item) => item.id === duty.id ? { ...item, sourcePositionId: position.id, kspName: position.name, mgrs: position.mgrs ?? "", locality: position.locality ?? "", inBro: position.inBro ?? true } : item) }, [duty.kind === "command" ? "command_duties" : "guard_duties"]);
        }} />
        <Facts rows={[["Координати MGRS", duty.mgrs], ["Населений пункт", duty.locality], ["В БРО", duty.inBro === false ? "Ні" : "Так"]]} />
        <button type="button" className="crew-button" disabled={disabled || !canEdit || !duty.sourcePositionId} onClick={() => setReferenceEdit({ kind: "duty", dutyId: duty.id, positionId: duty.sourcePositionId })}>Редагувати реквізити</button>
        <PeoplePicker participants={participants} label={"Військовослужбовець КСП " + (index + 1)} disabled={disabled} onChoose={(person) => onChange({ ...value, duties: value.duties.map((item) => item.id === duty.id ? { ...item, person } : item) })} />
        <PbdPeriodsEditor periods={duty.periods} date={day.date} disabled={disabled} label={"КСП " + (index + 1)} onChange={(periods) => onChange({ ...value, duties: value.duties.map((item) => item.id === duty.id ? { ...item, periods } : item) })} />
        <button type="button" className="crew-button" disabled={disabled || !duty.person || !duty.periods.length || !duty.sourcePositionId} onClick={() => {
          if (!duty.person || !duty.periods[0]) return; const event = createPbdTypedEvent(duty.kind === "command" ? "kspCommand" : "kspGuard", day.date, day.values);
          Object.assign(event, { sourcePositionId: duty.sourcePositionId, positionName: duty.kspName, mgrs: duty.mgrs, locality: duty.locality, unitName: duty.unitName, date: duty.periods[0].startDate, time: duty.periods[0].startTime, inBro: duty.inBro });
          event.members = [{ ...createPbdMember(duty.person, day.date), periods: duty.periods.map((period) => ({ ...period, id: crypto.randomUUID() })) }];
          onChange({ ...value, events: [...value.events, event] }); setEditEventId(event.id);
        }}>Додати заступання як подію</button>
      </div></details>)}
      <div className="pbd-inline-actions"><Add disabled={disabled || !kspPositions.length} onClick={() => addDuty("command")}>Управління боєм</Add><Add disabled={disabled || !kspPositions.length} onClick={() => addDuty("guard")}>Охорона КСП</Add></div>
      {!kspPositions.length && <small className="pbd-snapshot-help">Додайте КСП у блоці «КСП» вище. За замовчуванням КСП входить у БРО.</small>}
    </div></details>
    <details className="pbd-section"><summary>Події за видами · {value.events.length}</summary><div className="pbd-section-content pbd-structured-stack">
      <div className="pbd-inline-actions"><CustomSelect ariaLabel="Вид події ПБД" value={eventKind} options={PBD_EVENT_TYPES} disabled={disabled} portal onChange={setEventKind} /><Add disabled={disabled || !data} onClick={() => { const event = createPbdTypedEvent(eventKind, day.date, day.values); applyCatalog({ ...value, events: [...value.events, event] }, []); setEditEventId(event.id); }}>Додати подію за видом</Add></div>
      {value.events.map((event, index) => <div className="pbd-typed-event-row" key={event.id}><label className="pbd-check"><input type="checkbox" aria-label={"Включити подію за видом " + (index + 1)} checked={event.included} disabled={disabled} onChange={(input) => onChange({ ...value, events: value.events.map((item) => item.id === event.id ? { ...item, included: input.target.checked } : item) })} /></label><button type="button" className="pbd-crew-open" disabled={disabled} onClick={() => setEditEventId(event.id)}><strong>{PBD_EVENT_TYPES.find((type) => type.value === event.kind)?.label}</strong><small>{event.date} {event.time || "Час не вказано"} · {event.positionName || event.workStrip || "Місце не вибрано"} · {event.members.filter((member) => member.included !== false).length} ос.</small></button><Remove confirm label={"Видалити подію за видом " + (index + 1)} disabled={disabled} onClick={() => onChange({ ...value, events: value.events.filter((item) => item.id !== event.id) })} /></div>)}
      <small className="pbd-snapshot-help">Ротація оформлюється окремими вибуттям і прибуттям. Рекогностування та облаштування — окремі види робіт.</small>
    </div></details>
    {selectedCrew && <EditorDialog title={"Екіпаж ПБД · " + (selectedCrew.crewName || "без назви")} className="pbd-structured-modal" showCancel={false} submitLabel="Готово" onClose={closeCrew} onSubmit={(event) => { event.preventDefault(); closeCrew(); }}>
      <p className="pbd-dialog-help"><strong>{selectedCrew.positionName || "Позиція не вказана"}</strong>{selectedCrew.locality && " · " + selectedCrew.locality}</p>
      <PbdMembersEditor members={selectedCrew.members} participants={participants} date={day.date} disabled={disabled} reportOnly onChange={(members) => changeCrew({ members })} />
      <section className="pbd-modal-section"><h4>Вильоти за звітний період{selectedCrew.dutyTask === "propertyGuard" ? " (за наявності)" : ""}</h4><CustomSelect ariaLabel="Відомості про вильоти" value={selectedCrew.flightState} disabled={disabled} portal options={[{ value: "unconfirmed", label: selectedCrew.dutyTask === "propertyGuard" ? "Відомості не додаються" : "Ще не внесено" }, { value: "none", label: "Вильоти не здійснювалися" }, { value: "recorded", label: "Вильоти здійснювалися — вказати час" }]} onChange={(flightState) => changeCrew({ flightState })} />
        {selectedCrew.flightState === "recorded" && <>{selectedCrew.flights.map((flight, index) => <div className="pbd-uav-row" key={flight.id}><Field label={"Дата вильоту " + (index + 1)} type="date" value={flight.date} disabled={disabled} onChange={(date) => changeCrew({ flights: selectedCrew.flights.map((item) => item.id === flight.id ? { ...item, date } : item) })} /><Field label={"Час вильоту " + (index + 1)} type="time" value={flight.time} disabled={disabled} onChange={(time) => changeCrew({ flights: selectedCrew.flights.map((item) => item.id === flight.id ? { ...item, time } : item) })} /><Remove label={"Прибрати виліт " + (index + 1)} disabled={disabled} onClick={() => changeCrew({ flights: selectedCrew.flights.filter((item) => item.id !== flight.id) })} /></div>)}<Add disabled={disabled} onClick={() => changeCrew({ flights: [...selectedCrew.flights, { id: crypto.randomUUID(), date: day.date, time: "" }] })}>Виліт</Add></>}
      </section>
      <Facts rows={[["Екіпаж", selectedCrew.crewName], ["Підрозділ", selectedCrew.unitName], ["Стартова позиція", selectedCrew.positionName], ["Координати MGRS", selectedCrew.mgrs], ["Район позиції", selectedCrew.locality], ...(selectedCrew.dutyTask === "propertyGuard" ? [] : [["Район виконання завдання", selectedCrew.taskArea], ["Завдання з Даних", selectedCrew.task]] as [string, string][]), ...(selectedCrew.inBro ? [["Підрозділ БРО", selectedCrew.broUnit ?? ""], ["Смуга відповідальності", selectedCrew.responsibilityUnit ?? ""], ["Оперативна взаємодія", selectedCrew.interactionUnit ?? ""]] as [string, string][] : [])]} />
      <button type="button" className="crew-button" disabled={disabled || !canEdit || !allCrews.some((crew) => crew.id === selectedCrew.sourceCrewId)} onClick={() => setReferenceEdit({ kind: "crew", stripId: selectedStrip?.id, reportCrewId: selectedCrew.id, crewId: selectedCrew.sourceCrewId, positionId: selectedCrew.sourcePositionId })}>Редагувати реквізити</button>
      <label className="pbd-field"><span>Характер чергування в пункті 3.3</span><CustomSelect portal ariaLabel="Завдання екіпажу в ПБД" value={selectedCrew.dutyTask ?? "legacy"} options={[{ value: "legacy", label: selectedCrew.task.trim() ? `Інше з Даних: ${selectedCrew.task}` : "Оберіть характер чергування" }, ...PBD_CREW_DUTY_TASKS]} disabled={disabled} onChange={(task) => changeCrew({ dutyTask: task === "recon" || task === "propertyGuard" ? task : undefined })} /></label>
      {selectedCrew.dutyTask === "propertyGuard" && <p className="pbd-snapshot-help">До донесення подається бойове чергування та охорона майна. Позначка БРО береться зі знімка позиції; це завдання не змінює завдання плану польотів.</p>}
      {reference.error && <p className="pbd-reference-error" role="alert">{reference.error} Збережений знімок донесення не змінено.</p>}
      {selectedCrew.sourceCrewId && !selectedCrew.sourcePositionId && selectedStrip && <label className="pbd-field"><span>Закріпити позицію з Даних</span><CustomSelect ariaLabel="Закріпити позицію екіпажу з Даних" value="" disabled={disabled || !canWrite} portal placeholder="Обрати наявну позицію" options={positionsFor(selectedStrip.name).map((position) => ({ value: position.id, label: positionLabel(position) }))} onChange={assignCrewPosition} /></label>}
      {completionError && !missingFields.length && <p className="pbd-reference-error" role="alert">{completionError}</p>}
      <section className="pbd-modal-section"><h4>БпЛА та серійні номери</h4>{selectedCrew.uavs.map((uav) => <div className="pbd-uav-reference" key={uav.id}><strong>{uav.name || "Назву не заповнено"}</strong><span>{uav.serialNumber || "Серійний номер не вказано"}</span></div>)}</section>
      {missingFields.length > 0 && <section className="pbd-missing-reference"><h4>Доповнити відсутні реквізити</h4><p>Введені тут значення буде збережено також у Даних. Уже заповнені реквізити не перезаписуються.</p><div className="pbd-field-grid">{missingFields.map((field) => <Field key={field.key} label={field.label + " · доповнення Даних"} value={missingDraft[field.key] ?? ""} disabled={disabled || !canWrite} onChange={(text) => setMissingDraft((current) => ({ ...current, [field.key]: text }))} />)}</div>{completionError && <p className="pbd-reference-error" role="alert">{completionError}</p>}<button type="button" className="crew-button" disabled={disabled || !canWrite || !Object.keys(missingDraft).some((key) => missingRecord[key] && missingDraft[key as MissingKey]?.trim())} onClick={() => saveMissing()}><Check size={15} />Зберегти реквізити в Дані</button></section>}
      {!allCrews.some((crew) => crew.id === selectedCrew.sourceCrewId) && selectedStrip && <div className="pbd-legacy-reference"><p>Попередній знімок не має актуального зв’язку з екіпажем. Оберіть екіпаж і підтвердьте зв’язок, щоб редагувати спільні реквізити. Склад людей, періоди та вильоти залишаться з цього донесення.</p><CustomSelect portal ariaLabel="Пов’язати знімок з екіпажем" value="" placeholder="Обрати актуальний екіпаж" options={allCrews.map((crew) => ({ value: crew.id, label: crew.name }))} disabled={disabled || !allCrews.length} onChange={(sourceId) => { setLinkError(""); setPendingLink({ kind: "crew", stripId: selectedStrip.id, reportId: selectedCrew.id, sourceId }); }} />{!allCrews.length && <small>У спільному обліку ще немає екіпажів для пов’язування. Збережений знімок залишено без змін.</small>}</div>}
    </EditorDialog>}
    {selectedEvent && <EditorDialog title={PBD_EVENT_TYPES.find((type) => type.value === selectedEvent.kind)?.label ?? "Подія ПБД"} className="pbd-structured-modal" showCancel={false} submitLabel="Готово" onClose={() => setEditEventId(null)} onSubmit={(event) => { event.preventDefault(); setEditEventId(null); }}>
      <div className="pbd-field-grid"><Field label="Дата події за видом" type="date" value={selectedEvent.date} disabled={disabled} onChange={(date) => changeEvent({ date })} /><Field label="Час події за видом" type="time" value={selectedEvent.time} disabled={disabled} onChange={(time) => changeEvent({ time })} /></div>
      {selectedEvent.overrideText !== null ? <div className="pbd-legacy-reference"><p>Попередній текст події збережено. Для подальшого заповнення використовується лише конструктор.</p><pre>{selectedEvent.overrideText}</pre><button type="button" className="crew-button" disabled={disabled} onClick={() => changeEvent({ overrideText: null })}>Замінити попередній текст конструктором</button></div> : <>
        <div className="pbd-field-grid">
          {(selectedEvent.kind === "recon" || selectedEvent.kind === "arrangement") && <label className="pbd-field"><span>Етап роботи</span><CustomSelect ariaLabel="Етап роботи" value={selectedEvent.phase} disabled={disabled} portal options={[{ value: "start", label: "Приступили" }, { value: "continue", label: "Продовжують" }, { value: "finish", label: "Завершили" }]} onChange={(phase) => changeEvent({ phase })} /></label>}
          {selectedEvent.kind === "recon" && <label className="pbd-field"><span>Об’єкт рекогностування</span><CustomSelect ariaLabel="Об’єкт рекогностування" value={selectedEvent.locationKind} disabled={disabled} portal options={[{ value: "position", label: "Позиція" }, { value: "area", label: "Визначений район / смуга" }]} onChange={(locationKind) => changeEvent({ locationKind, sourcePositionId: undefined, inBro: undefined, positionName: "", mgrs: "", locality: "", workStrip: "" })} /></label>}
          {selectedEventCrew ? <label className="pbd-field"><span>Екіпаж події</span><CustomSelect ariaLabel="Екіпаж події з Даних" value={selectedEvent.sourceCrewId ?? ""} disabled={disabled || !allCrews.length} portal options={allCrews.map((crew) => ({ value: crew.id, label: crew.name, disabled: !data?.positionByBlock[crew.id] }))} placeholder="Обрати екіпаж" onChange={selectEventCrew} /></label> : selectedEvent.kind === "recon" && selectedEvent.locationKind === "area" ? <label className="pbd-field"><span>Сектор рекогностування</span><CustomSelect ariaLabel="Сектор рекогностування з Даних" value={selectedEvent.workStrip} disabled={disabled || !sectors.length} portal options={sectors.map((sector) => ({ value: sector, label: sector }))} onChange={(workStrip) => {
            const locality = data?.positions.filter((position) => position.workSector === workStrip).map((position) => position.locality?.trim()).filter(Boolean).filter((locality, index, rows) => rows.indexOf(locality) === index).join(", ") ?? "";
            changeEvent({ workStrip, locality, sourcePositionId: undefined, inBro: undefined, positionName: "", mgrs: "" });
          }} /></label> : <label className="pbd-field"><span>{selectedEventKsp ? "КСП події" : "Позиція події"}</span><CustomSelect ariaLabel={selectedEventKsp ? "КСП події з Даних" : "Позиція події з Даних"} value={selectedEvent.sourcePositionId ?? ""} disabled={disabled || !eventPositionOptions.length} portal options={eventPositionOptions} placeholder="Обрати з Даних" onChange={selectEventPosition} /></label>}
          {(selectedEvent.kind === "recon" || selectedEvent.kind === "arrangement") && <Field label="Бойове розпорядження / дата і номер" value={selectedEvent.battleOrder} disabled={disabled} onChange={(battleOrder) => changeEvent({ battleOrder })} />}
        </div>
        <Facts rows={selectedEventCrew ? [["Екіпаж", selectedEvent.crewName], ["Позиція", selectedEvent.positionName], ["Координати MGRS", selectedEvent.mgrs], ["Район", selectedEvent.locality], ["Завдання", selectedEvent.task]] : [["Місце", selectedEvent.positionName || selectedEvent.workStrip], ["Координати MGRS", selectedEvent.mgrs], ["Район / населений пункт", selectedEvent.locality]]} />
        <button type="button" className="crew-button" disabled={disabled || !canEdit || !selectedEvent.sourcePositionId} onClick={() => setReferenceEdit({ kind: "event", eventId: selectedEvent.id, positionId: selectedEvent.sourcePositionId, ...(selectedEventCrew ? { crewId: selectedEvent.sourceCrewId } : {}) })}>Редагувати реквізити</button>
        <PbdMembersEditor members={selectedEvent.members} participants={participants} date={day.date} disabled={disabled} reportOnly={selectedEventCrew} periods={selectedEvent.kind === "recon" || selectedEvent.kind === "arrangement"} roles={selectedEvent.kind === "recon" || selectedEvent.kind === "arrangement"} onChange={(members) => changeEvent({ members })} />
        <details className="pbd-event-generated"><summary>Текст події в донесенні</summary><p>{pbdTypedEventText(selectedEvent, day.values)}</p></details>
      </>}
    </EditorDialog>}
    {pendingCatalog && <EditorDialog title="Замінити попередній текст конструктором?" onClose={() => setPendingCatalog(null)} submitLabel="Використати конструктор" showCancel onSubmit={(event) => { event.preventDefault(); onChange(pendingCatalog); setPendingCatalog(null); }}><p>Донесення містить попередній текст цього блоку. У документі його замінить виклад із вибраних довідникових даних. Попередній текст залишається у збережених даних донесення й не видаляється.</p></EditorDialog>}
    {closeMissing && <EditorDialog title="Реквізити ще не збережено" onClose={() => setCloseMissing(false)} submitLabel="Зберегти та закрити" showCancel={false} onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); saveMissing(true); }}><p>Ви ввели доповнення до довідника. Збережіть їх перед закриттям або відкиньте лише ці незбережені доповнення.</p>{completionError && <p role="alert">{completionError}</p>}<button type="button" className="crew-button" onClick={() => { setCloseMissing(false); setMissingDraft({}); setEditCrew(null); setEditEventId(null); }}>Відкинути доповнення та закрити</button></EditorDialog>}
    {pendingLink && <EditorDialog title="Пов’язати з актуальним записом?" submitLabel="Пов’язати" onClose={() => setPendingLink(null)} onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); if (!data) { setLinkError("Спільні дані недоступні."); return; } try { onChange(linkPbdReferenceSelection(value, pendingLink, data)); setPendingLink(null); } catch (failure: unknown) { setLinkError(failure instanceof Error ? failure.message : String(failure)); } }}><p>Зв’язок обираєте ви. Уже збережені реквізити, люди, періоди та вильоти не перезаписуються; відсутні реквізити можна буде доповнити, а наявні — змінити через «Редагувати реквізити».</p>{linkError && <p role="alert">{linkError}</p>}</EditorDialog>}
    {referenceEdit && source && <PbdReferenceDialog source={source} position={data?.positions.find((position) => position.id === referenceEdit.positionId)} crewId={referenceEdit.crewId} sector={value.strips.find((strip) => strip.id === referenceEdit.stripId)?.name} ksp={referenceEdit.kind === "duty" || referenceEdit.kind === "event" && value.events.some((event) => event.id === referenceEdit.eventId && (event.kind === "kspCommand" || event.kind === "kspGuard"))} title={referenceEdit.kind === "strip" ? "Додати смугу" : undefined} onClose={() => setReferenceEdit(null)} onSaved={saveReference} />}
  </>;
}
