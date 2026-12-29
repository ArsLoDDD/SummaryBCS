import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, FileSpreadsheet, Search } from "lucide-react";
import { EditorDialog } from "./EditorDialog";
import { paymentMonthLabel, type PaymentDayChoice } from "./paymentsModel";
import {
  actionableRow, dayKey, importCounts, initialPaymentSelection,
  type PaymentImportPlan, type PaymentImportRow, type PaymentImportSelection,
} from "./paymentTableMerge";

const pageSize = 50;
const label = (choice: PaymentDayChoice) => ({ БР: "БР 100", БР30: "БР 30", "30Б": "10", ПУСТО: "Без виплати" } as Partial<Record<PaymentDayChoice, string>>)[choice] ?? choice;
const dateText = (date: string) => date.split("-").reverse().join(".");
function toggle(set: Set<string>, id: string, on: boolean) {
  const next = new Set(set);
  if (on) next.add(id); else next.delete(id);
  return next;
}

function rowInfo(row: PaymentImportRow) {
  if (row.blocked) return row.blocked;
  if (!actionableRow(row)) return "Уже є у вашій таблиці";
  return [!row.person && "Нова особа", row.link && "Збіг за ПІБ", row.confirmName && "Звірте ПІБ",
    !!row.additions.length && "Заповнити днів — " + row.additions.length,
    !!row.same && "Збігів — " + row.same].filter(Boolean).join(" · ");
}

interface Props {
  plan: PaymentImportPlan;
  currentMonth: string;
  fileName: string;
  unitName: string;
  stale: boolean;
  onClose: () => void;
  onApply: (selection: PaymentImportSelection) => void;
}

