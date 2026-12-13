import type { ChangeEvent, ReactNode } from "react";
import { Plus, RotateCcw, Trash2, X } from "lucide-react";
import CustomSelect from "./CustomSelect";
import SignerSummary from "./SignerSummary";
import { primarySigner } from "./documentSigner";
import { sameSignerProfile, normalizedSignerValue as normalized, BR_ACKNOWLEDGEMENTS_LIMIT, BR_FORM_SECTION_MARKERS, BR_SECTION_THREE_LEAD, BR_SECTION_THREE_LEAD_KEY, type BrAcknowledgement } from "./brFormModel";
import BrSectionThreeFields, { type BrSectionThreeTextPicker } from "./BrSectionThreeFields";
import type { BrSectionThreeBlock } from "./brSectionThree";
import type { BcsEditorData } from "./bcsEditorData";
import type { DocumentRequisites } from "./documentRequisites";
import "./br.css";
import "./BrFormFields.css";

export interface BrFormFieldsProps {
  values: Record<string, string>;
  acknowledgements: BrAcknowledgement[];
  acknowledgementSigners?: readonly BrAcknowledgement[];
  acknowledgementPicker?: ReactNode;
  personnel?: BcsEditorData;
  unitName?: string;
  onBlockPending?: (pending: boolean) => void;
  signerDefaults?: Pick<DocumentRequisites, "signerPosition" | "signerRank" | "signerFullName">;
  onOpenSignerSettings?: () => void;
  availableMarkers?: readonly string[];
  onFieldsChange?: (fields: Record<string, string>) => void;
  sectionThreeBlocks?: readonly BrSectionThreeBlock[];
  disabled: boolean;
  onFieldChange: (key: string, value: string) => void;
  onAcknowledgementsChange: (next: BrAcknowledgement[]) => void;
  onSectionThreeChange?: (next: BrSectionThreeBlock[]) => boolean;
  sectionThreeTextPicker?: BrSectionThreeTextPicker;
  active?: boolean;
}

const signerFields = [
  { key: "position", marker: "{{Посада підписанта}}", label: "Посада", maxLength: 1000 },
  { key: "rank", marker: "{{Звання підписанта}}", label: "Звання", maxLength: 100 },
  { key: "fullName", marker: "{{Підписант}}", label: "Ім’я та прізвище", maxLength: 500 },
] as const;

type Signer = Omit<BrAcknowledgement, "id">;
const signerOption = ({ id, fullName, position, rank }: BrAcknowledgement) => ({
  value: `saved:${id}`,
  label: [fullName.trim(), rank.trim(), position.trim()].filter(Boolean).join(" · "),
});

