import { useDeferredValue, useMemo, useState } from "react";
import { displayCrewDate } from "./crewRegister";
import CustomSelect from "./CustomSelect";
import { EditorDialog } from "./EditorDialog";
import { paymentMonthLabel } from "./paymentsModel";
import { payChoiceLabel } from "./summaryPayModel";
import { preparePayTable, retargetPayTable, type PayTablePlan } from "./summaryPayTable";

export function SummaryPayExportDialog({ month, count, onClose, onExport }: {
  month: string; count: number; onClose: () => void; onExport: (version: 1 | 2) => void;
}) {
  const [cards, setCards] = useState(true);
  return <EditorDialog title={"Експорт виплат · " + paymentMonthLabel(month)} className="sp-dialog" onClose={onClose}
    submitLabel="Зберегти JSON" onSubmit={(event) => { event.preventDefault(); onExport(cards ? 2 : 1); }}>
    <p>До файлу увійдуть усі підрозділи за місяць. Осіб · {count}.</p>
    <label className="sp-check"><input type="checkbox" checked={cards} onChange={(e) => setCards(e.target.checked)} />
      Додати повні картки для іншого Зведення БЧС</label>
    <p className="sp-callout">{cards
      ? "Разом із виплатами передаються дати перебування у штаті, підрозділи за періодами, ручні рішення, підпорядкування, ІПН і дані про стягнення та накази."
      : "Буде збережено попередній формат із ПІБ, званням, посадою, підрозділами та денними позначками без ІПН і наказів. За дні стягнення передається «Без виплати»."}</p>
    <p className="sp-warn">JSON містить персональні дані й не зашифрований. Передавайте його лише захищеним каналом.</p>
  </EditorDialog>;
}