export default function PaymentTableDialog({ plan, currentMonth, fileName, unitName, stale, onClose, onApply }: Props) {
  const [selection, setSelection] = useState(() => initialPaymentSelection(plan));
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [reviewOnly, setReviewOnly] = useState(false);
  const counts = useMemo(() => importCounts(plan, selection), [plan, selection]);
  const { rows, month } = plan;
  const review = useMemo(() => rows.filter((row) => row.blocked || row.confirmName || row.differences.length), [rows]);
  const search = query.toLocaleLowerCase("uk").trim();
  const filtered = useMemo(() => (reviewOnly ? review : rows).filter(({ incoming, person }) =>
    !search || [incoming.fullName, incoming.unitName, person?.fullName].some((text) => text?.toLocaleLowerCase("uk").includes(search))),
  [rows, review, reviewOnly, search]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const selectable = filtered.filter((row) => actionableRow(row) && !row.confirmName);
  const all = selectable.length > 0 && selectable.every(({ incoming }) => selection.rows.has(incoming.id));
  function selectVisible(on: boolean) {
    const rows = new Set(selection.rows);
    selectable.forEach(({ incoming }) => { if (on) rows.add(incoming.id); else rows.delete(incoming.id); });
    setSelection({ ...selection, rows });
  }
  function chooseDays(row: PaymentImportRow, dates: string[], on: boolean) {
    const replace = new Set(selection.replace);
    dates.forEach((date) => {
      const key = dayKey(row.incoming.id, date);
      if (on) replace.add(key); else replace.delete(key);
    });
    setSelection({ ...selection, replace });
  }
  return <EditorDialog title={"Імпорт виплат · " + paymentMonthLabel(month.month)} className="payment-table-dialog"
    onClose={onClose} submitLabel={counts.people ? "Імпортувати · " + counts.people : "Імпортувати"} submitDisabled={stale || !counts.people}
    onSubmit={(e) => { e.preventDefault(); if (!stale && counts.people) onApply(selection); }}>
    <div className="pay-import-file"><FileSpreadsheet size={18} /><strong>{unitName || "Таблиця виплат"}</strong><span>{fileName}</span></div>
    {currentMonth !== month.month && <p className="pay-import-warn">Після підтвердження відкриється {paymentMonthLabel(month.month)}. Виплати за {paymentMonthLabel(currentMonth)} залишаться без змін.</p>}
    {stale && <p role="alert" className="pay-import-warn">За час перегляду ваші дані змінилися. Закрийте вікно та відкрийте файл ще раз.</p>}
    <div className="pay-import-counts" aria-live="polite">
      <span>У файлі <b>{rows.length}</b></span><span>Нових осіб <b>{counts.added}</b></span>
      <span>Заповнити клітинок <b>{counts.days}</b></span><span>Замінити <b>{counts.overwritten}</b></span>
    </div>
    <p className="payments-field-help">Порожні клітинки файлу нічого не стирають. За замовчуванням ваші значення зберігаються. Відкрийте розбіжності, щоб вибрати заміну. Імпортовані дні можна редагувати вручну.</p>
    <div className="pay-import-tools">
      <label className="payments-search"><Search size={16} /><input type="search" value={query} aria-label="Пошук у таблиці виплат"
        placeholder="ПІБ або підрозділ" onChange={(e) => { setQuery(e.target.value); setPage(0); }} /></label>
      <label><input type="checkbox" checked={reviewOnly} onChange={(e) => { setReviewOnly(e.target.checked); setPage(0); }} /> Потребують уваги · {review.length}</label>
    </div>
    <div className="pay-import-actions">
      <label><input type="checkbox" checked={all} disabled={!selectable.length} onChange={(e) => selectVisible(e.target.checked)} /> Вибрати всі за фільтром</label>
      {pages > 1 && <div><button className="crew-button icon" type="button" disabled={!page} aria-label="Попередня сторінка" onClick={() => setPage(page - 1)}><ChevronLeft size={15} /></button>
        {page + 1} / {pages}<button className="crew-button icon" type="button" disabled={page + 1 === pages} aria-label="Наступна сторінка" onClick={() => setPage(page + 1)}><ChevronRight size={15} /></button></div>}
    </div>
    <div className="pay-import-rows" key={JSON.stringify([query, reviewOnly, page])}>
      {!filtered.length && <p>За цим фільтром немає записів.</p>}
      {filtered.slice(page * pageSize, (page + 1) * pageSize).map((row) => {
        const { incoming, person, differences } = row;
        const checked = selection.rows.has(incoming.id);
        const automatic = differences.filter((d) => !d.manual).map((d) => d.date);
        const replaced = differences.filter((d) => selection.replace.has(dayKey(incoming.id, d.date))).length;
        return <article key={incoming.id}>
          <label className="pay-import-person">
            <input type="checkbox" checked={checked} disabled={!actionableRow(row)}
              onChange={(e) => setSelection({ ...selection, rows: toggle(selection.rows, incoming.id, e.target.checked) })} />
            <span><strong>{incoming.fullName}</strong><small>{[incoming.rank, incoming.unitName].filter(Boolean).join(" · ")}</small></span>
            <span className={row.blocked || row.confirmName ? "pay-import-warning" : ""}>{rowInfo(row)}</span>
          </label>
          {person && row.confirmName && !row.blocked && <p className="pay-import-warn">У вашій таблиці — {person.fullName}. Позначте рядок лише якщо це та сама людина. {row.rename ? "ПІБ оновиться з файлу." : "Залишиться ПІБ із вашої картки."}</p>}
          {!row.blocked && differences.length > 0 && <details className="pay-import-differences">
            <summary>Розбіжності · {differences.length}{checked && !!replaced && " · Вибрано замін — " + replaced}</summary>
            {automatic.length > 1 && <label><input type="checkbox" disabled={!checked}
              checked={checked && automatic.every((date) => selection.replace.has(dayKey(incoming.id, date)))}
              onChange={(e) => chooseDays(row, automatic, e.target.checked)} /> Замінити всі автоматичні значення цього рядка</label>}
            {differences.map((diff) => <label key={diff.date}>
              <input type="checkbox" disabled={!checked} checked={checked && selection.replace.has(dayKey(incoming.id, diff.date))}
                onChange={(e) => chooseDays(row, [diff.date], e.target.checked)} />
              {dateText(diff.date)} · {diff.manual ? "Вручну" : "Авто"} · {label(diff.current)} → {label(diff.incoming)}
            </label>)}
          </details>}
        </article>;
      })}
    </div>
  </EditorDialog>;
}
