import { useDeferredValue, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Copy } from "lucide-react";
import { EditorDialog } from "./EditorDialog";
import { putAssets, type LaunchState } from "./launchActs";
import { inventoryHeaders, previewInventory, type InventoryKind, type ListMode } from "./launchInventoryImport";
import type { ChangeActs } from "./LaunchInventory";
import { notifyTransient } from "./notifications";

type Props = {
  state: LaunchState; kind: InventoryKind; busy: boolean; change: ChangeActs;
  onClose: () => void; onAdded: () => void;
};
const pageSize = 50;

export function LaunchInventoryList({ state, kind, busy, change, onClose, onAdded }: Props) {
  const [text, setText] = useState("");
  const [mode, setMode] = useState<ListMode>("auto");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [page, setPage] = useState(0);
  const [manualCopy, setManualCopy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const deferred = useDeferredValue(text);
  const pending = deferred !== text;
  const result = useMemo(() => previewInventory(state, deferred, kind, mode), [state, deferred, kind, mode]);
  const { accepted, rejected, rows, remainder, headerError } = result;
  const aircraft = kind === "aircraft";
  const headers = inventoryHeaders(kind);
  const visible = onlyIssues && rejected.length ? rejected : rows;
  const start = Math.min(page, Math.max(0, Math.ceil(visible.length / pageSize) - 1)) * pageSize;
  const end = Math.min(start + pageSize, visible.length);
  const disabled = busy || pending || !accepted.length || !!headerError;
  const example = aircraft ? "Назва А;SN-001;0001;1250,50" : "Назва Б;0002;125,50";

  function update(value: string) {
    setText(value);
    setPage(0);
    if (!value.trim()) setOnlyIssues(false);
  }
  function selectLine(line: number) {
    const target = input.current;
    if (!target || pending) return;
    const lines = text.split("\n");
    const position = lines.slice(0, line - 1).reduce((n, s) => n + s.length + 1, 0);
    target.focus();
    target.setSelectionRange(position, position + lines[line - 1].length);
    target.scrollTop = Math.max(0, (line - 3) * parseFloat(getComputedStyle(target).lineHeight));
    target.scrollLeft = 0;
  }
  async function copyHeader() {
    try {
      await navigator.clipboard.writeText(headers.join("\t"));
      notifyTransient("success", "Шапку скопійовано. Вставте її в перший рядок Excel.");
    } catch {
      setManualCopy(true);
    }
  }
  return <EditorDialog title={aircraft ? "Додати БпЛА списком" : "Додати БК списком"}
    className="la-list-modal" closeOnBackdrop={false} onClose={() => !busy && onClose()}
    submitLabel={busy ? "Збереження…" : pending ? "Перевірка…" : "Додати " + accepted.length + (rejected.length ? " з " + rows.length : "")}
    submitDisabled={disabled}
    onSubmit={(e) => {
      e.preventDefault();
      if (disabled) return;
      change(() => putAssets(state, accepted), () => {
        onAdded();
        const note = rejected.length ? " Для виправлення залишилось рядків — " + rejected.length + "." : "";
        notifyTransient("success", "Додано записів у пул — " + accepted.length + "." + note);
        if (rejected.length) {
          update(remainder);
          setOnlyIssues(false);
        } else onClose();
      });
    }}>
    <div className="la-fields la-stack">
      <div className="la-list-guide">
        <div className="ps-row la-flex">
          <strong>{headers.join(" · ")}</strong>
          <button type="button" className="ps-link" onClick={copyHeader}><Copy size={14}/>Скопіювати шапку для Excel</button>
        </div>
        {manualCopy && <label>Виділіть і скопіюйте шапку вручну
          <input type="text" readOnly value={headers.join("\t")} onFocus={(e) => e.currentTarget.select()}/>
        </label>}
        <p>Вставте стовпці з Excel із шапкою або без неї. У тексті розділяйте поля крапкою з комою, вертикальною рискою або тире з пробілами. Код і ціна необов’язкові.</p>
      </div>
      <div className="ps-row la-flex">
        <label htmlFor="la-bulk-list">Один запис на рядок</label>
        <div className="ps-spacer"/>
        <select aria-label="Формат списку" value={mode} disabled={busy} onChange={(e) => {
          setMode(e.target.value as ListMode); setPage(0); setOnlyIssues(false);
        }}>
          <option value="auto">Автоматичний формат</option>
          <option value="dash">Дефіс без пробілів</option>
          {!aircraft && <option value="names">Лише назви БК</option>}
        </select>
      </div>
      <textarea id="la-bulk-list" ref={input} rows={5} wrap="off" spellCheck={false}
        aria-label="Список для імпорту" disabled={busy} value={text} onChange={(e) => update(e.target.value)}
        placeholder={mode === "names" ? "Назва А\nНазва Б" : mode === "dash" ? example.replace("SN-", "SN").replaceAll(";", "-") : example}/>
      {mode === "dash" && <p className="ps-hint">Кожен дефіс розділяє стовпці. Якщо дефіс є в назві, номері або коді, оберіть автоматичний формат і розділіть поля крапкою з комою.</p>}
      {headerError && <div className="la-alert" role="alert">{headerError}</div>}
      {!headerError && !rows.length && text.trim() && <p className="ps-hint">Шапку розпізнано. Додайте рядки з даними.</p>}
      {rows.length > 0 && <>
        <div className="ps-row la-flex">
          <strong aria-live="polite">{pending ? "Перевірка…" : "Готово · " + accepted.length + " з " + rows.length}</strong>
          {rejected.length > 0 && <label className="la-check">
            <input type="checkbox" checked={onlyIssues} disabled={busy} onChange={(e) => { setOnlyIssues(e.target.checked); setPage(0); }}/>
            Лише проблемні · {rejected.length}
          </label>}
          <div className="ps-spacer"/>
          {visible.length > pageSize && <div className="ps-row">
            <button type="button" className="bcs-data-icon-button" disabled={!start || busy} aria-label="Попередня сторінка"
              onClick={() => setPage(start / pageSize - 1)}><ChevronLeft size={16}/></button>
            <span>{start + 1}–{end} з {visible.length}</span>
            <button type="button" className="bcs-data-icon-button" disabled={end === visible.length || busy} aria-label="Наступна сторінка"
              onClick={() => setPage(start / pageSize + 1)}><ChevronRight size={16}/></button>
          </div>}
        </div>
        {rejected.length > 0 && <p className="ps-hint">Натисніть номер рядка для виправлення. Додаються лише перевірені записи. Решта залишиться в полі вводу.</p>}
        <div className="la-table" key={start + "-" + onlyIssues}>
          <table><thead><tr><th>Рядок</th>{headers.map((label) => <th key={label}>{label}</th>)}<th>Перевірка</th></tr></thead>
            <tbody>{visible.slice(start, end).map(({ line, raw, asset, issue }) => <tr key={line}>
              <td><button type="button" className="ps-link" disabled={busy || pending} onClick={() => selectLine(line)}
                aria-label={"Перейти до рядка " + line}>{line}</button></td>
              <td title={raw}>{asset.name || "—"}</td>{aircraft && <td>{asset.serial || "—"}</td>}
              <td>{asset.code || "—"}</td><td>{asset.price || "—"}</td>
              <td className={issue ? "la-red" : "la-ok"}>{issue || "Готово"}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </>}
    </div>
  </EditorDialog>;
}
