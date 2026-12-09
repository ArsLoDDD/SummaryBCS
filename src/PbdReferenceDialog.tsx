import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { BcsPositionFields } from "./BcsDataPanel";
import { createEditorPosition, isEditorKsp, type BcsPosition } from "./bcsEditorData";
import CustomSelect from "./CustomSelect";
import { EditorDialog } from "./EditorDialog";
import { FlightPointList } from "./FlightPointList";
import { createFlightAircraft, crewFlightData, FLIGHT_TASKS, flightAreaText, type CrewFlightData } from "./flightPlan";
import type { SharedEditorBridge } from "./editorShared";
import { pbdReferenceRevision, type PbdReferenceEdit, type PbdReferenceEditResult } from "./pbdReferences";
import { UAV_TYPES } from "./structure";

export interface PbdReferenceDraft {
  position: BcsPosition; crew: { name: string; uavName: string; uavType: string }; flight: CrewFlightData;
}
interface Props {
  source: SharedEditorBridge; position?: BcsPosition; crewId?: string; sector?: string; ksp?: boolean; title?: string;
  onClose: () => void; onSaved: (result: PbdReferenceEditResult) => void;
}
export function createPbdReferenceDraft(source: SharedEditorBridge, options: Pick<Props, "position" | "crewId" | "sector" | "ksp">): PbdReferenceDraft {
  const block = source.data.blocks.find((item) => item.id === options.crewId && item.kind === "crew");
  const position = options.position ?? source.data.positions.find((item) => item.id === source.data.positionByBlock[options.crewId ?? ""]);
  const created = position ?? { ...createEditorPosition(), workSector: options.sector ?? "", ...(options.ksp ? { isKsp: true } : {}) };
  return { position: { ...created }, crew: { name: block?.name ?? "", uavName: block?.uavName ?? "", uavType: block?.uavType ?? UAV_TYPES[0] }, flight: crewFlightData(source.flightPlanByBlock?.[options.crewId ?? ""]) };
}
export function pbdReferenceEditRequest(sourceAtOpen: SharedEditorBridge, draft: PbdReferenceDraft, crewId?: string): PbdReferenceEdit {
  return {
    expected: pbdReferenceRevision(sourceAtOpen.data, sourceAtOpen.flightPlanByBlock, crewId, draft.position.id),
    position: { ...draft.position }, createPosition: !sourceAtOpen.data.positions.some((item) => item.id === draft.position.id),
    ...(crewId ? { crewId, crew: { ...draft.crew }, flight: { boardNumber: draft.flight.boardNumber, area: flightAreaText(draft.flight), task: draft.flight.task, ...(draft.flight.aircraft === undefined ? {} : { aircraft: draft.flight.aircraft.map((aircraft) => ({ ...aircraft, serialNumbers: [...aircraft.serialNumbers] })) }) } } : {}),
  };
}

/** Reuses the canonical position card and the shared list/dropdown components. */
export function PbdReferenceFields({ value, onChange, crew = false }: { value: PbdReferenceDraft; onChange: (draft: PbdReferenceDraft) => void; crew?: boolean }) {
  const patchFlight = (patch: Partial<CrewFlightData>) => onChange({ ...value, flight: { ...value.flight, ...patch } });
  const flight = value.flight;
  const addAircraft = () => {
    const legacy = value.crew.uavName.trim() || flight.boardNumber.trim() ? [createFlightAircraft(value.crew.uavName, flight.boardNumber.trim() ? [flight.boardNumber] : [])] : [];
    patchFlight({ aircraft: [...(flight.aircraft ?? legacy), createFlightAircraft()] });
  };
  return <>
    {crew && <section className="pbd-modal-section"><h4>Екіпаж та завдання</h4><div className="pbd-field-grid">
      <label className="pbd-field"><span>Назва екіпажу</span><input aria-label="Назва екіпажу в реквізитах ПБД" value={value.crew.name} onChange={(event) => onChange({ ...value, crew: { ...value.crew, name: event.target.value } })} /></label>
      <label className="pbd-field"><span>Функціональний тип БпЛА</span><CustomSelect portal ariaLabel="Функціональний тип БпЛА в реквізитах ПБД" value={value.crew.uavType} options={UAV_TYPES.map((type) => ({ value: type, label: type }))} onChange={(uavType) => onChange({ ...value, crew: { ...value.crew, uavType } })} /></label>
      <label className="pbd-field"><span>Основний БпАК</span><input aria-label="Основний БпАК в реквізитах ПБД" value={value.crew.uavName} onChange={(event) => onChange({ ...value, crew: { ...value.crew, uavName: event.target.value } })} /></label>
      <label className="pbd-field"><span>Завдання</span><CustomSelect portal ariaLabel="Завдання в реквізитах ПБД" value={flight.task} options={[{ value: "", label: "Не обрано" }, ...[...new Set([...FLIGHT_TASKS, ...(flight.task ? [flight.task] : [])])].map((task) => ({ value: task, label: task }))]} onChange={(task) => patchFlight({ task })} /></label>
    </div><FlightPointList label="Район виконання завдання" value={flight.areaPoints} onChange={(areaPoints) => patchFlight({ areaPoints, area: areaPoints.map((point) => point.trim()).filter(Boolean).join(", ") })} /></section>}
    <section className="pbd-modal-section"><h4>Реквізити позиції</h4><BcsPositionFields value={value.position} onChange={(position) => onChange({ ...value, position })} /></section>
    {crew && <section className="pbd-modal-section"><h4>БпАК та серійні номери</h4>
      {flight.aircraft === undefined ? <label className="pbd-field"><span>Серійний номер основного БпАК</span><input aria-label="Серійний номер основного БпАК" value={flight.boardNumber} onChange={(event) => patchFlight({ boardNumber: event.target.value })} /></label> : flight.aircraft.map((aircraft, index) => <div className="pbd-structured-row" key={aircraft.id}>
        <div className="pbd-compact-heading"><strong>БпАК {index + 1}</strong><button type="button" className="crew-button icon" aria-label={`Прибрати БпАК ${index + 1} з реквізитів`} onClick={() => patchFlight({ aircraft: flight.aircraft!.filter((item) => item.id !== aircraft.id) })}><Trash2 size={15} /></button></div>
        <label className="pbd-field"><span>Назва БпАК</span><input aria-label={`Назва БпАК ${index + 1} в реквізитах`} value={aircraft.name} onChange={(event) => patchFlight({ aircraft: flight.aircraft!.map((item) => item.id === aircraft.id ? { ...item, name: event.target.value } : item) })} /></label>
        <FlightPointList label={`Серійні номери БпАК ${index + 1}`} inputPlaceholder="Серійний номер" itemLabel="номер" value={aircraft.serialNumbers} onChange={(serialNumbers) => patchFlight({ aircraft: flight.aircraft!.map((item) => item.id === aircraft.id ? { ...item, serialNumbers } : item) })} />
      </div>)}
      <button type="button" className="crew-button" onClick={addAircraft}><Plus size={15} />Додати БпАК</button>
    </section>}
  </>;
}

