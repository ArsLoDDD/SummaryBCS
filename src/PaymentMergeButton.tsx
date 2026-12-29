import { useMemo, useState } from "react";
import { Users } from "lucide-react";
import { EditorDialog } from "./EditorDialog";
import type { BcsEditorData } from "./bcsEditorData";
import { paymentName } from "./paymentAliases";
import { mergePaymentDuplicates, relatedPaymentRows } from "./paymentNames";
import { paymentMonthLabel, type PaymentPerson, type PaymentsWorkspaceState } from "./paymentsModel";

interface Props {
  state: PaymentsWorkspaceState;
  roster?: BcsEditorData;
  disabled: boolean;
  onMerge: (keepId: string, oldId: string) => void;
}

function candidates(people: PaymentPerson[]) {
  const keys = new Map<string, number>();
  const names = new Map<string, number>();
  for (const row of people) {
    if (row.sourceKey) keys.set(row.sourceKey, (keys.get(row.sourceKey) ?? 0) + 1);
    const name = paymentName(row.fullName);
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return people.filter((row) => row.fullName.trim() && ((keys.get(row.sourceKey) ?? 0) > 1 || (names.get(paymentName(row.fullName)) ?? 0) > 1));
}

export default function PaymentMergeButton({ state, roster, disabled, onMerge }: Props) {
  const month = state.months[state.selectedMonth];
  const rows = useMemo(() => candidates(month.people), [month.people]);
  const [pair, setPair] = useState<{ keep: string; old: string }>();
  if (!rows.length) return null;
  const keep = rows.find((person) => person.id === pair?.keep);
  const others = keep ? rows.filter((person) => relatedPaymentRows(keep, person)) : [];
  const old = others.find((person) => person.id === pair?.old);
  let issue = "";
  if (keep && old) {
    try { mergePaymentDuplicates(state, keep.id, old.id, roster); }
    catch (error) { issue = error instanceof Error ? error.message : "Не вдалося звірити дані."; }
  }
  const option = (person: PaymentPerson) => <option key={person.id} value={person.id}>
    {[person.fullName, person.unitName, person.position, person.rank, "ручних днів — " + (Object.keys(person.days).length + Object.keys(person.dayMarkers ?? {}).length)].filter(Boolean).join(" · ")}
  </option>;
  return <>
    <button type="button" className="crew-button" disabled={disabled} onClick={() => setPair({ keep: "", old: "" })}>
      <Users size={16}/>Звірити дублікати
    </button>
    {pair && <EditorDialog title={"Об’єднати рядки за " + paymentMonthLabel(month.month) + "?"} submitLabel="Об’єднати рядки"
      onClose={() => setPair(undefined)} submitDisabled={disabled || !keep || !old || !!issue}
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || !keep || !old || issue) return;
        onMerge(keep.id, old.id);
        setPair(undefined);
      }}>
      <p className="payments-field-help">Однакове місце в БЧС або однакове ПІБ можуть належати різним людям. Об’єднуйте рядки лише після перевірки, що це одна особа.</p>
      <label className="bcs-data-field">Залишити актуальну картку
        <select value={pair.keep} onChange={(event) => setPair({ keep: event.target.value, old: "" })}>
          <option value="">Оберіть актуальне ПІБ</option>{rows.map(option)}
        </select>
      </label>
      <label className="bcs-data-field">Перенести дані з попереднього рядка
        <select value={pair.old} disabled={!keep} onChange={(event) => setPair({ ...pair, old: event.target.value })}>
          <option value="">Оберіть попереднє ПІБ</option>{others.map(option)}
        </select>
      </label>
      {issue ? <p role="alert">{issue}</p> : keep && old && <p className="payments-field-help">
        Виплати та позначки перейдуть до картки «{keep.fullName}». Рядок «{old.fullName}» буде прибрано з цього місяця. Залишиться категорія актуальної картки.
        {(!old.includedInReport || !keep.includedInReport) && " Особу не включено до рапорту."}
        {(old.discipline || keep.discipline) && " Збережеться позначка " + (keep.discipline || old.discipline) + "."}
      </p>}
    </EditorDialog>}
  </>;
}
