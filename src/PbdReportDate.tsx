import { useState, type ReactNode } from "react";
import { validCrewDate } from "./crewRegister";
import { EditorDialog } from "./EditorDialog";
import { initialPbdDate, pbdDisplayDate, pbdPeriod, type PbdDay, type PbdWorkspaceState } from "./pbdModel";

/** Selecting a date here prepares a copy. Only the main calendar navigates between days. */
export function usePbdReportDate(workspace: PbdWorkspaceState, source: string, mode: "parameters" | "import") {
  const [selected, setSelected] = useState<string>();
  const [confirmed, setConfirmed] = useState<PbdDay>();
  const date = selected ?? source;
  const changed = date !== source;
  const valid = validCrewDate(date);
  const previous = valid && (changed || mode === "import") ? workspace.days[date] : undefined;
  const replace = !!previous && previous === confirmed;
  function select(next?: string) {
    setSelected(next);
    setConfirmed(undefined);
  }
  return { date, source, changed, valid, previous, replace, canSubmit: valid && (!previous || replace),
    select, confirm: (checked: boolean) => setConfirmed(checked ? previous : undefined) };
}

export function PbdReportDate({ choice, disabled }: {
  choice: ReturnType<typeof usePbdReportDate>; disabled: boolean;
}) {
  const { date, source, changed, previous, valid, replace, select, confirm } = choice;
  const period = valid ? pbdPeriod(date) : null;
  const display = pbdDisplayDate(date);
  return <div className="pbd-report-date">
    <div className="pbd-report-date-row">
      <label className="pbd-field"><span>Дата підсумкового донесення</span>
        <input type="date" min="2000-01-01" max="2200-12-31" required disabled={disabled}
          value={date} onChange={(event) => select(event.target.value)} />
      </label>
      <button type="button" className="crew-button" disabled={disabled} onClick={() => select(initialPbdDate())}>Сьогодні</button>
      {changed && <button type="button" className="crew-button" disabled={disabled} onClick={() => select()}>Повернути {pbdDisplayDate(source)}</button>}
    </div>
    {period ? <span>Звітний період з {pbdDisplayDate(period.startDate)} о {period.startTime} до {display} о {period.endTime}</span>
      : <span role="alert">Вкажіть дату від 2000 до 2200 року.</span>}
    {changed && valid && <span role="status">ПБД за {pbdDisplayDate(source)} залишиться без змін. У копії перевірте номер, події та дати в тексті.</span>}
    {previous && <label className="pbd-check pbd-import-warning">
      <input type="checkbox" checked={replace} disabled={disabled} onChange={(event) => confirm(event.target.checked)} />
      <span>Замінити наявну чернетку за {display}{previous.values.unit_short_name && " («" + previous.values.unit_short_name + "»)"} та її денний файл в архіві. Попередні правки за цю дату буде втрачено.</span>
    </label>}
  </div>;
}

export function PbdParametersDialog({ workspace, disabled, signerPending, onClose, onCopy, onSave, children }: {
  workspace: PbdWorkspaceState; disabled: boolean; signerPending: boolean; onClose: () => void;
  onSave: () => Promise<void>; onCopy: (date: string, replace: boolean) => Promise<void>; children: ReactNode;
}) {
  const choice = usePbdReportDate(workspace, workspace.selectedDate, "parameters");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const blocked = disabled || signerPending || busy;
  async function submit() {
    if (blocked || !choice.canSubmit) return;
    setBusy(true);
    setError("");
    try {
      if (choice.changed) await onCopy(choice.date, choice.replace);
      else await onSave();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  }
  const action = choice.previous ? "Замінити ПБД" : "Створити копію";
  return <EditorDialog title="Параметри ПБД" className="pbd-parameters-modal" showCancel={false}
    submitLabel={busy ? "Збереження…" : choice.changed ? action + (choice.valid ? " за " + pbdDisplayDate(choice.date) : "") : "Готово"}
    submitDisabled={blocked || !choice.canSubmit} destructive={choice.replace} closeOnBackdrop={!signerPending && !choice.changed}
    onClose={() => { if (!busy) onClose(); }} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    <PbdReportDate choice={choice} disabled={blocked} />
    {error && <p role="alert" className="pbd-import-warning">{error}</p>}
    <p className="pbd-dialog-help">{choice.changed
      ? "Після збереження відкриється копія з усіма розділами. Її реквізити можна буде змінити окремо."
      : "Для копії виберіть іншу дату. Зміни адресата, назв підрозділу й батальйону, АРМ та КСП запам’ятовуються для нових ПБД. Номер і разовий підписант діють лише в цьому документі."}</p>
    <fieldset className="pbd-parameter-fields" disabled={choice.changed || busy}>{children}</fieldset>
  </EditorDialog>;
}