export default function PbdReferenceDialog(props: Props) {
  // Freeze the source baseline so an unrelated rerender cannot bypass the stale-edit guard.
  const [sourceAtOpen] = useState(() => props.source);
  const [initial] = useState(() => createPbdReferenceDraft(sourceAtOpen, props));
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState("");
  const [discard, setDiscard] = useState(false);
  const [newPosition, setNewPosition] = useState(() => !sourceAtOpen.data.positions.some((position) => position.id === initial.position.id));
  const available = props.source.ready && !props.source.blocked && !props.source.busy && Boolean(props.source.editPbdReferences);
  const close = () => JSON.stringify(draft) !== JSON.stringify(initial) ? setDiscard(true) : props.onClose();
  const positions = sourceAtOpen.data.positions.filter((position) => !isEditorKsp(position));
  return <>
    <EditorDialog title={props.title ?? (props.crewId ? "Редагувати реквізити екіпажу" : newPosition ? props.ksp ? "Додати КСП" : "Додати позицію" : "Редагувати реквізити позиції")} className="pbd-structured-modal" onClose={close} onSubmit={(event) => {
      event.preventDefault(); event.stopPropagation();
      if (!available || !props.source.editPbdReferences) { setError("Дані підрозділу ще недоступні для редагування. Дочекайтеся завантаження або завершіть поточну дію."); return; }
      try {
        if (props.ksp && !isEditorKsp(draft.position)) throw new Error("Для КСП оберіть тип позиції «КСП».");
        const result = props.source.editPbdReferences(pbdReferenceEditRequest(sourceAtOpen, draft, props.crewId));
        props.onSaved(result);
      } catch (failure: unknown) { setError(failure instanceof Error ? failure.message : String(failure)); }
    }}>
      <p className="pbd-dialog-help">Збереження оновить спільні реквізити та цей запис донесення. Інші збережені донесення, склад людей, періоди участі й фактичні вильоти не змінюються.</p>
      {!available && <p role="alert">Дані ще завантажуються або тимчасово недоступні для змін.</p>}
      <fieldset disabled={!available} className="pbd-reference-edit-fields">
        {props.crewId && <label className="pbd-field"><span>Позиція екіпажу</span><CustomSelect portal ariaLabel="Позиція екіпажу для редагування ПБД" value={newPosition ? "__new__" : draft.position.id} options={[...positions.map((position) => ({ value: position.id, label: position.name || "Без назви" })), { value: "__new__", label: "Нова позиція" }]} onChange={(id) => {
          const position = positions.find((item) => item.id === id);
          setNewPosition(!position); setDraft({ ...draft, position: position ? { ...position } : { ...createEditorPosition(), workSector: props.sector ?? draft.position.workSector } });
        }} /></label>}
        <PbdReferenceFields value={draft} onChange={setDraft} crew={Boolean(props.crewId)} />
      </fieldset>
      {error && <p role="alert" className="pbd-reference-error">{error}</p>}
    </EditorDialog>
    {discard && <EditorDialog title="Відкинути незбережені зміни?" submitLabel="Відкинути" destructive onClose={() => setDiscard(false)} onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); props.onClose(); }}><p>Змінені реквізити ще не збережено. Поверніться до редагування або відкиньте ці зміни.</p></EditorDialog>}
  </>;
}
