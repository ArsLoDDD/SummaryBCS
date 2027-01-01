import { useId, useMemo, useState } from "react";
import { rosterNameKey } from "./rosterIdentity";
import type { CommandGroup } from "./summaryPayCommand";
import type { PayRow, PaySigner } from "./summaryPayTypes";
import "./summaryPaySignerForm.css";

interface Props {
  group: CommandGroup;
  rows: PayRow[];
  initial?: PaySigner;
  onSave: (signer: PaySigner) => void;
  onCancel: () => void;
}

function RosterSearch({ group, rows, onPick }: Pick<Props, "group" | "rows"> & {
  onPick: (row: PayRow, kind?: PaySigner["kind"]) => void;
}) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(8);
  const people = useMemo(() => {
    const local = new Map(group.candidates.map((candidate) => [candidate.id, candidate]));
    const collator = new Intl.Collator("uk");
    return rows.map((row) => {
      const candidate = local.get(row.id);
      const order = !candidate ? 4 : !candidate.kind ? 3 : candidate.unavailable ? 2 : candidate.kind === "acting" ? 1 : 0;
      return { row, candidate, order, search: rosterNameKey(row.fullName + " " + row.unit) };
    }).sort((a, b) => a.order - b.order || collator.compare(a.row.fullName, b.row.fullName));
  }, [group, rows]);
  const filter = rosterNameKey(query);
  const found = filter ? people.filter((person) => person.search.includes(filter)) : people;
  return <div className="sp-signer-search">
    <label className="bcs-data-field">
      <input autoFocus type="search" aria-label="Пошук за ПІБ або підрозділом" placeholder="Пошук за ПІБ або підрозділом"
        value={query} onChange={(e) => { setQuery(e.target.value); setLimit(8); }} />
    </label>
    <div className="sp-signer-list">
      {!found.length && <p role="status">Збігів немає. Можна ввести ПІБ вручну.</p>}
      {found.slice(0, limit).map(({ row, candidate }) => <button type="button" key={row.id}
        onClick={() => onPick(row, candidate?.kind)}>
        <b>{row.fullName}</b>
        <span>{[row.rank, row.unit, candidate?.kind === "acting" ? group.actingPosition : candidate?.kind && group.position,
          candidate?.unavailable && "Відсутній"].filter(Boolean).join(" · ")}</span>
      </button>)}
      {found.length > limit && <button type="button" onClick={() => setLimit(limit + 30)}>
        Показати ще · залишилося {found.length - limit}
      </button>}
    </div>
  </div>;
}

export function SummaryPaySignerForm({ group, rows, initial, onSave, onCancel }: Props) {
  const name = useId();
  const [search, setSearch] = useState(false);
  const [personId, setPersonId] = useState(initial?.personId);
  const [fullName, setFullName] = useState(initial?.fullName ?? "");
  const [rank, setRank] = useState(initial?.rank ?? "");
  const [kind, setKind] = useState<PaySigner["kind"]>(initial?.kind ?? "commander");
  const [positions, setPositions] = useState({
    commander: initial?.kind === "commander" ? initial.position : group.position,
    acting: initial?.kind === "acting" ? initial.position : group.actingPosition,
  });
  const linked = personId && rows.find((row) => row.id === personId);
  const stale = personId && (!linked || rosterNameKey(linked.fullName) !== rosterNameKey(fullName));
  const absent = personId && group.candidates.some((candidate) => candidate.id === personId && candidate.unavailable);
  const complete = [fullName, rank, positions[kind]].every((value) => value.trim());
  const ready = !search && !stale && complete;
  function save() {
    if (!ready) return;
    onSave({ id: initial?.id ?? crypto.randomUUID(), unit: group.key, kind, fullName: fullName.trim(),
      rank: rank.trim(), position: positions[kind].trim(), ...(personId && { personId }) });
  }
  return <section className="sp-signer-form" aria-labelledby={name} onKeyDown={(e) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault();
    if (e.key === "Escape" && !e.repeat) {
      e.preventDefault();
      if (search) setSearch(false);
      else onCancel();
    }
  }}>
    <div className="sp-signer-bar">
      <b id={name}>Хто підписує рапорт</b>
      <div role="radiogroup" aria-labelledby={name}>
        <label><input type="radio" name={name} checked={kind === "commander"} onChange={() => setKind("commander")} />
          {group.position.startsWith("Начальник") ? "Начальник" : "Командир"}</label>
        <label><input type="radio" name={name} checked={kind === "acting"} onChange={() => setKind("acting")} />ТВО</label>
      </div>
    </div>
    {(!!rows.length || personId) && <div className="sp-signer-bar">
      {!!rows.length && <button type="button" className="bcs-data-button" aria-expanded={search} onClick={() => setSearch(!search)}>
        {search ? "Закрити пошук" : personId ? "Змінити людину" : "Вибрати з таблиці виплат"}
      </button>}
      {personId && <button type="button" className="bcs-data-button" onClick={() => { setPersonId(undefined); setSearch(false); }}>
        Ввести вручну
      </button>}
      {linked && !stale && <span>У таблиці · {linked.unit}</span>}
    </div>}
    {search && <RosterSearch group={group} rows={rows} onPick={(row, role) => {
      setPersonId(row.id);
      setFullName(row.fullName);
      setRank(row.rank);
      if (role) setKind(role);
      setSearch(false);
    }} />}
    {stale ? <p className="sp-warn" role="alert">Запис у таблиці змінився або відсутній. Виберіть людину ще раз або введіть дані вручну.</p>
      : absent && <p className="sp-warn" role="status">У БЧС є позначка про відсутність. Перевірте, хто підписує рапорт.</p>}
    <div className="sp-signer-fields" onFocus={() => setSearch(false)}>
      <label className="bcs-data-field"><span>ПІБ, прізвище першим</span>
        <input aria-required="true" maxLength={32767} readOnly={!!personId} value={fullName} onChange={(e) => setFullName(e.target.value)} />
      </label>
      <label className="bcs-data-field"><span>Військове звання</span>
        <input aria-required="true" maxLength={32767} value={rank} onChange={(e) => setRank(e.target.value)} />
      </label>
      <label className="bcs-data-field"><span>Посада у підписі</span>
        <input aria-required="true" maxLength={32767} value={positions[kind]}
          onChange={(e) => setPositions({ ...positions, [kind]: e.target.value })} />
      </label>
    </div>
    <div className="sp-signer-bar sp-signer-actions">
      {!complete && !search && <span role="status">Заповніть ПІБ, звання та посаду.</span>}
      <button type="button" className="bcs-data-button" onClick={onCancel}>Скасувати</button>
      <button type="button" className="bcs-data-button bcs-data-button-primary" disabled={!ready} onClick={save}>
        {initial ? "Зберегти зміни" : "Створити підписанта"}
      </button>
    </div>
  </section>;
}
