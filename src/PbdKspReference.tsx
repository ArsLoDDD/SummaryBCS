import { useState } from "react";
import CustomSelect from "./CustomSelect";
import { editorPositionInBro, isEditorKsp, type BcsPosition } from "./bcsEditorData";
import type { SharedEditorBridge } from "./editorShared";
import type { PbdDay } from "./pbdModel";
import PbdReferenceDialog from "./PbdReferenceDialog";

const FIELDS = [["name", "Назва КСП", "ksp_name"], ["locality", "Населений пункт КСП", "ksp_locality"], ["mgrs", "Координати КСП (MGRS)", "ksp_mgrs"], ["outskirts", "Розташування КСП / околиці", "ksp_outskirts"]] as const;
export const PBD_KSP_KEYS: readonly string[] = FIELDS.map(([, , key]) => key);
export function snapshotPbdKsp(day: PbdDay, position: BcsPosition): PbdDay {
  if (!isEditorKsp(position)) throw new Error("Оберіть позицію типу КСП.");
  return { ...day, kspPositionId: position.id, values: { ...day.values, ...Object.fromEntries(FIELDS.map(([field, , key]) => [key, position[field] ?? ""])) } };
}
/** Explicit editing refreshes this day's matching KSP context, never another day. */
export function refreshPbdKspReferences(day: PbdDay, position: BcsPosition): PbdDay {
  const next = snapshotPbdKsp(day, position);
  if (!day.structured) return next;
  const context = { mgrs: position.mgrs ?? "", locality: position.locality ?? "", inBro: editorPositionInBro(position) };
  return { ...next, structured: { ...day.structured,
    duties: day.structured.duties.map((duty) => duty.sourcePositionId === position.id ? { ...duty, ...context, kspName: position.name } : duty),
    events: day.structured.events.map((event) => (event.kind === "kspCommand" || event.kind === "kspGuard") && event.sourcePositionId === position.id ? { ...event, ...context, positionName: position.name } : event),
  } };
}
export default function PbdKspReference({ day, source, disabled, onChange }: {
  day: PbdDay; source: SharedEditorBridge | null; disabled: boolean; onChange: (day: PbdDay) => void; onOpenData?: () => void;
}) {
  const [editing, setEditing] = useState<BcsPosition | "new" | null>(null);
  const available = Boolean(source?.ready && !source.blocked);
  const canWrite = available && !source?.busy && Boolean(source?.editPbdReferences) && !disabled;
  const positions = available ? source!.data.positions.filter(isEditorKsp) : [];
  const selected = positions.find((position) => position.id === day.kspPositionId);
  const options = [{ value: "", label: "Оберіть КСП" }, ...positions.map((position) => ({ value: position.id, label: position.name || "КСП без назви" })), ...(day.kspPositionId && !selected ? [{ value: day.kspPositionId, label: "Збережений КСП: " + (day.values.ksp_name || "запис недоступний"), disabled: true }] : [])];
  return <section className="pbd-ksp-reference pbd-fact-group" aria-label="КСП із довідника позицій">
    <h4>КСП</h4><label className="pbd-field"><span>КСП підрозділу</span><CustomSelect portal ariaLabel="КСП підрозділу з Даних" value={day.kspPositionId ?? ""} options={options} disabled={disabled || !available} onChange={(id) => {
      const position = positions.find((item) => item.id === id); if (position) onChange(snapshotPbdKsp(day, position));
    }} /></label>
    {!day.importedWord && !positions.length && available && <p className="pbd-snapshot-help">КСП ще немає. Додайте його тут і заповніть реквізити позиції.</p>}
    {(selected || day.values.ksp_name) && (!day.importedWord || day.kspPositionId) && <dl className="pbd-reference-summary">{FIELDS.map(([, label, key]) => <div key={key}><dt>{label}</dt><dd>{day.values[key] || "Не заповнено"}</dd></div>)}{selected && <div><dt>В БРО</dt><dd>{editorPositionInBro(selected) ? "Так" : "Ні"}</dd></div>}</dl>}
    <div className="pbd-inline-actions">
      <button type="button" className="crew-button" disabled={!canWrite} onClick={() => setEditing("new")}>Додати КСП</button>
      {selected && <button type="button" className="crew-button" disabled={!canWrite} onClick={() => setEditing(selected)}>Редагувати реквізити</button>}
      {selected && <button type="button" className="crew-button" disabled={disabled || !available || source?.busy} onClick={() => onChange(refreshPbdKspReferences(day, selected))}>Оновити реквізити</button>}
    </div>
    {!available && <p role="status" className="pbd-snapshot-help">Дані підрозділу ще недоступні. Збережені реквізити залишено без змін.</p>}
    {available && !canWrite && !disabled && <p role="status" className="pbd-snapshot-help">Редагування тимчасово недоступне. Дочекайтеся завершення поточної дії.</p>}
    {editing && source && <PbdReferenceDialog source={source} position={editing === "new" ? undefined : editing} ksp onClose={() => setEditing(null)} onSaved={(result) => {
      const position = result.data.positions.find((item) => item.id === result.positionId);
      if (!position) return;
      onChange(refreshPbdKspReferences(day, position)); setEditing(null);
    }} />}
  </section>;
}
