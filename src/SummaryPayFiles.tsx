import { useMemo, useState } from "react";
import { Trash2 } from "lucide-react";
import { displayCrewDate, validCrewDate } from "./crewRegister";
import { EditorDialog } from "./EditorDialog";
import { paymentMonthLabel } from "./paymentsModel";
import { fileLabel, initialSelection, payFileCount, type PayImportItem } from "./summaryPayImport";
import { paySourceKey } from "./summaryPayStorage";
import type { PaySourceIndex } from "./summaryPayModel";
import type { PayFile, PayRow } from "./summaryPayTypes";

function FileInfo({ file }: { file: PayFile }) {
  return <div className="sp-file-info">
    <strong>{fileLabel(file)} · {displayCrewDate(file.date)}</strong>
    <span>{file.fileName}</span>
    <small>{payFileCount(file)}</small>
    {!!file.warnings.length && <details>
      <summary>Перевірити · {file.warnings.length}</summary>
      <ul>{file.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
    </details>}
  </div>;
}

export function PayBatchDialog({ items, onClose, onApply, onDiscard, onContinue }: {
  onContinue?: () => void;
  items: PayImportItem[]; onClose: () => void; onApply: (selection: Set<number>) => void; onDiscard?: () => void;
}) {
  const [discard, setDiscard] = useState(false);
  const [selection, setSelection] = useState(() => initialSelection(items));
  const alternatives = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { file, duplicate } of items) {
      if (!file || duplicate) continue;
      const key = paySourceKey(file);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }, [items]);
  const changed = items.some((item) => item.replaces && !item.duplicate);
  const errors = items.filter((item) => item.error).length;
  const bcs = items.filter((item, i) => selection.has(i) && item.file?.kind === "bcs").length;
  function toggle(index: number, file: PayFile) {
    const next = new Set(selection);
    if (next.has(index)) next.delete(index);
    else {
      for (const other of next) if (paySourceKey(items[other].file!) === paySourceKey(file)) next.delete(other);
      next.add(index);
    }
    setSelection(next);
  }
  if (discard && onDiscard) return <EditorDialog title="Відхилити всі відкладені версії?" className="sp-dialog sp-compact"
    onClose={() => setDiscard(false)} destructive submitLabel="Відхилити версії"
    onSubmit={(e) => { e.preventDefault(); onDiscard(); }}>
    <p>Збережені джерела, ручні зміни та файли на диску залишаться. Щоб повернутися до цих версій, доведеться додати їх знову.</p>
  </EditorDialog>;
  return <EditorDialog title={alternatives.size ? "Вибір версій документів" : "Не вдалося прочитати файли"} className="sp-dialog" onClose={onClose} closeOnBackdrop={false}
    secondaryActions={<>
      {alternatives.size > 0 && onDiscard && <button type="button" className="bcs-data-button" onClick={() => setDiscard(true)}>Відхилити всі версії</button>}
      {onContinue && <button type="button" className="bcs-data-button" onClick={onContinue}>Перейти до таблиць виплат</button>}
    </>}
    showSubmit={selection.size > 0} submitLabel={"Застосувати · " + selection.size}
    onSubmit={(e) => { e.preventDefault(); if (selection.size) onApply(selection); }}>
    {alternatives.size > 0 && <>
      <div className="sp-callout" aria-live="polite">Вибрано БЧС · {bcs} · ПБД · {selection.size - bcs}</div>
      <p>Для кожної дати можна вибрати один БЧС і одне ПБД. До вибору версії зберігаються окремо. Повернутися до них можна через «Вибрати версії».</p>
    </>}
    {onContinue && <p>Після вибору версій можна переглянути таблиці виплат. Щоб зберегти поточні версії, натисніть «Перейти до таблиць виплат».</p>}
    {errors > 0 && <p className="sp-warn">Файлів з помилками · {errors}. Перевірте їх і додайте повторно.</p>}
    {changed && <p className="sp-warn">Для заміни наявного документа позначте нову версію вручну. Попередні дані цього джерела за дату буде замінено.</p>}
    <div className="sp-file-list">{items.map(({ fileName, file, error, replaces, duplicate }, i) =>
      <div className="sp-file" key={i}>
        {file && !duplicate && <input type="checkbox" checked={selection.has(i)} aria-label={"Додати " + fileName} onChange={() => toggle(i, file)} />}
        {file ? <FileInfo file={file} /> : <div className="sp-file-info"><strong>{fileName}</strong><span role="alert" className="sp-warn">{error}</span></div>}
        {duplicate ? <small>Вже є</small> : replaces ? <small className="sp-warn">Замінити {replaces}</small>
          : file && alternatives.get(paySourceKey(file))! > 1 && <small className="sp-warn">Кілька версій</small>}
      </div>)}</div>
  </EditorDialog>;
}

