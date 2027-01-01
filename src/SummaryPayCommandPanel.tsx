import CustomSelect from "./CustomSelect";
import { chooseSigner, reportKey, type CommandGroup } from "./summaryPayCommand";
import type { PayReportSetup, PaySigner } from "./summaryPayTypes";

export type CommandEdit = { group: CommandGroup; signer?: PaySigner };
type Draft = PayReportSetup & { combined: string[] };

export function SummaryPayCommandPanel({ groups, setup, onEdit, onChange }: {
  groups: CommandGroup[];
  setup: Draft;
  onEdit: (edit: CommandEdit) => void;
  onChange: (setup: Draft, unit?: string) => void;
}) {
  const selected = new Set(setup.independent);
  function toggle(names: string[], enabled: boolean) {
    for (const name of names) {
      if (enabled) selected.add(name);
      else selected.delete(name);
    }
    onChange({ ...setup, independent: [...selected] });
  }
  return <>
    <p className="sp-command-help">За кожну групу подає вибраний підписант. За нього самого та за підрозділи без підписанта подає командир батальйону.</p>
    <div className="sp-command-list">
      {groups.map((group) => {
        const { key, members } = group;
        const current = setup.command?.[reportKey(key)];
        const directory = (setup.signers ?? []).filter((person) => person.unit === key);
        if (current && !directory.some((person) => person.id === current.id)) directory.push(current);
        directory.sort((a, b) => Number(a.kind === "acting") - Number(b.kind === "acting"));
        const regular = directory.filter((person) => person.kind === "commander");
        const label = key || "Батальйон";
        const linked = current?.personId && group.candidates.find((item) => item.id === current.personId);
        const included = members.filter((unit) => selected.has(unit));
        const all = included.length === members.length;
        return <div key={key} className="sp-command-group">
          <div className="sp-command-title">
            {key ? <label><input type="checkbox" checked={all}
              ref={(node) => { if (node) node.indeterminate = !all && !!included.length; }}
              onChange={(event) => toggle(members, event.target.checked)} />{label}</label> : <b>{label}</b>}
            <small>{current?.position || (key ? "Рапорт батальйону" : group.position)}</small>
          </div>
          <div className="sp-command-picker">
            <CustomSelect portal ariaLabel={"Підписант · " + label} value={current?.id ?? ""}
              options={[{ value: "", label: key ? "Подає командир батальйону" : "Оберіть підписанта" },
                ...directory.map((item) => ({ value: item.id, label: (item.kind === "acting" ? "ТВО · " : "") + item.fullName }))]}
              onChange={(value) => {
                const signer = directory.find((person) => person.id === value);
                onChange({ ...setup, ...chooseSigner(setup, key, signer) }, signer ? key : "");
              }} />
            {linked && linked.unavailable && <small className="sp-warn">За БЧС відсутній. Перевірте, хто подає рапорт.</small>}
            {key && current?.personId && !linked && <small className="sp-warn">Перевірте підрозділ підписанта в таблиці.</small>}
          </div>
          <div className="sp-command-actions">
            <button type="button" aria-label={"Створити підписанта · " + label} onClick={() => onEdit({ group })}>+ Створити</button>
            {current && <button type="button" aria-label={"Змінити підписанта · " + label}
              onClick={() => onEdit({ group, signer: current })}>Змінити</button>}
          </div>
          {key && current?.kind === "acting" && !!regular.length && <div className="sp-command-replaces">
            <span>Кого заміщає ТВО</span>
            <CustomSelect portal ariaLabel={"Кого заміщає ТВО · " + label} value={current.replaces?.id ?? ""}
              options={[{ value: "", label: "Посада вакантна" }, ...regular.map((person) => ({ value: person.id, label: person.fullName }))]}
              onChange={(id) => {
                const replaces = regular.find((person) => person.id === id);
                const command = { ...setup.command, [reportKey(key)]: { ...current, replaces } };
                onChange({ ...setup, command });
              }} />
            {current.replaces && <small>За обох подає командир батальйону</small>}
          </div>}
          {(!key || members.length > 1 || members[0] !== key) && !!members.length && <div className="sp-command-members">
            {members.map((unit) => <label key={unit}>
              <input type="checkbox" checked={selected.has(unit)} onChange={(e) => toggle([unit], e.target.checked)} />{unit}
            </label>)}
          </div>}
        </div>;
      })}
    </div>
  </>;
}
