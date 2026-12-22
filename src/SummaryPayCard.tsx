import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import CustomSelect from "./CustomSelect";
import { EditorDialog } from "./EditorDialog";
import { displayCrewDate } from "./crewRegister";
import { paymentMonthLabel } from "./paymentsModel";
import { payChoiceLabel } from "./summaryPayModel";
import { buildPayPeriods, payInService, payUnitOnDate, validatePayProfile } from "./summaryPayPeriods";
import type { PayPeriod, PayProfile, PayRow, PayUnitPeriod } from "./summaryPayTypes";
import "./summaryPayCard.css";

interface Props {
  row: PayRow;
  profile?: PayProfile;
  defaultStart: string;
  units: string[];
  onSave: (profile: PayProfile) => void;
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

function MonthReview({ row, draft, defaultStart }: { row: PayRow; draft: PayProfile; defaultStart: string }) {
  const days = row.cells.flatMap((cell) => {
    const choice = cell.manual ?? cell.automatic ?? cell.choice;
    if (!choice || !payInService(draft, defaultStart, cell.date)) return [];
    const unit = payUnitOnDate(draft, cell.date) ?? cell.autoUnit ?? cell.bcs?.unit ?? cell.unit;
    return [{ date: cell.date, unit, choice }];
  });
  const periods = buildPayPeriods(days);
  const month = row.cells[0]?.date.slice(0, 7);
  return <details className="summary-pay-review">
    <summary>Звірка періодів{month && " · " + paymentMonthLabel(month)} · Днів із позначкою {days.length}</summary>
    {periods.length ? <ul>{periods.map(({ from, through, unit, choice }) => <li key={from}>
      <span>{displayCrewDate(from)}{from !== through && " – " + displayCrewDate(through)}</span>
      <span>{unit || "Уточніть підрозділ"}</span>
      <strong>{payChoiceLabel(choice)}</strong>
    </li>)}</ul> : <p>За цей місяць у вибраних періодах немає позначок.</p>}
  </details>;
}

export function SummaryPayCard({ row, profile, defaultStart, units, onSave, onClose }: Props) {
  // Keep inherited dates implicit. Saving a unit change must not freeze today's
  // shared start date on a person who has no individual staffing periods.
  const [periods, setPeriods] = useState<PayPeriod[]>(() => profile?.periods ?? []);
  const [groups, setGroups] = useState<UnitDraft[]>(() => profile?.units ?? []);
  const visible = periods.length ? periods : [{ from: defaultStart }];
  const checked = readProfile(periods, groups);
  const options = Array.from(new Set(units.filter((name) => name.trim()))).map((label, i) => ({ label, value: String(i) }));
  const shared = defaultStart ? "Спільна дата · " + displayCrewDate(defaultStart) : "Спільну дату не вказано";
  function updateUnit(index: number, patch: Partial<UnitDraft>) {
    setGroups((items) => items.map((item, i) => i === index ? { ...item, ...patch } : item));
  }
  return <EditorDialog className="summary-pay-card" title={row.fullName} onClose={onClose}
    closeOnBackdrop={false} submitDisabled={!checked.value} onSubmit={(e) => {
      e.preventDefault();
      if (checked.value) onSave(checked.value);
    }}>
    <div className="summary-pay-bio">
      <strong>{[row.rank, row.unit].filter(Boolean).join(" · ")}</strong>
      {row.firstSeen && <span>Перша згадка в БЧС · {displayCrewDate(row.firstSeen)}
        {row.lastSeen && row.lastSeen !== row.firstSeen && " · Остання " + displayCrewDate(row.lastSeen)}</span>}
    </div>
    <section>
      <header><h4>Перебування у штаті</h4>
        {periods.length ? <button type="button" className="bcs-data-button" onClick={() => setPeriods([])}>
          Повернути спільну дату</button> : <span>{shared}</span>}
      </header>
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
      <p>Підрозділ береться з БЧС. Вкажіть його вручну лише за дні, коли облік веде інший підрозділ або даних бракує.</p>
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
    {checked.value && <MonthReview row={row} draft={checked.value} defaultStart={defaultStart} />}
  </EditorDialog>;
}
