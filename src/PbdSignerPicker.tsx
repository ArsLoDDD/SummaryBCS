import { useState, type ReactNode } from "react";
import { ArrowLeftRight } from "lucide-react";
import CustomSelect from "./CustomSelect";
import type { DocumentRequisites } from "./documentRequisites";
import SignerSummary from "./SignerSummary";
import { pbdSignerProfiles, previewPbdSigner, primarySigner, type SignerFields } from "./documentSigner";
import "./PbdSignerPicker.css";
export { pbdSignerProfiles, previewPbdSigner } from "./documentSigner";

export function PbdSignerPreview({ value, date, disabled, onEdit, onCancel, onApply }: {
  value: SignerFields; date: string; disabled: boolean;
  onEdit: (fields: SignerFields) => void; onCancel: () => void; onApply: (fields: SignerFields) => void;
}) {
  const complete = Object.values(value).every((field) => field.trim());
  function edit(patch: Partial<SignerFields>) { if (!disabled) onEdit({ ...value, ...patch }); }
  return <div className="pbd-signer-preview" onKeyDown={(event) => {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
  }}>
    <p>Перевірте реквізити. Вони замінять підписанта лише в ПБД за {date} після натискання «Застосувати».</p>
    <div className="pbd-field-grid">
      <label className="pbd-field pbd-field-wide"><span>Посада</span>
        <textarea rows={2} disabled={disabled} value={value.signer_position} maxLength={1000} onChange={(event) => edit({ signer_position: event.target.value })} /></label>
      <label className="pbd-field"><span>Звання</span>
        <input disabled={disabled} value={value.signer_rank} maxLength={100} onChange={(event) => edit({ signer_rank: event.target.value })} /></label>
      <div className="pbd-signer-swap"><button type="button" className="crew-button" disabled={disabled}
        onClick={() => edit({ signer_surname: value.signer_given_name, signer_given_name: value.signer_surname })}>
        <ArrowLeftRight size={14} aria-hidden="true" />Поміняти ім’я та прізвище</button></div>
      <label className="pbd-field"><span>Ім’я</span>
        <input disabled={disabled} value={value.signer_given_name} maxLength={500} onChange={(event) => edit({ signer_given_name: event.target.value })} /></label>
      <label className="pbd-field"><span>Прізвище</span>
        <input disabled={disabled} value={value.signer_surname} maxLength={500} onChange={(event) => edit({ signer_surname: event.target.value })} /></label>
    </div>
    <div className="pbd-signer-actions">
      {!complete && <span role="status">Заповніть усі чотири поля.</span>}
      <button type="button" className="crew-button" disabled={disabled} onClick={() => { if (!disabled) onCancel(); }}>Скасувати</button>
      <button type="button" className="crew-button primary" disabled={disabled || !complete}
        onClick={() => { if (!disabled && complete) onApply({ signer_position: value.signer_position.trim(), signer_rank: value.signer_rank.trim(),
          signer_given_name: value.signer_given_name.trim(), signer_surname: value.signer_surname.trim() }); }}>Застосувати</button>
    </div>
  </div>;
}

export default function PbdSignerPicker({ settings, date, disabled, children, onApply, values = {}, onOpenSignerSettings, onPendingChange }: {
  settings?: DocumentRequisites; date: string; disabled: boolean; children: ReactNode; onApply: (fields: SignerFields) => void;
  values?: Record<string, string>; onOpenSignerSettings?: () => void; onPendingChange?: (pending: boolean) => void;
}) {
  const profiles = pbdSignerProfiles(settings);
  const [draft, setDraft] = useState<{ id: string; fields: SignerFields } | null>(null);
  const primary = previewPbdSigner(primarySigner(settings));
  const complete = Object.values(primary).every(Boolean);
  const matches = Object.entries(primary).every(([key, value]) => value === (values[key] ?? "").trim());
  function closePreview() {
    setDraft(null);
    onPendingChange?.(false);
  }
  return <section className="pbd-signer-picker" aria-label="Підписант ПБД">
    <div className="pbd-signer-heading"><strong>Підписант ПБД</strong>
      {!draft && complete && <button type="button" className="crew-button" aria-label="Відновити підписанта ПБД з параметрів"
        disabled={disabled || matches} onClick={() => { if (!disabled && !matches) onApply(primary); }}>З параметрів</button>}
    </div>
    <SignerSummary name={[values.signer_given_name, values.signer_surname].filter(Boolean).join(" ")}
      rank={values.signer_rank} position={values.signer_position} configured={complete && !draft} primary={matches && complete}
      onOpenSettings={draft ? undefined : onOpenSignerSettings} />
    {profiles.length > 0 && <CustomSelect portal ariaLabel="Обрати підписанта ПБД" placeholder="Обрати зі списку" value={draft?.id ?? ""} disabled={disabled}
      options={profiles.map(({ id, fullName, rank, position }) => ({ value: id,
        label: [id === "default" ? "Основний" : "", fullName.trim(), rank.trim(), position.trim()].filter(Boolean).join(" · ") }))}
      onChange={(id) => {
        const profile = profiles.find((option) => option.id === id);
        if (profile && !disabled) {
          setDraft({ id, fields: previewPbdSigner(profile) });
          onPendingChange?.(true);
        }
      }} />}
    {draft ? <PbdSignerPreview value={draft.fields} disabled={disabled} date={date} onEdit={(fields) => setDraft({ ...draft, fields })}
      onCancel={closePreview} onApply={(fields) => { onApply(fields); closePreview(); }} />
      : <details className="signer-manual"><summary>Змінити лише для цього ПБД</summary>{children}</details>}
  </section>;
}
