import { useMemo, useState } from "react";
import { BATTALION_UNITS, battalionNames } from "./battalion";
import { newCountExclusions, readWorkbook, planWorkbookImport, suggestParent, type SummaryUnit, type WorkbookChange, type WorkbookPreview } from "./bcsWorkbookImport";
import type { RestoredWorkspace } from "./bcsWorkspaceDraft";
import { displayCrewDate } from "./crewRegister";
import { EditorDialog } from "./EditorDialog";
import CustomSelect from "./CustomSelect";
import "./bcsImport.css";

export interface PendingBattalionImport {
  raw: Record<string, unknown>;
  groups: SummaryUnit[];
  current: RestoredWorkspace;
  before: string;
}

const choices = [{ value: "", label: "Виберіть підрозділ" }, ...BATTALION_UNITS.map(({ id, name }) => ({ value: id, label: name }))];
const kinds = { conflict: "Потрібна згода", moved: "Переведення", added: "Нові", updated: "Зміни", missing: "Немає у файлі", unchanged: "Без змін" };
const rowKinds = Object.keys(kinds) as WorkbookChange["kind"][];
const pageSize = 50;

function Changes({ rows, approved, toggle }: {
  rows: WorkbookChange[]; approved: Set<string>; toggle: (key: string) => void;
}) {
  const [filter, setFilter] = useState<WorkbookChange["kind"]>();
  const [page, setPage] = useState(0);
  const sections = rowKinds.map((kind) => ({ kind, items: rows.filter((r) => r.kind === kind) })).filter((s) => s.items.length);
  const section = sections.find((s) => s.kind === filter) ?? sections[0];
  if (!section) return null;
  const last = Math.ceil(section.items.length / pageSize) - 1;
  const start = Math.min(page, last) * pageSize;
  return <div className="bcs-import-changes">
    <div className="bcs-import-filters">{sections.map(({ kind, items }) =>
      <button key={kind} type="button" aria-pressed={section.kind === kind} className="bcs-data-button"
        onClick={() => { setFilter(kind); setPage(0); }}>{kinds[kind]} · {items.length}</button>)}</div>
    {rows.some((r) => r.kind === "conflict") && <p className="bcs-import-warning">Збіги з іншими підрозділами пропускаються. Позначте лише підтверджені переведення.</p>}
    {section.kind === "missing" && <p>Ці люди залишаться в батальйоні. Статус на дату файлу для них не підтверджується.</p>}
    <ul className="bcs-import-list" key={section.kind + start}>{section.items.slice(start, start + pageSize).map((row) =>
      <li key={row.key}><span><strong>{row.name}</strong><small>{[row.from, row.to === row.from ? "" : row.to].filter(Boolean).join(" → ")}</small>{row.status && <small>Статус · {row.status}</small>}</span>
        {(row.kind === "conflict" || approved.has(row.key)) && <label><input type="checkbox" checked={approved.has(row.key)}
          aria-label={"Перевести " + row.name} onChange={() => toggle(row.key)} /> Перевести</label>}</li>)}</ul>
    {!!last && <div className="bcs-import-filters">
      <button type="button" className="bcs-data-button" disabled={!start} onClick={() => setPage(start / pageSize - 1)}>Попередні</button>
      {start / pageSize + 1} / {last + 1}
      <button type="button" className="bcs-data-button" disabled={start / pageSize >= last} onClick={() => setPage(start / pageSize + 1)}>Наступні</button>
    </div>}
  </div>;
}

function Names({ title, names }: { title: string; names: string[] }) {
  return names.length ? <details className="bcs-import-warning"><summary>{title} · {names.length}</summary>
    <p>{names.join(", ")}</p></details> : null;
}

export function ImportCountExclusions({ names }: { names: string[] }) {
  return names.length ? <div className="bcs-import-warning">
    <p>Після погодження ці люди залишаться в БЧС без урахування в чисельності.</p>
    <Names title="Переглянути перелік" names={names} />
  </div> : null;
}