export function PayRemoveRowDialog({ row, unit, month, onClose, onConfirm }: {
  row: PayRow; unit?: string; month: string; onClose: () => void; onConfirm: (unit: string) => void;
}) {
  const groups = [...new Set(row.cells.filter((cell) => cell.active).map((cell) => cell.unit))];
  if (!groups.length) groups.push(row.unit);
  const [choice, setChoice] = useState<string>();
  const target = unit ?? (groups.length === 1 ? groups[0] : choice);
  const marked = row.cells.filter((cell) => cell.unit === target && cell.active && cell.choice);
  return <EditorDialog title="Видалити рядок із виплат?" className="sp-dialog sp-compact" destructive
    closeOnBackdrop={false} onClose={onClose} submitLabel="Видалити рядок"
    submitDisabled={target === undefined}
    onSubmit={(event) => { event.preventDefault(); if (target !== undefined) onConfirm(target); }}>
    <div className="sp-callout"><strong>{row.fullName} · {paymentMonthLabel(month)}</strong>
      {unit === undefined && groups.length > 1 && <>
        <p>Виберіть підрозділ, з якого видалити рядок.</p>
        {groups.map((name) => <label key={name} className="sp-check">
          <input type="radio" name="remove-unit" checked={choice === name} onChange={() => setChoice(name)} />
          {name || "Підрозділ не вказано"}
        </label>)}
      </>}
      {target !== undefined && <p>{target || "Підрозділ не вказано"} · Днів із позначками · {marked.length}</p>}
    </div>
    <p>Рядок буде видалено з таблиці, рапортів та експорту за цей місяць. Дні в інших підрозділах і вихідні документи залишаться без змін.</p>
    <p>Повернути рядок можна в «Джерела → Видалені рядки».</p>
  </EditorDialog>;
}

