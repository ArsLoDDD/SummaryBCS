import { useState } from "react";
import { displayCrewDate } from "./crewRegister";
import { EditorDialog } from "./EditorDialog";
import { paymentMonthLabel } from "./paymentsModel";
import { payChoiceLabel } from "./summaryPayModel";
import type { PayTablePlan } from "./summaryPayTable";

export function SummaryPayTableDialog({ fileName, plan, onClose, onApply, remaining = 0, onSkip }: {
  remaining?: number; onSkip?: () => void;
  fileName: string; plan: PayTablePlan; onClose: () => void;
  onApply: (selected: ReadonlySet<number>) => void;
}) {
  const [selected, setSelected] = useState(new Set<number>());
  const [page, setPage] = useState(0);
  const { added, renamed, conflicts, skipped, identical, filled, protectedDays, updated } = plan;
  const limit = 50;
  const pages = Math.ceil(conflicts.length / limit);
  const changes = !!(filled || updated || plan.matched || selected.size);
  const toggle = (index: number) => {
    const values = new Set(selected);
    if (!values.delete(index)) values.add(index);
    setSelected(values);
  };
  return <EditorDialog title={"Імпорт виплат · " + paymentMonthLabel(plan.month)} className="sp-dialog" onClose={onClose}
    secondaryActions={remaining > 0 && onSkip && <button type="button" className="bcs-data-button" onClick={onSkip}>Пропустити цю таблицю</button>}
    closeOnBackdrop={false} submitLabel="Імпортувати" submitDisabled={!changes}
    onSubmit={(event) => { event.preventDefault(); if (changes) onApply(selected); }}>
    <div className="sp-callout">
      <strong>{fileName}</strong>
      {plan.shared && <p>Зведена таблиця виплат за місяць · усі підрозділи</p>}
      {remaining > 0 && <p>Наступних таблиць · {remaining}. «Скасувати» завершує перегляд усієї черги.</p>}
      {plan.unitName && <p>Підрозділ · {plan.unitName}</p>}
      {updated > added.length && <p>Карток до оновлення · {updated - added.length}</p>}
      <p>Нових людей · {added.length} · Порожніх клітинок до заповнення · {filled}</p>
      <p>Збігів · {identical} · Обрано замін · {selected.size}</p>
    </div>
    {plan.month !== plan.state.month && <p className="sp-warn">Після підтвердження відкриється {paymentMonthLabel(plan.month)}.
      Дані за {paymentMonthLabel(plan.state.month)} залишаться без змін.</p>}
    {!!added.length && <details><summary>Нові люди · {added.length}</summary>
      <ul>{added.map((name) => <li key={name}>{name}</li>)}</ul></details>}
    {!!renamed.length && <details open><summary>Уточнені ПІБ · {renamed.length}</summary>
      <ul>{renamed.map((text) => <li key={text}>{text}</li>)}</ul></details>}
    {!!skipped.length && <details className="sp-warn" open><summary>Пропущено рядків · {skipped.length}</summary>
      <ul>{skipped.map((text, i) => <li key={i}>{text}</li>)}</ul></details>}
    {!!protectedDays && <p>Захищено днів · {protectedDays}. Ручні позначки, стягнення, дні з АЛКО чи СЗЧ та дні поза штатом залишаться без змін.</p>}
    {!!conflicts.length && <>
      <p>Для заміни позначте потрібні дні. Решта клітинок зі збігом дат збережуть поточне значення.</p>
      <label className="sp-check"><input type="checkbox" checked={selected.size === conflicts.length}
        onChange={(e) => setSelected(e.target.checked ? new Set(conflicts.keys()) : new Set())} />
        Замінити всі розбіжності · {conflicts.length}</label>
      <div className="sp-table-changes">{conflicts.slice(page * limit, (page + 1) * limit).map((diff, i) => {
        const index = page * limit + i;
        return <label key={index} className="sp-file"><input type="checkbox" checked={selected.has(index)} onChange={() => toggle(index)} />
          <span className="sp-file-info">{diff.name}<small>{displayCrewDate(diff.date)}</small></span>
          <span>{diff.currentUnit && diff.currentUnit + " · "}{payChoiceLabel(diff.current)} → {diff.incomingUnit && diff.incomingUnit + " · "}{payChoiceLabel(diff.incoming)}</span></label>;
      })}</div>
      {pages > 1 && <div className="sp-check">
        <button className="bcs-data-button" type="button" disabled={!page} onClick={() => setPage(page - 1)}>Назад</button>
        {page + 1} / {pages}
        <button className="bcs-data-button" type="button" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Далі</button>
      </div>}
    </>}
    {!changes && !conflicts.length && <p>Нових даних для імпорту немає.</p>}
    <p>Порожні дні з файлу нічого не стирають. Податкові номери й підстави з БЧС та ПБД збережуться.</p>
  </EditorDialog>;
}
