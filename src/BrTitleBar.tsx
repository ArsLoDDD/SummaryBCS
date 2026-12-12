import { Pencil, RotateCcw } from "lucide-react";
import { isBrFormTemplate } from "./brFormModel";
import type { BrDocument } from "./brModel";
import { suggestedBrTitle } from "./brNaming";
import "./BrTitleBar.css";

interface BrTitleBarProps {
  document: BrDocument;
  disabled: boolean;
  onChange: (patch: Partial<BrDocument>) => void;
}

export default function BrTitleBar({ document, disabled, onChange }: BrTitleBarProps) {
  const isForm = isBrFormTemplate(document.template.paragraphs);
  const automatic = isForm && document.autoTitle === true;
  const suggestion = isForm ? suggestedBrTitle(document) : "";
  const title = automatic ? suggestion : document.title;
  return <div className="br-title-bar">
    <div className={`br-title-grid${automatic ? " br-title-grid-auto" : ""}`}>
      <div className="br-title-field">
        <div className="br-title-heading">
          <span>Назва файла</span>
          {isForm && <button type="button" className="br-title-toggle" disabled={disabled}
            title={automatic ? "Редагувати всю назву вручну" : `Використати назву «${suggestion}»`}
            aria-label={automatic ? "Ввести назву файла вручну" : "Сформувати назву файла за зразком"}
            onClick={() => { if (!disabled) onChange({ autoTitle: !automatic, title: suggestion }); }}>
            {automatic ? <><Pencil size={12} aria-hidden="true" />Вручну</> : <><RotateCcw size={12} aria-hidden="true" />За зразком</>}
          </button>}
        </div>
        <input aria-label="Назва файла БР" title={title} value={title} maxLength={200} readOnly={automatic}
          disabled={disabled} onChange={(event) => { if (!disabled && !automatic) onChange({ title: event.target.value }); }} />
      </div>
      {automatic && <label className="br-title-field">
        <span>Короткий опис</span>
        <input aria-label="Короткий опис БР" placeholder="Необов’язково" value={document.shortDescription ?? ""} maxLength={100}
          disabled={disabled} onChange={(event) => { if (!disabled) onChange({ shortDescription: event.target.value }); }} />
      </label>}
    </div>
  </div>;
}