export function SummaryPayTableDialog({ fileName, plan: original, onClose, onApply, remaining = 0, onSkip }: {
  remaining?: number; onSkip?: () => void;
  fileName: string; plan: PayTablePlan; onClose: () => void;
  onApply: (selected: ReadonlySet<number>, plan: PayTablePlan) => void;
}) {
  const [marksOnly, setMarksOnly] = useState(false);
  const excel = !original.shared && original.excel;
  const units = useMemo(() => excel ? [...new Set([...excel.units, original.unitName].filter(Boolean))] : [],
    [excel, original.unitName]);
  const [custom, setCustom] = useState(!units.length);
  const [unit, setUnit] = useState(original.unitName);
  const target = useDeferredValue(unit.trim());
  const plan = useMemo(() => {
    if (marksOnly && original.full) return preparePayTable(original.state, original.full.table, undefined, true);
    if (excel && target !== original.unitName) return retargetPayTable(original, target);
    return original;
  }, [original, marksOnly, excel, target]);
  const [selected, setSelected] = useState(new Set<number>());
  const [page, setPage] = useState(0);
  const { full, outside, added, renamed, conflicts, skipped, identical, filled, protectedDays, updated } = plan;
  const limit = 50;
  const pages = Math.ceil(conflicts.length / limit);
  const unitConflicts = !plan.shared && conflicts.some((diff) => diff.currentUnit && diff.incomingUnit);
  const changes = !!(filled || updated || plan.matched || selected.size);
  const needsUnit = excel && (!plan.unitName || unit.trim() !== target);
  const canApply = !needsUnit && (changes || unitConflicts);
  function changeUnit(value: string) {
    setUnit(value);
    setSelected(new Set());
    setPage(0);
  }
  const choose = (index: number, incoming: boolean) => {
    const values = new Set(selected);
    if (incoming) values.add(index);
    else values.delete(index);
    setSelected(values);
  };
  return <EditorDialog title={"Імпорт виплат · " + paymentMonthLabel(plan.month)} className="sp-dialog" onClose={onClose}
    secondaryActions={remaining > 0 && onSkip && <button type="button" className="bcs-data-button" onClick={onSkip}>Пропустити цю таблицю</button>}
    closeOnBackdrop={false} submitLabel={unitConflicts && !changes ? "Підтвердити вибір" : "Імпортувати"} submitDisabled={!canApply}
    onSubmit={(event) => { event.preventDefault(); if (canApply) onApply(selected, plan); }}>
    <div className="sp-callout">
      <strong>{fileName}</strong>
      <p>{original.full ? "Зведення БЧС · повні картки та виплати" : plan.shared
        ? "Зведення БЧС · таблиця без повних карток" : "Редактор · виплати в межах ваших дат перебування у штаті"}</p>
      {remaining > 0 && <p>Наступних таблиць · {remaining}. «Скасувати» завершує перегляд усієї черги.</p>}
      {excel && <>
        <div className="bcs-data-field">
          <span>Підрозділ для всіх людей з Excel</span>
          {!!units.length && <CustomSelect portal ariaLabel="Підрозділ для імпорту виплат"
            placeholder="Оберіть підрозділ" value={custom ? "new" : unit ? String(units.indexOf(unit)) : ""}
            options={[...units.map((label, i) => ({ label, value: String(i) })), { value: "new", label: "Інший підрозділ…" }]}
            onChange={(key) => {
              setCustom(key === "new");
              changeUnit(key === "new" ? "" : units[Number(key)]);
            }} />}
          {custom && <input type="text" aria-label="Назва підрозділу для імпорту виплат" maxLength={200}
            value={unit} onChange={(e) => changeUnit(e.target.value)} placeholder="Введіть назву роти або іншого підрозділу" />}
        </div>
        {excel.table.unitName.trim() && <p>У файлі · {excel.table.unitName.trim()}</p>}
        {!plan.unitName ? <p className="sp-warn">Оберіть або введіть підрозділ. Назви екіпажів у рядках не визначають роту.</p>
          : <p>Виплати буде додано до «{plan.unitName}».</p>}
      </>}
      {updated > added.length && <p>Карток до оновлення · {updated - added.length}</p>}
      <p>Нових людей · {added.length}{!full && <> · Порожніх клітинок до заповнення · {filled}</>}</p>
      {!full && <p>Збігів · {identical} · Обрано замін · {selected.size}</p>}
    </div>
    {original.full && <label className="sp-check"><input type="checkbox" checked={!marksOnly} onChange={(e) => {
      setMarksOnly(!e.target.checked); setSelected(new Set()); setPage(0);
    }} />Перенести повні картки та виплати за місяць</label>}
    {full && <>
      <p className="sp-warn">Для людей із файлу буде замінено періоди у штаті, підрозділи, позначки за днями, ручні рішення,
        підпорядкування й стягнення за цей місяць. Порожні дні замінять попередні ручні та імпортовані позначки.
        Відсутні ІПН буде доповнено. Щоб додати лише позначки, зніміть прапорець.</p>
      {!!updated && <details><summary>Періоди у штаті та кількість днів із позначками · {updated}</summary>
        <ul>{full.changes.map(({ name, periods, count }) => <li key={name}>{name} · {periods?.length
          ? periods.map((p) => p.through ? displayCrewDate(p.from) + " – " + displayCrewDate(p.through) : "з " + displayCrewDate(p.from)).join(", ")
          : "поза штатом"} · днів із позначками {count}</li>)}</ul>
      </details>}
    </>}
    {plan.month !== plan.state.month && <p className="sp-warn">Після підтвердження відкриється {paymentMonthLabel(plan.month)}.
      Дані за {paymentMonthLabel(plan.state.month)} залишаться без змін.</p>}
    {!!added.length && <details><summary>Нові люди · {added.length}</summary>
      <ul>{added.map((name) => <li key={name}>{name}</li>)}</ul></details>}
    {!!renamed.length && <details open><summary>Уточнені ПІБ · {renamed.length}</summary>
      <ul>{renamed.map((text) => <li key={text}>{text}</li>)}</ul></details>}
    {!!skipped.length && <details className="sp-warn" open><summary>Пропущено рядків · {skipped.length}</summary>
      <ul>{skipped.map((text, i) => <li key={i}>{text}</li>)}</ul></details>}
    {!!outside.length && <details className="sp-warn"><summary>Пропущено днів поза штатом · {outside.length}</summary>
      <ul>{outside.slice(0, 100).map(({ name, date }) => <li key={name + date}>{name} · {displayCrewDate(date)}</li>)}</ul>
      {outside.length > 100 && <p>Показано перші 100 пропущених днів.</p>}
    </details>}
    {!!protectedDays && <p>Захищено днів · {protectedDays}. Ручні позначки, стягнення, дні з АЛКО чи СЗЧ та дні поза штатом залишаться без змін.</p>}
    {!!conflicts.length && <>
      {unitConflicts ? <>
        <p className="sp-warn">Два підрозділи поставили позначки за один день. Виберіть, якому підрозділу зарахувати кожен спірний день.
          Його буде враховано лише один раз.</p>
        <div className="sp-check sp-unit-bulk">
          Для всіх розбіжностей · {conflicts.length}
          <button type="button" className="bcs-data-button" onClick={() => setSelected(new Set())}>Залишити поточні</button>
          <button type="button" className="bcs-data-button" onClick={() => setSelected(new Set(conflicts.keys()))}>Взяти з файлу</button>
        </div>
      </> : <>
        <p>Для заміни позначте потрібні дні. Решта клітинок зі збігом дат збережуть поточне значення.</p>
        <label className="sp-check"><input type="checkbox" checked={selected.size === conflicts.length}
          onChange={(e) => setSelected(e.target.checked ? new Set(conflicts.keys()) : new Set())} />
          Замінити всі розбіжності · {conflicts.length}</label>
      </>}
      <div className="sp-table-changes">{conflicts.slice(page * limit, (page + 1) * limit).map((diff, i) => {
        const index = page * limit + i;
        if (unitConflicts && diff.currentUnit && diff.incomingUnit) {
          const date = displayCrewDate(diff.date);
          return <div key={index} className="sp-file sp-unit-choice" role="radiogroup" aria-label={diff.name + " · " + date}>
            <span className="sp-file-info">{diff.name}<small>{date}</small></span>
            <label><input type="radio" name={"unit-" + index} checked={!selected.has(index)} onChange={() => choose(index, false)} />
              <span><small>Поточні дані</small>{diff.currentUnit} · {payChoiceLabel(diff.current)}</span></label>
            <label><input type="radio" name={"unit-" + index} checked={selected.has(index)} onChange={() => choose(index, true)} />
              <span><small>З файлу</small>{diff.incomingUnit} · {payChoiceLabel(diff.incoming)}</span></label>
          </div>;
        }
        return <label key={index} className="sp-file"><input type="checkbox" checked={selected.has(index)} onChange={(e) => choose(index, e.target.checked)} />
          <span className="sp-file-info">{diff.name}<small>{displayCrewDate(diff.date)}</small></span>
          <span>{diff.currentUnit && diff.currentUnit + " · "}{payChoiceLabel(diff.current)} → {diff.incomingUnit && diff.incomingUnit + " · "}{payChoiceLabel(diff.incoming)}</span></label>;
      })}</div>
      {pages > 1 && <div className="sp-check">
        <button className="bcs-data-button" type="button" disabled={!page} onClick={() => setPage(page - 1)}>Назад</button>
        {page + 1} / {pages}
        <button className="bcs-data-button" type="button" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Далі</button>
      </div>}
    </>}
    {!needsUnit && !changes && !conflicts.length && <p>Нових даних для імпорту немає.</p>}
    {!full && <p>Порожні дні з файлу нічого не стирають. Ваші періоди у штаті й реквізити для рапорту збережуться.</p>}
    <p>Вихідні БЧС та ПБД залишаться без змін.</p>
  </EditorDialog>;
}
