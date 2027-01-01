import { useState } from "react";
import { ArrowUpDown, ListChecks } from "lucide-react";
import { EditorDialog } from "./EditorDialog";
import CustomSelect from "./CustomSelect";
import type { BattalionOverview } from "./battalion";
import type { BcsEditorData } from "./bcsEditorData";
import BattalionOrderDialog from "./BattalionOrderDialog";
import "./battalion.css";

type Props = {
  value: string;
  overview: BattalionOverview;
  data: BcsEditorData;
  onReorder: (next: BcsEditorData, unitId: string) => void;
  select: (id: string) => void;
  change: (id: string, patch: { enabled: boolean }) => void;
  onInclude: (enabled: ReadonlySet<string>) => void;
  showAll?: boolean;
  onShowAll?: (show: boolean) => void;
};

export default function BattalionControls({ value, overview, data, onReorder, select, change, onInclude, showAll, onShowAll }: Props) {
  const [reordering, setReordering] = useState(false);
  const [editing, setEditing] = useState<Set<string> | null>(null);
  const group = overview.groups.find(({ id }) => id === value) ?? overview.groups[0];
  const options = overview.groups.map(({ id, name, enabled, count }) => ({
    value: id,
    label: `${name} · ${enabled ? count + " ос." : "вимкнено"}`,
  }));
  return <section className="battalion-controls" aria-label="Склад батальйону">
    <div className="battalion-picker"><span>Основний підрозділ</span>
      <CustomSelect portal ariaLabel="Основний підрозділ" value={group.id} options={options} onChange={select} />
    </div>
    <label className="battalion-check"><input aria-label="Включити до БЧС" type="checkbox" checked={group.enabled}
      onChange={(event) => change(group.id, { enabled: event.target.checked })} />Включити до БЧС</label>
    <div className="battalion-stats" aria-live="polite">
      <strong>У БЧС · {overview.includedCount} з {overview.groups.length} · {overview.personnel} ос.</strong>
      <span>{!group.enabled ? "Вимкнено. Картки збережені в Даних." : !group.included ? "Порожні підрозділи пропускаються." : "Штат вказується для всього батальйону."}</span>
    </div>
    <div className="battalion-actions">
      <button className="bcs-data-button" type="button" onClick={() => setReordering(true)}>
        <ArrowUpDown size={16} />Змінити порядок</button>
      {onShowAll && <button type="button" className="bcs-data-button" aria-pressed={!!showAll}
        onClick={() => onShowAll(!showAll)}>{showAll ? "До підрозділу" : "Весь БЧС"}</button>}
      <button type="button" className="bcs-data-button" onClick={() => setEditing(new Set(overview.groups.filter((item) => item.enabled).map((item) => item.id)))}>
        <ListChecks size={17} />Склад БЧС</button>
    </div>
    {reordering && <BattalionOrderDialog data={data} initialUnit={group.id} onCancel={() => setReordering(false)}
      onSave={(next, unitId) => { onReorder(next, unitId); setReordering(false); }} />}
    {editing && <EditorDialog title="Основні підрозділи батальйону" onClose={() => setEditing(null)}
      onSubmit={(event) => {
        event.preventDefault();
        if (overview.groups.some((item) => item.enabled !== editing.has(item.id))) onInclude(editing);
        setEditing(null);
      }}>
      <p className="battalion-help">Залиште позначки біля підрозділів, за які ви ведете БЧС. Порожні підрозділи пропускаються. Вимкнення зберігає всіх людей у довіднику.</p>
      <div className="battalion-checklist">{overview.groups.map((item) => (
        <label key={item.id}><input type="checkbox" checked={editing.has(item.id)}
          onChange={(event) => {
            const next = new Set(editing);
            if (event.target.checked) next.add(item.id); else next.delete(item.id);
            setEditing(next);
          }} />
          <span>{item.name}</span><small>{item.count} ос.</small>
        </label>
      ))}</div>
    </EditorDialog>}
  </section>;
}
