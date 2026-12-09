import CustomSelect from "./CustomSelect";
import { createPbdSectionFacts, type PbdFactBlock, type PbdFactState, type PbdSectionFacts } from "./pbdSectionFacts";
import type { PbdDay } from "./pbdModel";
import { UAV_TYPES } from "./structure";

const STATE_OPTIONS: ReadonlyArray<{ value: PbdFactState; label: string }> = [
  { value: "unknown", label: "Не зазначено" }, { value: "none", label: "Не було" }, { value: "yes", label: "Були — додати опис" },
];
const CONTROLLED = ["composition_changes", "completeness", "enemy_actions", "assault_actions", "flight_count"];
export function pbdFactFieldIsControlled(key: string): boolean { return CONTROLLED.includes(key); }

function LegacyText({ day, block, active }: { day: PbdDay; block: PbdFactBlock; active: boolean }) {
  const text = day.values[block]?.trim();
  return text && !active ? <details className="pbd-legacy-reference"><summary>Текст попередньої чернетки</summary><p>{text}</p><small>Збережено без змін. Після заповнення конструктора цей розділ формуватиметься з наведених нижче показників.</small></details> : null;
}
function Numeric({ label, value, percent, disabled, onChange }: { label: string; value: string; percent?: boolean; disabled: boolean; onChange: (value: string) => void }) {
  return <label className="pbd-field"><span>{label}{percent ? ", %" : ""}</span><input aria-label={label} inputMode={percent ? "decimal" : "numeric"} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} /></label>;
}

/** Only numbers and confirmed options; paragraphs are built by the report model. */
export default function PbdSectionFactsEditor({ section, day, uavTypes, disabled, onChange }: {
  section: "situation" | "actions"; day: PbdDay; uavTypes: string[]; disabled: boolean; onChange: (facts: PbdSectionFacts) => void;
}) {
  const facts = day.facts ?? createPbdSectionFacts();
  function update(block: PbdFactBlock, patch: Partial<PbdSectionFacts>) {
    onChange({ ...facts, ...patch, active: { ...facts.active, [block]: true } });
  }
  const knownTypes = [...new Set(uavTypes.map((type) => type.trim()).filter(Boolean))];
  const typeOptions = [...new Set([...knownTypes, ...(knownTypes.length > 1 ? [knownTypes.join(", ")] : []), ...UAV_TYPES, ...(facts.completeness.uavType ? [facts.completeness.uavType] : [])])];
  const setPercent = (key: keyof PbdSectionFacts["completeness"], value: string) => update("completeness", { completeness: { ...facts.completeness, uavType: facts.completeness.uavType || knownTypes.join(", "), [key]: value } });

  if (section === "situation") return <div className="pbd-facts-editor">
    <section className="pbd-fact-group"><h4>2.1. Зміни у складі та положенні</h4><LegacyText day={day} block="composition_changes" active={Boolean(facts.active.composition_changes)} />
      <label className="pbd-field"><span>Зміни за звітний період</span><CustomSelect portal ariaLabel="Зміни у складі та положенні" value={facts.compositionChanges.state} options={STATE_OPTIONS} disabled={disabled} onChange={(state) => update("composition_changes", { compositionChanges: { ...facts.compositionChanges, state } })} /></label>
      {facts.compositionChanges.state === "yes" && <label className="pbd-field"><span>Які зміни відбулися</span><textarea rows={3} aria-label="Опис змін у складі та положенні" value={facts.compositionChanges.text} disabled={disabled} onChange={(event) => update("composition_changes", { compositionChanges: { ...facts.compositionChanges, text: event.target.value } })} /></label>}
    </section>
    <section className="pbd-fact-group"><h4>Укомплектованість</h4><p className="pbd-snapshot-help">Вкажіть відсотки. Текст донесення формується з цих показників.</p><LegacyText day={day} block="completeness" active={Boolean(facts.active.completeness)} />
      <div className="pbd-field-grid">{([["personnel", "Укомплектованість ОС"], ["automotive", "Укомплектованість АТ"], ["uav", "Укомплектованість БпАК"], ["zbbr", "Укомплектованість ЗББР"], ["fuel", "Укомплектованість ПММ"]] as const).map(([key, label]) => <Numeric key={key} label={label} value={facts.completeness[key]} percent disabled={disabled} onChange={(value) => setPercent(key, value)} />)}
        <label className="pbd-field"><span>Тип БпЛА</span><CustomSelect portal ariaLabel="Тип БпЛА для укомплектованості" value={facts.completeness.uavType || knownTypes.join(", ")} options={[{ value: "", label: "Оберіть тип" }, ...typeOptions.map((type) => ({ value: type, label: type }))]} disabled={disabled} onChange={(value) => setPercent("uavType", value)} /></label>
      </div>
    </section>
    <p className="pbd-snapshot-help">Склад сил і положення підрозділів формуються з екіпажів та позицій, вибраних для цього ПБД.</p>
  </div>;

  return <div className="pbd-facts-editor">
    <section className="pbd-fact-group"><h4>3.2. Дії противника</h4><LegacyText day={day} block="enemy_actions" active={Boolean(facts.active.enemy_actions)} />
      <div className="pbd-field-grid">{([["rocketStrikes", "Ракетні удари"], ["airStrikes", "Авіаційні удари — всього"], ["va", "Авіаційні удари ВА"], ["sha", "Авіаційні удари ША"], ["aa", "Авіаційні удари АА"]] as const).map(([key, label]) => <Numeric key={key} label={label} value={facts.enemyActions[key]} disabled={disabled} onChange={(value) => update("enemy_actions", { enemyActions: { ...facts.enemyActions, [key]: value } })} />)}</div>
      <label className="pbd-field"><span>Наступальні дії противника</span><CustomSelect portal ariaLabel="Наступальні дії противника" value={facts.enemyActions.assault} options={STATE_OPTIONS} disabled={disabled} onChange={(assault) => update("enemy_actions", { enemyActions: { ...facts.enemyActions, assault } })} /></label>
      {facts.enemyActions.assault === "yes" && <label className="pbd-field"><span>Опис наступальних дій противника</span><textarea rows={3} aria-label="Опис наступальних дій противника" value={facts.enemyActions.assaultText} disabled={disabled} onChange={(event) => update("enemy_actions", { enemyActions: { ...facts.enemyActions, assaultText: event.target.value } })} /></label>}
    </section>
    <section className="pbd-fact-group"><h4>3.3. Дії свого підрозділу</h4><LegacyText day={day} block="assault_actions" active={Boolean(facts.active.assault_actions)} />
      <label className="pbd-field"><span>Штурмові дії підрозділу</span><CustomSelect portal ariaLabel="Штурмові дії підрозділу" value={facts.ownAssault.state} options={STATE_OPTIONS} disabled={disabled} onChange={(state) => update("assault_actions", { ownAssault: { ...facts.ownAssault, state } })} /></label>
      {facts.ownAssault.state === "yes" && <label className="pbd-field"><span>Опис дій свого підрозділу</span><textarea rows={3} aria-label="Опис дій свого підрозділу" value={facts.ownAssault.text} disabled={disabled} onChange={(event) => update("assault_actions", { ownAssault: { ...facts.ownAssault, text: event.target.value } })} /></label>}
      <p className="pbd-snapshot-help">Детальний опис по смугах, позиціях, БпАК, складу екіпажів і чергуваннях КСП формується з конструктора. Повторно вводити ці відомості не потрібно.</p>
    </section>
  </div>;
}