export function PaySourcesDialog({ files, index, onClose, onRemove, table, removed }: {
  removed?: { month: string; rows: Record<string, string[]>; restore: (id: string, unit: string) => void };
  table?: { month: string; count: number; remove: () => void };
  files: PayFile[]; index: PaySourceIndex; onClose: () => void; onRemove: (file: PayFile) => void;
}) {
  const [remove, setRemove] = useState<PayFile>();
  const [removeTable, setRemoveTable] = useState(false);
  const [query, setQuery] = useState("");
  const search = query.trim().toLocaleLowerCase("uk");
  const shown = files.filter((f) => [f.fileName, f.date, displayCrewDate(f.date), fileLabel(f)].join(" ").toLocaleLowerCase("uk").includes(search));
  if (table && removeTable) return <EditorDialog title={"Вилучити імпортовані виплати за " + paymentMonthLabel(table.month) + "?"}
    className="sp-dialog" destructive submitLabel="Вилучити таблицю" onClose={() => setRemoveTable(false)}
    onSubmit={(e) => { e.preventDefault(); table.remove(); }}>
    <p>Буде вилучено дані всіх імпортованих таблиць виплат за цей місяць. Люди, яких немає у БЧС, зникнуть з екрана.
      Періоди з імпортованих місячних карток також буде вилучено. Збережені БЧС, ПБД, загальні періоди, реквізити для рапорту й ручні правки залишаться.</p>
  </EditorDialog>;
  if (remove) return <EditorDialog title="Вилучити джерело з обліку?" className="sp-dialog" destructive submitLabel="Вилучити"
    onClose={() => setRemove(undefined)} onSubmit={(e) => { e.preventDefault(); onRemove(remove); }}>
    <FileInfo file={remove} />
    <p>Програма перерахує дні за рештою файлів. Люди, які були тільки в цьому БЧС, зникнуть із таблиці. Їхні ручні правки й періоди залишаться для повторного імпорту. Файл на диску збережеться.</p>
  </EditorDialog>;
  return <EditorDialog title={"Джерела виплат · " + (files.length + (table ? 1 : 0))} className="sp-dialog" onClose={onClose} showCancel={false}
    submitLabel="Закрити" onSubmit={(e) => { e.preventDefault(); onClose(); }}>
    {removed && <details className="sp-callout" open>
      <summary>Видалені рядки · {paymentMonthLabel(removed.month)}</summary>
      {Object.entries(removed.rows).flatMap(([id, units]) => {
        const person = index.people.get(id);
        const name = person?.editor?.fullName ?? (person && person.bcs.get(person.dates.at(-1)!)?.fullName) ?? id.slice(7);
        return units.map((unit) => <div className="sp-file" key={JSON.stringify([id, unit])}>
          <div className="sp-file-info">{name}<small>{unit || "Підрозділ не вказано"}</small></div>
          <button className="bcs-data-button" type="button" onClick={() => removed.restore(id, unit)}>Відновити</button>
        </div>);
      })}
    </details>}
    {!!index.unmatched.length && <details className="sp-callout sp-warn" open>
      <summary>ПІБ із ПБД без збігу в БЧС · {index.unmatched.length}</summary>
      <p>Додайте БЧС із повним ПІБ. Після збігу програма підставить записи автоматично.</p>
      <ul>{index.unmatched.map(({ name, dates }) => <li key={name}>{name} · {dates.map(displayCrewDate).join(", ")}</li>)}</ul>
    </details>}
    {table && <div className="sp-file">
      <div className="sp-file-info"><strong>Імпортовані виплати · {paymentMonthLabel(table.month)}</strong>
        <small>Імпортовані таблиці за вибраний місяць · осіб {table.count}</small></div>
      <button type="button" className="bcs-data-icon-button bcs-data-delete" aria-label="Вилучити імпортовані виплати за місяць"
        onClick={() => setRemoveTable(true)}><Trash2 size={16} /></button>
    </div>}
    {!!files.length && <label className="bcs-data-field"><span>Знайти документ</span>
      <input type="search" value={query} placeholder="Дата, назва або тип" onChange={(e) => setQuery(e.target.value)} /></label>}
    <div className="sp-file-list">{[...shown].reverse().map((file) => <div className="sp-file" key={paySourceKey(file)}>
      <FileInfo file={file} />
      <button type="button" className="bcs-data-icon-button bcs-data-delete" aria-label={"Вилучити " + file.fileName}
        onClick={() => setRemove(file)}><Trash2 size={16} /></button>
    </div>)}</div>
    {!!files.length && !shown.length && <p>Документів не знайдено.</p>}
  </EditorDialog>;
}

export function PaySettingsDialog({ defaultStart, effective, onClose, onSave }: {
  defaultStart: string; effective: string; onClose: () => void; onSave: (start: string) => void;
}) {
  const [start, setStart] = useState(defaultStart || effective);
  const [auto, setAuto] = useState(!defaultStart);
  return <EditorDialog title="Налаштування виплат" className="sp-dialog sp-compact" onClose={onClose}
    submitDisabled={!auto && !validCrewDate(start)} onSubmit={(e) => { e.preventDefault(); if (auto || validCrewDate(start)) onSave(auto ? "" : start); }}>
    <label className="bcs-data-field"><span>Дата створення підрозділу</span>
      <input type="date" value={auto ? effective : start} min="2000-01-01" max="2200-12-31"
        onChange={(e) => { setAuto(false); setStart(e.target.value); }} /></label>
    <p>Це спільна дата зарахування. Індивідуальні періоди в картках мають пріоритет. Дні поза штатом заблоковані та не входять до підрахунків.</p>
    <label className="sp-check"><input type="checkbox" checked={auto} onChange={(e) => { setAuto(e.target.checked); if (!e.target.checked) setStart(effective); }} />
      Автоматично з першого дня місяця найранішого документа</label>
    <p>Новий БЧС сам по собі не встановлює дату зарахування чи виключення. Перевірити їх можна натисканням на ПІБ у таблиці.</p>
  </EditorDialog>;
}