export default function BrFormFields({
  values, acknowledgements, acknowledgementSigners = [], acknowledgementPicker, personnel, unitName, onBlockPending, signerDefaults, onOpenSignerSettings, availableMarkers, onFieldsChange,
  sectionThreeBlocks, disabled, onFieldChange, onAcknowledgementsChange, onSectionThreeChange, sectionThreeTextPicker, active,
}: BrFormFieldsProps) {
  const issuerFields = signerFields.filter(({ marker }) => !availableMarkers || availableMarkers.includes(marker));
  const configured = primarySigner(signerDefaults);
  const current = Object.fromEntries(issuerFields.map(({ key, marker }) => [key, values[marker]?.trim() ?? ""]));
  const hasDefault = issuerFields.every(({ key }) => configured[key]);
  const matchesDefault = issuerFields.every(({ key }) => configured[key] === current[key]);
  const issuerName = issuerFields.some(({ key }) => key === "fullName") ? normalized(values["{{Підписант}}"] ?? "") : "";
  function applySigner(signer: Signer) {
    if (disabled || !onFieldsChange) return;
    // Replace all visible fields together, including empty ones, to avoid mixing profiles.
    onFieldsChange(Object.fromEntries(issuerFields.map(({ key, marker }) => [marker, signer[key]])));
  }
  function field(key: string, value: string) { if (!disabled) onFieldChange(key, value); }
  const lead = values[BR_SECTION_THREE_LEAD_KEY] ?? "";
  function changeAcknowledgement(id: string, key: "position" | "rank" | "fullName", value: string) {
    if (disabled) return;
    onAcknowledgementsChange(acknowledgements.map((person) => person.id === id ? { ...person, [key]: value } : person));
  }
  const availableSigners = acknowledgementSigners.filter((profile, index) => profile.fullName.trim()
    && !acknowledgementSigners.slice(0, index).some((other) => sameSignerProfile(profile, other)));
  const alreadyAdded = (profile: Signer) => acknowledgements.some((person) => sameSignerProfile(person, profile));
  const addDisabled = disabled || acknowledgements.length >= BR_ACKNOWLEDGEMENTS_LIMIT;
  function addAcknowledgement(signer?: BrAcknowledgement) {
    if (addDisabled || (signer && alreadyAdded(signer))) return;
    const { position = "", rank = "", fullName = "" } = signer ?? {};
    onAcknowledgementsChange([...acknowledgements, { id: globalThis.crypto.randomUUID(), position, rank, fullName }]);
  }
  return <div className="br-form-fields br-fields">
    <div className="br-form-requisites">
      <label className="br-field br-form-wide"><span>Кому адресована БР</span><textarea aria-label="Кому адресована БР" rows={2} value={values["{{Кому адресована БР}}"] ?? ""} disabled={disabled} onChange={(event) => field("{{Кому адресована БР}}", event.target.value)} /></label>
      <label className="br-field"><span>Номер БР</span><input aria-label="Номер БР" type="text" value={values["{{Номер БР}}"] ?? ""} disabled={disabled} onChange={(event) => field("{{Номер БР}}", event.target.value)} /></label>
      <label className="br-field"><span>Дата документа</span><input aria-label="Дата документа" type="text" inputMode="numeric" placeholder="ДД.ММ.РРРР" value={values["{{Дата документа}}"] ?? ""} disabled={disabled} onChange={(event) => field("{{Дата документа}}", event.target.value)} /></label>
      <label className="br-field"><span>Час документа</span><input aria-label="Час документа" type="text" inputMode="numeric" placeholder="ГГ:ХХ" value={values["{{Час документа}}"] ?? ""} disabled={disabled} onChange={(event) => field("{{Час документа}}", event.target.value)} /></label>
    </div>
    <div className="br-form-sections">{BR_FORM_SECTION_MARKERS.map((key, index) => <div className="br-form-section" key={key}>
      <label className="br-field"><span>Розділ {index + 1}</span><textarea aria-label={`Розділ ${index + 1}`} rows={3} value={values[key] ?? ""} disabled={disabled} onChange={(event) => field(key, event.target.value)} /></label>
      {index === 2 && sectionThreeBlocks && onSectionThreeChange && <>
        <div className="br-form-lead">
          <label className="br-field"><span>Рядок перед 3.1</span>
            <input aria-label="Рядок перед 3.1" type="text" value={lead} placeholder="За потреби" disabled={disabled}
              onChange={(event) => field(BR_SECTION_THREE_LEAD_KEY, event.target.value)} />
          </label>
          {lead.trim() ? <button type="button" className="crew-button" aria-label="Очистити рядок перед 3.1"
            disabled={disabled} onClick={() => field(BR_SECTION_THREE_LEAD_KEY, "")}>
            <X size={14} aria-hidden="true" />Очистити
          </button> : <button type="button" className="crew-button" aria-label="Вставити НАКАЗУЮ: перед 3.1"
            disabled={disabled} onClick={() => field(BR_SECTION_THREE_LEAD_KEY, BR_SECTION_THREE_LEAD)}>
            <Plus size={14} aria-hidden="true" />{BR_SECTION_THREE_LEAD}
          </button>}
        </div>
        <BrSectionThreeFields unitName={values["КОРОТКА_НАЗВА_ПІДРОЗДІЛУ"] || unitName} office={values["{{Назва КСП}}"]} onBlockPending={onBlockPending} personnel={personnel} blocks={sectionThreeBlocks} disabled={disabled} onChange={onSectionThreeChange} textPicker={sectionThreeTextPicker} active={active} />
      </>}
    </div>)}</div>
    {issuerFields.length > 0 && <section className="br-form-acknowledgements" aria-label="Підписант БР">
      <header>
        <h3>Підписант БР</h3>
        {hasDefault && onFieldsChange && <button type="button" className="crew-button br-form-reset"
          aria-label="Відновити підписанта з параметрів" title="Відновити підписанта з параметрів"
          disabled={disabled || matchesDefault} onClick={() => { if (!matchesDefault) applySigner(configured); }}>
          <RotateCcw size={14} aria-hidden="true" />З параметрів
        </button>}
      </header>
      <SignerSummary name={current.fullName} position={current.position} rank={current.rank} configured={hasDefault && Boolean(onFieldsChange)} primary={hasDefault && matchesDefault}
        onOpenSettings={onOpenSignerSettings} />
      {onFieldsChange && availableSigners.length > 0 && <CustomSelect portal ariaLabel="Обрати підписанта БР" placeholder="Обрати зі списку"
        disabled={disabled} value="" options={availableSigners.map(signerOption)}
        onChange={(choice) => {
          const profile = availableSigners.find(({ id }) => choice === `saved:${id}`);
          if (profile) applySigner(profile);
        }} />}
      <details className="signer-manual">
        <summary>Змінити лише для цієї БР</summary>
        {issuerFields.map(({ key, marker, label, maxLength }) => {
          const inputProps = {
            "aria-label": `${label} підписанта БР`, maxLength, value: values[marker] ?? "", disabled,
            onChange: (event: ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => field(marker, event.target.value),
          };
          return <label className="br-field" key={key}><span>{label}</span>
            {key === "position" ? <textarea {...inputProps} rows={2} /> : <input {...inputProps} type="text" />}
          </label>;
        })}
      </details>
    </section>}
    <section className="br-form-acknowledgements" aria-label="Ознайомлені">
      <header><h3>Ознайомлені{acknowledgements.length > 0 && ` · ${acknowledgements.length}`}</h3>{availableSigners.length > 0
        ? <CustomSelect portal ariaLabel="Додати особу для ознайомлення" placeholder="Додати особу" value="" disabled={addDisabled}
          options={[{ value: "manual", label: "Вписати вручну" }, ...availableSigners.map((profile) => {
            const option = signerOption(profile);
            return alreadyAdded(profile) ? { ...option, disabled: true, label: `${option.label} (вже додано)` } : option;
          })]}
          onChange={(choice) => {
            if (choice === "manual") { addAcknowledgement(); return; }
            const signer = availableSigners.find(({ id }) => choice === `saved:${id}`);
            if (signer) addAcknowledgement(signer);
          }} />
        : <button type="button" className="crew-button" disabled={addDisabled} onClick={() => addAcknowledgement()}>
          <Plus size={15} aria-hidden="true" />Додати особу</button>}</header>
      {acknowledgementPicker}
      {acknowledgements.length >= BR_ACKNOWLEDGEMENTS_LIMIT && <p className="br-muted">У списку вже {BR_ACKNOWLEDGEMENTS_LIMIT} осіб. Ліміт вичерпано.</p>}
      {acknowledgements.map((person, index) => {
        const name = normalized(person.fullName);
        const duplicate = name ? acknowledgements.findIndex((entry) => normalized(entry.fullName) === name) : -1;
        return <div className="br-form-acknowledgement" key={person.id}>
          <header><span>Особа {index + 1}</span><button type="button" className="crew-button icon danger" aria-label={`Видалити особу ${index + 1}`} title="Видалити зі списку" disabled={disabled}
            onClick={() => { if (!disabled) onAcknowledgementsChange(acknowledgements.filter((entry) => entry.id !== person.id)); }}><Trash2 size={15} /></button></header>
          {signerFields.map(({ key, label, maxLength }) => <label key={key} className="br-field"><span>{label}</span>
            <input aria-label={`${label} особи ${index + 1}`} type="text" maxLength={key === "position" ? 500 : maxLength} value={person[key]}
              disabled={disabled} onChange={(event) => changeAcknowledgement(person.id, key, event.target.value)} />
          </label>)}
          {duplicate >= 0 && duplicate < index
            ? <p className="br-form-warning" role="status">Таке ім’я та прізвище вже є в рядку {duplicate + 1}. Перевірте запис.</p>
            : name && name === issuerName && <p className="br-form-warning" role="status">Ім’я та прізвище збігаються з підписантом БР.</p>}
        </div>;
      })}
    </section>
  </div>;
}
