import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import CustomSelect from "./CustomSelect";
import { EditorDialog } from "./EditorDialog";
import { PayRemoveRowDialog } from "./SummaryPayFiles";
import { displayCrewDate } from "./crewRegister";
import { paymentDays, paymentMonthLabel } from "./paymentsModel";
import { payChoiceLabel } from "./summaryPayModel";
import { buildPayPeriods, payInService, payUnitOnDate, sanctionCovers, validatePayProfile } from "./summaryPayPeriods";
import { reportPersonForMonth, type PayReportPerson } from "./summaryPayPerson";
import type { PayPeriod, PayProfile, PayRow, PayUnitPeriod } from "./summaryPayTypes";
import "./summaryPayCard.css";

interface Props {
  row: PayRow;
  profile?: PayProfile;
  monthly?: boolean;
  reportPerson?: PayReportPerson;
  defaultStart: string;
  units: string[];
  /** The unit of the clicked row or day. Report links have no row context. */
  rowUnit?: string;
  onRemove?: (unit: string) => void;
  onSave: (profile: PayProfile, reportPerson: PayReportPerson) => void;
  onClose: () => void;
}

type UnitDraft = PayUnitPeriod & { manual?: boolean };

function readProfile(periods: PayPeriod[], groups: UnitDraft[]) {
  try {
    return { value: validatePayProfile({
      ...(periods.length ? { periods } : {}),
      ...(groups.length ? { units: groups.map(({ from, through, unit }) => ({ from, through, unit })) } : {}),
    }) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Перевірте дати та назви підрозділів." };
  }
}

function Dates({ entry, label, change }: {
  entry: PayPeriod;
  label: string;
  change: (patch: Partial<PayPeriod>) => void;
}) {
  return <>
    <label className="bcs-data-field"><span>З</span>
      <input aria-label={label + ", з"} type="date" required min="2000-01-01" max="2200-12-31"
        value={entry.from} onChange={(e) => change({ from: e.target.value })} />
    </label>
    <label className="bcs-data-field"><span>До включно</span>
      <input aria-label={label + ", до включно"} type="date" min={entry.from || "2000-01-01"} max="2200-12-31"
        value={entry.through ?? ""} onChange={(e) => change({ through: e.target.value || undefined })} />
    </label>
  </>;
}

function Remove({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" className="bcs-data-icon-button bcs-data-delete" aria-label={label}
    title={label} onClick={onClick}><Trash2 size={16} /></button>;
}

function activeDays(row: PayRow, draft: PayProfile, defaultStart: string) {
  return row.cells.flatMap((cell) => {
    if (cell.removed || !payInService(draft, defaultStart, cell.date) || (cell.outsideTable && !draft.periods?.length)) return [];
    const choice = cell.manual ?? cell.imported ?? (cell.tableBlank ? undefined : cell.automatic ?? cell.choice);
    const unit = payUnitOnDate(draft, cell.date) ?? cell.autoUnit ?? cell.bcs?.unit ?? cell.unit;
    return [{ date: cell.date, unit, choice }];
  });
}

function MonthReview({ active, month }: { active: ReturnType<typeof activeDays>; month: string }) {
  const days = active.flatMap(({ date, unit, choice }) => choice ? [{ date, unit, choice }] : []);
  const periods = buildPayPeriods(days);
  return <details className="summary-pay-review">
    <summary>Звірка періодів{month && " · " + paymentMonthLabel(month)} · Днів із позначкою {days.length}</summary>
    {periods.length ? <ul>{periods.map(({ from, through, unit, choice }) => <li key={from}>
      <span>{displayCrewDate(from)}{from !== through && " – " + displayCrewDate(through)}</span>
      <span>{unit || "Уточніть підрозділ"}</span>
      <strong>{payChoiceLabel(choice)}</strong>
    </li>)}</ul> : <p>За цей місяць у вибраних періодах немає позначок.</p>}
  </details>;
}

export function SummaryPayCard({ row, profile, monthly, reportPerson, defaultStart, units, rowUnit, onRemove, onSave, onClose }: Props) {
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  // Keep inherited dates implicit. Saving a unit change must not freeze today's
  // shared start date on a person who has no individual staffing periods.
  const [periods, setPeriods] = useState<PayPeriod[]>(() => profile?.periods ?? []);
  const [groups, setGroups] = useState<UnitDraft[]>(() => profile?.units ?? []);
  const month = row.cells[0]?.date.slice(0, 7) ?? "";
  const calendar = month ? paymentDays(month) : [];
  const first = calendar[0] ?? "";
  const last = calendar.at(-1) ?? "";
  const saved = reportPerson?.sanctions?.[month];
  const [taxId, setTaxId] = useState(reportPerson?.taxId ?? "");
  const [attached, setAttached] = useState(reportPerson?.attachedMonths?.includes(month) ?? false);
  const [sanction, setSanction] = useState(Boolean(saved));
  const [from, setFrom] = useState(saved?.from ?? first);
  const [through, setThrough] = useState(saved?.through ?? last);
  const [order, setOrder] = useState(saved?.order ?? "");
  const [reportUnit, setReportUnit] = useState(saved?.unit);
  const [confirmed, setConfirmed] = useState(false);
  const inactiveMonth = monthly && profile?.periods?.length === 0 && !periods.length;
  const visible = inactiveMonth ? [] : periods.length ? periods : [{ from: defaultStart }];
  const checked = readProfile(periods, groups);
  const active = checked.value && !inactiveMonth ? activeDays(row, checked.value, defaultStart) : [];
  const validDates = calendar.includes(from) && calendar.includes(through) && from <= through;
  const affected = validDates ? active.filter((day) => sanctionCovers({ from, through }, day.date)) : [];
  const activeUnits = affected.map((day) => day.unit).filter(Boolean);
  const reporting = reportUnit ?? activeUnits.at(-1) ?? "";
  const validUnit = activeUnits.includes(reporting);
  const needsConfirmation = sanction && (!saved || from !== (saved.from ?? first) || through !== (saved.through ?? last));
  const incomplete = sanction && (!validUnit || !order.trim() || (needsConfirmation && !confirmed));
  let report: PayReportPerson | undefined;
  let reportError = "";
  try {
    if (!incomplete) {
      const dates = from === first && through === last ? {} : { from, through };
      report = reportPersonForMonth(reportPerson, month, taxId, sanction ? { order, unit: reporting, ...dates } : undefined, attached);
    }
  } catch (error) {
    reportError = error instanceof Error ? error.message : "Перевірте дані для рапорту.";
  }
  const options = Array.from(new Set(units.filter((name) => name.trim()))).map((label, i) => ({ label, value: String(i) }));
  const shared = defaultStart ? "Спільна дата · " + displayCrewDate(defaultStart) : "Спільну дату не вказано";
  function updateUnit(index: number, patch: Partial<UnitDraft>) {
    setGroups((items) => items.map((item, i) => i === index ? { ...item, ...patch } : item));
  }
  if (confirmRemoval && onRemove) return <PayRemoveRowDialog row={row} unit={rowUnit} month={month}
    onClose={() => setConfirmRemoval(false)} onConfirm={onRemove} />;
  return <EditorDialog className="summary-pay-card" title={row.fullName} onClose={onClose}
    secondaryActions={onRemove && <button type="button" className="bcs-data-button bcs-data-delete summary-pay-remove"
      onClick={() => setConfirmRemoval(true)}>Видалити рядок</button>}
    closeOnBackdrop={false} submitDisabled={!checked.value || !report} onSubmit={(e) => {
      e.preventDefault();
      if (checked.value && report) onSave(inactiveMonth ? { ...checked.value, periods: [] } : checked.value, report);
    }}>
    <div className="summary-pay-bio">
      <strong>{[row.rank, rowUnit === "" ? "Підрозділ не вказано" : rowUnit ?? row.unit].filter(Boolean).join(" · ")}</strong>
      {row.firstSeen && <span>Перша згадка в БЧС · {displayCrewDate(row.firstSeen)}
        {row.lastSeen && row.lastSeen !== row.firstSeen && " · Остання " + displayCrewDate(row.lastSeen)}</span>}
    </div>
    <section>
      <header><h4>Перебування у штаті</h4>
        {periods.length ? <button type="button" className="bcs-data-button" onClick={() => setPeriods([])}>
          Повернути спільну дату</button> : <span>{inactiveMonth ? "Поза штатом увесь місяць" : shared}</span>}
      </header>
      {monthly && <p>Картка зі Зведення БЧС. Ці періоди діють лише за {paymentMonthLabel(month)}.</p>}
      <p>За межами цих дат клітинки заблоковані. Якщо період триває, залиште кінцеву дату порожньою.</p>
      {visible.map((entry, index) => <div className="summary-pay-dates" key={index}>
        <Dates entry={entry} label={"Період у штаті " + (index + 1)}
          change={(patch) => setPeriods(visible.map((item, i) => index === i ? { ...item, ...patch } : item))} />
        {periods.length > 1 && <Remove label={"Видалити період у штаті " + (index + 1)}
          onClick={() => setPeriods(periods.filter((_, i) => index !== i))} />}
      </div>)}
      {visible.length === 1 && <div className="summary-pay-suggest">
        {row.firstSeen && visible[0].from !== row.firstSeen && <button type="button" className="bcs-data-button"
          onClick={() => setPeriods([{ ...visible[0], from: row.firstSeen }])}>
          З першої згадки · {displayCrewDate(row.firstSeen)}</button>}
        {row.lastSeen && visible[0].through !== row.lastSeen && <button type="button" className="bcs-data-button"
          onClick={() => setPeriods([{ ...visible[0], through: row.lastSeen }])}>
          До останньої згадки · {displayCrewDate(row.lastSeen)}</button>}
      </div>}
      <button type="button" className="bcs-data-button" onClick={() => setPeriods([...visible, { from: "" }])}>
        <Plus size={15} />Додати період у штаті</button>
    </section>
    <section>
      <header><h4>Підрозділ за днями</h4></header>
      <p>{monthly ? "Підрозділ за кожен день перенесено з таблиці Зведення." : "Підрозділ береться з БЧС."} Вкажіть його вручну лише за дні, коли облік веде інший підрозділ або даних бракує.</p>
      {groups.map((entry, index) => {
        const selected = options.find(({ label }) => label === entry.unit);
        const manual = entry.manual || !options.length || (!!entry.unit && !selected);
        return <div className="summary-pay-dates summary-pay-unit-dates" key={index}>
          <div className="bcs-data-field">
            <span>Підрозділ</span>
            {!!options.length && <CustomSelect portal ariaLabel={"Підрозділ за період " + (index + 1)}
              options={[...options, { value: "manual", label: "Вписати вручну" }]}
              value={manual ? "manual" : selected?.value ?? ""}
              onChange={(value) => updateUnit(index, value === "manual"
                ? { manual: true, unit: manual ? entry.unit : "" }
                : { manual: false, unit: options[Number(value)].label })} />}
            {manual && <input aria-label={"Назва підрозділу за період " + (index + 1)} required placeholder="Назва підрозділу"
              value={entry.unit} onChange={(e) => updateUnit(index, { manual: true, unit: e.target.value })} />}
          </div>
          <Dates entry={entry} label={"Період у підрозділі " + (index + 1)} change={(patch) => updateUnit(index, patch)} />
          <Remove label={"Видалити період у підрозділі " + (index + 1)}
            onClick={() => setGroups(groups.filter((_, i) => i !== index))} />
        </div>;
      })}
      <button type="button" className="bcs-data-button" onClick={() => setGroups([...groups, { unit: "", from: "" }])}>
        <Plus size={15} />Додати підрозділ на період</button>
    </section>
    {checked.error && <p role="alert">{checked.error}</p>}
    <section>
      <header><h4>Рапорт на ДВ</h4>{month && <span>{paymentMonthLabel(month)}</span>}</header>
      <div className="summary-pay-report-fields">
        <label className="bcs-data-field"><span>ІПН</span>
          <input type="text" aria-label="ІПН для рапорту" autoComplete="off" maxLength={32767} value={taxId}
            onChange={(event) => setTaxId(event.target.value)} />
        </label>
        <label className="summary-pay-check">
          <input type="checkbox" checked={attached} onChange={(event) => setAttached(event.target.checked)} />
          Підпорядкований командиру · розділ III
        </label>
      </div>
      <p>Для підпорядкованих командиру дні на 100 000 грн за цей місяць друкуються в розділі III замість розділу I.</p>
      <label className="summary-pay-check">
        <input type="checkbox" aria-label="Стягнення з ненарахуванням" checked={sanction} onChange={(event) => {
          setSanction(event.target.checked);
          setConfirmed(false);
        }} />
        Стягнення з ненарахуванням
      </label>
      {sanction && <>
        <div className="summary-pay-dates">
          <label className="bcs-data-field"><span>Стягнення з</span>
            <input type="date" required aria-label="Стягнення з" min={first} max={last} value={from}
              onChange={(event) => { setFrom(event.target.value); setConfirmed(false); }} />
          </label>
          <label className="bcs-data-field"><span>До включно</span>
            <input type="date" required aria-label="Стягнення до включно" min={from || first} max={last} value={through}
              onChange={(event) => { setThrough(event.target.value); setConfirmed(false); }} />
          </label>
        </div>
        <div className="summary-pay-report-fields">
          <div className="bcs-data-field"><span>Подає стягнення</span>
            <CustomSelect portal ariaLabel="Підрозділ, який подає стягнення" value={validUnit ? reporting : ""}
              disabled={!activeUnits.length} options={[...new Set(activeUnits)].map((unit) => ({ label: unit, value: unit }))}
              onChange={setReportUnit} />
          </div>
          <label className="bcs-data-field"><span>Наказ</span>
            <input type="text" aria-label="Наказ про стягнення" required maxLength={32767} placeholder="Вид стягнення, номер і дата наказу"
              value={order} onChange={(event) => setOrder(event.target.value)} />
          </label>
        </div>
        {!validDates && <p role="alert">Вкажіть правильний період стягнення в межах місяця.</p>}
        {checked.value && validDates && !validUnit && <p role="alert">{activeUnits.length
          ? "Виберіть підрозділ з актуальних періодів обліку."
          : "У цьому періоді немає днів у підрозділі. Перевірте дати або зніміть стягнення."}</p>}
        <div className="summary-pay-sanction">
          <p>З рапортів на 30 000, 100 000 і 10 000 грн буде виключено лише дні в штаті за вибраний період,
            зокрема після переведення до іншого підрозділу.
            Денний облік збережеться. Щоб повернути виплати до рапорту, зніміть позначку стягнення.</p>
          {needsConfirmation && validDates && validUnit && <label className="summary-pay-check">
            <input type="checkbox" required checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            Підтверджую ненарахування за {displayCrewDate(from)}{through !== from && " – " + displayCrewDate(through)} · Днів у штаті {affected.length}
          </label>}
        </div>
      </>}
      {reportError && <p role="alert">{reportError}</p>}
    </section>
    {checked.value && <MonthReview active={active} month={month} />}
  </EditorDialog>;
}
