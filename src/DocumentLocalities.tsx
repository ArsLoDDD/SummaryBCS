import { useRef, useState } from "react";
import { localityNames } from "./documentPlaceFields";
import { notifyTransient } from "./notifications";

interface Props {
  rows: string[];
  disabled: boolean;
  max: number;
  onChange: (rows: string[]) => void;
}

export default function DocumentLocalities({ rows, disabled, max, onChange }: Props) {
  // Keep hidden names only while this editor is open. A multi-digit change
  // such as 6 -> 1 -> 10 should not erase previously typed names 2 to 6.
  const hidden = useRef<string[]>([]);
  const [draft, setDraft] = useState<string | null>(null);
  function resize(raw: string) {
    if (disabled) return;
    const count = Number(raw);
    if (!Number.isSafeInteger(count) || count < 1 || count > max) {
      setDraft(raw);
      return;
    }
    setDraft(null);
    if (count === rows.length) return;
    hidden.current.splice(0, rows.length, ...rows);
    onChange(Array.from({ length: count }, (_, i) => hidden.current[i] ?? ""));
  }
  function change(index: number, text: string) {
    const next = [...rows];
    const names = /[,;\r\n]/u.test(text) ? localityNames(text) : [text];
    if (names.length <= 1) next[index] = names[0] ?? "";
    else {
      // When pasting several entries, use consecutive empty slots first.
      let replace = 1;
      while (replace < names.length && index + replace < rows.length && !rows[index + replace].trim()) replace++;
      next.splice(index, replace, ...names);
    }
    onChange(next);
  }
  return <div className="dt-localities" role="group" aria-label="Населені пункти">
    <div className="dt-localities-heading">
      <label>Кількість НП
        <input type="number" inputMode="numeric" aria-label="Кількість НП" min={1} step={1}
          disabled={disabled} value={draft ?? rows.length}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => resize(event.target.value)}
          onBlur={() => {
            if (draft !== null) {
              setDraft(null);
              if (draft) notifyTransient("error", "Вкажіть цілу кількість НП від 1 у межах довжини тексту.");
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
          }} />
      </label>
      <small>Заповнено {rows.filter((value) => value.trim()).length} з {rows.length}</small>
    </div>
    <div className="dt-locality-rows">
      {rows.map((value, i) => <label className="dt-select" key={i}>
        <span>НП {i + 1}</span>
        <input type="text" aria-label={"НП " + (i + 1)} value={value} disabled={disabled} maxLength={max}
          onChange={(event) => change(i, event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
          onPaste={(event) => {
            const raw = event.clipboardData.getData("text/plain");
            if (!/[,;\r\n]/u.test(raw)) return;
            event.preventDefault();
            const start = event.currentTarget.selectionStart ?? 0;
            const end = event.currentTarget.selectionEnd ?? value.length;
            change(i, value.slice(0, start) + raw + value.slice(end));
          }} />
      </label>)}
    </div>
  </div>;
}