export function BcsImportDialog({ pending, onClose, onApply }: {
  pending: PendingBattalionImport; onClose: () => void; onApply: (preview: WorkbookPreview) => void;
}) {
  const { raw, groups, current } = pending;
  const [parents, setParents] = useState(() => groups.map((g) => g.battalionUnit ?? suggestParent(g.name) ?? ""));
  const [target, setTarget] = useState(() => suggestParent(String(raw.unitName)) ?? "");
  const [approved, setApproved] = useState(new Set<string>());
  const [enableUnits, setEnableUnits] = useState(false);
  const [replace, setReplace] = useState(false);
  const unitFile = raw.structureType !== "battalion";
  const hasRoster = Object.values(current.data.peopleBySlot).some((p) => p.fullName.trim());
  const existing = current.draft.structureType === "battalion" && hasRoster;
  const older = existing && String(raw.reportDate) < current.draft.reportDate;
  const [historyOnly, setHistoryOnly] = useState(older);
  const reset = () => { setApproved(new Set()); setEnableUnits(false); setReplace(false); };
  const parsed = useMemo(() => {
    try { return { workbook: readWorkbook(raw, parents) }; }
    catch (e) { return { error: e instanceof Error ? e.message : "Перевірте структуру файлу." }; }
  }, [raw, parents]);
  const result = useMemo(() => {
    if (!parsed.workbook) return { error: parsed.error };
    try { return { preview: planWorkbookImport(current, parsed.workbook, { parents, target, approved, historyOnly, enableUnits }) }; }
    catch (e) { return { error: e instanceof Error ? e.message : "Перевірте дані імпорту." }; }
  }, [parsed, current, parents, target, approved, historyOnly, enableUnits]);
  const plan = result.preview;
  const exclusions = useMemo(() => plan && !historyOnly ? newCountExclusions(current.data, plan.restored.data) : [],
    [plan, current, historyOnly]);
  const canApply = plan && (!historyOnly || plan.confirmed > 0) && (!plan.removed || replace) && (!plan.rows.length || plan.rows.some((r) => !["conflict", "missing"].includes(r.kind)));
  return <EditorDialog title={existing || unitFile ? "Оновлення батальйону" : "Імпорт батальйонного БЧС"} className="bcs-import-dialog"
    submitLabel={exclusions.length ? "Погодити й імпортувати" : historyOnly ? "Доповнити історію" : plan?.updated ? "Оновити БЧС" : "Імпортувати БЧС"}
    submitDisabled={!canApply} onClose={onClose} onSubmit={(e) => { e.preventDefault(); if (canApply && plan) onApply(plan); }}>
    <div className="bcs-import-source"><strong>{String(raw.unitName)}</strong><span>БЧС за {displayCrewDate(String(raw.reportDate))}</span></div>
    {unitFile && <div className="bcs-data-field"><span>Основний підрозділ батальйону</span>
      <CustomSelect portal ariaLabel="Основний підрозділ для імпорту" options={choices} value={target}
        onChange={(value) => { setTarget(value); reset(); }} /></div>}
    {!!groups.length && <details open={parents.includes("") || undefined}>
      <summary>Підрозділи зі зведеного БЧС · {groups.length}</summary>
      <div className="bcs-import-parents">{groups.map(({ name }, index) => <div key={index} className="bcs-data-field">
        <span>{name}</span><CustomSelect portal ariaLabel={"Підрозділ для " + name} options={choices} value={parents[index]}
          onChange={(value) => { setParents(parents.map((id, i) => i === index ? value : id)); reset(); }} />
      </div>)}</div>
      {new Set(parents.filter(Boolean)).size < parents.filter(Boolean).length && <p className="bcs-import-warning">Кілька груп об'єднаються в одному основному підрозділі. Перевірте їхні назви.</p>}
    </details>}
    {existing && <label><input type="checkbox" checked={historyOnly} onChange={(e) => { setHistoryOnly(e.target.checked); reset(); }} />
      Лише історія · додати статуси за дату файлу для знайдених ПІБ, зберегти поточні картки й розподіл</label>}
    {older && !historyOnly && <p className="bcs-import-warning">Файл давніший за поточний БЧС. Оновляться також картки та розподіл людей. Для внесення минулих статусів залиште «Лише історія».</p>}
    {result.error && <p role="alert" className="bcs-import-warning">{result.error}</p>}
    {plan && <>
      <ImportCountExclusions names={exclusions} />
      <div className="bcs-import-totals" aria-live="polite"><span>Карток у файлі <strong>{plan.people}</strong></span>
        <span>Статусів за дату файлу <strong>{plan.confirmed}</strong></span>
        <span>Штат батальйону <strong>{plan.restored.draft.authorizedStrength || "не вказано"}</strong></span></div>
      {!historyOnly && plan.updated && <p>Збіг за повним ПІБ. Порожні поля й відсутні люди не видаляють попередні дані.</p>}
      {!plan.updated && hasRoster && <p className="bcs-import-warning">Зведений БЧС замінить поточну структуру. Для збігів ПІБ збережуться місце, дата зарахування й історія.</p>}
      {!!plan.removed && <label><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
        Замінити попередній склад. Карток поза новим списком · {plan.removed}</label>}
      {!!plan.disabled.length && <label><input type="checkbox" checked={enableUnits} onChange={(e) => setEnableUnits(e.target.checked)} />
        Увімкнути для БЧС · {plan.disabled.map((unit) => battalionNames.get(unit)).join(", ")}</label>}
      <Names title="Збережено власні статуси замість даних файлу" names={plan.kept} />
      <Names title="Пропущено через невідомий статус або відсутність картки" names={plan.skipped} />
      {!!plan.warnings.length && <details className="bcs-import-warning"><summary>Зауваження до файлу · {plan.warnings.length}</summary>
        {plan.warnings.map((warning, i) => <p key={i}>{warning}</p>)}</details>}
      <Changes rows={plan.rows} approved={approved} toggle={(key) => {
        const next = new Set(approved);
        if (next.has(key)) next.delete(key); else next.add(key);
        setApproved(next);
      }} />
      <p className="bcs-import-hint">До оновлення програма збереже резервну копію. Дата БЧС підтверджує один день. Дату зарахування задайте в картці людини.</p>
    </>}
  </EditorDialog>;
}
