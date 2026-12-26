import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { join } from "@tauri-apps/api/path";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Archive, ClipboardList, Download, FilePlus2, Files, LoaderCircle, Settings2, Upload } from "lucide-react";
import { actStatus, LaunchActCard, LaunchEmpty, LaunchSources, type ActModalState as Modal } from "./LaunchActPanel";
import { EditorDialog } from "./EditorDialog";
import { displayCrewDate } from "./crewRegister";
import { actFileName, buildActs, recordExport, removeReport, retire, type ActGroup, type LaunchState } from "./launchActs";
import { currentLaunchReport, parseLaunchReport, type LaunchEntry, type LaunchReport } from "./launchReport";
import { LaunchInventory, type ChangeActs } from "./LaunchInventory";
import { notifyTransient } from "./notifications";
import { restorePbdSummary, type PbdSummaryState } from "./pbdSummaryModel";
import { nativeFileDropAction } from "./summaryFiles";
import { useNativeFileDrop } from "./useNativeFileDrop";
import { useLaunchActs } from "./useLaunchActs";
import { errorText } from "./usePbdSummaryDraft";
import "./launchActs.css";

type Tab = "reports" | "settings" | "history";
type Status = "all" | ReturnType<typeof actStatus>;
const statuses: [Status, string][] = [["all", "Усі"], ["issues", "Перевірити"], ["ready", "Готові"], ["saved", "Збережені"], ["spent", "Списані"]];
type Props = { active: boolean; currentPbd: { current: PbdSummaryState | null } };
const DOCX = [{ name: "Документ Word", extensions: ["docx"] }];
const INPUT = [{ name: "Підсумкове донесення", extensions: ["docx", "doc"] }];
function replaceReport(state: LaunchState, source: number, patch: Partial<LaunchReport>) {
  return { ...state, reports: state.reports.map((r, i) => i === source ? { ...r, ...patch } : r) };
}
function patchEntry(state: LaunchState, source: number, index: number, patch: Partial<LaunchEntry>) {
  const entries = state.reports[source].entries.map((e, i) => i === index ? { ...e, ...patch } : e);
  return replaceReport(state, source, { entries });
}
function setOption(state: LaunchState, group: ActGroup, number: string, selected: boolean) {
  return { ...state, options: { ...state.options, [group.key]: { number, selected } } };
}

function ActModal({ modal, state, busy, change, close }: {
  modal: Modal; state: LaunchState; busy: boolean; change: ChangeActs; close: () => void;
}) {
  const title = { edit: "Уточнити запис для акта", remove: "Прибрати ПБД з актів?", number: "Номер підсумкового донесення",
    act: "Номер акта", retire: "Підтвердити списання", replace: "Оновити з поточного ПБД?" }[modal.mode];
  const source = "source" in modal ? state.reports[modal.source] : undefined;
  const group = "group" in modal ? modal.group : undefined;
  const entry = modal.mode === "edit" ? modal.entry : undefined;
  function apply(form: FormData) {
    const value = (key: string) => String(form.get(key) ?? "").trim();
    switch (modal.mode) {
      case "remove": return removeReport(state, modal.source);
      case "replace": return { ...removeReport(state, modal.source),
        reports: state.reports.map((r, i) => i === modal.source ? modal.report : r) };
      case "number": return replaceReport(state, modal.source, { number: value("number") });
      case "act": return setOption(state, modal.group, value("number"), modal.group.selected);
      case "retire": return retire(state, modal.group);
      case "edit": return patchEntry(state, modal.source, modal.index, {
        name: value("name"), serial: value("serial"), unit: value("unit"), date: value("date"), ammunition: value("ammo"),
      });
    }
  }
  const submit = { remove: "Прибрати", retire: "Списати", replace: "Оновити", number: "Зберегти", act: "Зберегти", edit: "Зберегти" }[modal.mode];
  return <EditorDialog title={title} onClose={() => !busy && close()} submitLabel={submit}
    destructive={["retire", "remove", "replace"].includes(modal.mode)} submitDisabled={busy}
    onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      change(() => apply(form), () => { close(); if (modal.mode === "retire") notifyTransient("success", "Серійні номери перенесено до списаних."); });
    }}>
    <div className="la-stack la-fields">
      {modal.mode === "retire" && group && <>
        <strong>{group.document.unit} · {displayCrewDate(group.document.date)}</strong>
        <p>Ці номери зникнуть із доступного пулу й надалі блокуватимуть повторне списання.</p>
        <p>{group.lines.map((row) => row.entry.serial).join(", ")}</p>
        <small>{group.path}</small>
      </>}
      {modal.mode === "remove" && <p>Буде прибрано «{source!.fileName}» і правки до нього. Файли, довідник та історія списань збережуться.</p>}
      {modal.mode === "replace" && <p>Поточний текст замінить попередній імпорт за {displayCrewDate(source!.date)} разом із правками до записів. Довідник і списання збережуться.</p>}
      {(modal.mode === "number" || modal.mode === "act") && <label>Номер ДСК<input name="number" maxLength={150}
        defaultValue={group ? group.document.actNumber : source?.number}/></label>}
      {entry && <>
        <p className="ps-hint">{source!.fileName} · рядок {entry.line}. Зміни діють лише в обліку актів.</p>
        <div className="ps-grid">
          <label>Підрозділ<input name="unit" maxLength={500} defaultValue={entry.unit} /></label>
          <label>Дата пуску<input name="date" type="date" defaultValue={entry.date}/></label>
        </div>
        <label>Назва БпЛА<input name="name" maxLength={500} defaultValue={entry.name}/></label>
        <label>Заводський номер<input name="serial" maxLength={200} defaultValue={entry.serial}/></label>
        <label>БК<textarea name="ammo" maxLength={4096} rows={3} defaultValue={entry.ammunition}/></label>
        <p className="ps-hint">Одна назва на рядок. Для кількох одиниць допишіть «– 2 шт.». Якщо БК не було, залиште поле порожнім.</p>
      </>}
    </div>
  </EditorDialog>;
}

export function filterLaunchActs(all: ActGroup[], sourceFilter: string, day: string, status: Status) {
  const bySource = sourceFilter ? all.filter((g) => g.report.fingerprint === sourceFilter) : all;
  // An edit or exclusion can remove the last act for the selected day.
  // Keep the filter in that case so the save action never jumps to another day.
  const dates = [...new Set([...bySource.map((group) => group.document.date), ...(day ? [day] : [])])].sort();
  const byDay = day ? bySource.filter((g) => g.document.date === day) : bySource;
  const groups = status === "all" ? byDay : byDay.filter((g) => actStatus(g) === status);
  const selected = groups.filter((g) => g.selected && !g.retired);
  return { dates, byDay, groups, selected };
}

export default function LaunchActsWorkspace({ active, currentPbd }: Props) {
  const { ready, state, error, retry, busy, run } = useLaunchActs(active);
  const [tab, setTab] = useState<Tab>("reports");
  const [modal, setModal] = useState<Modal>();
  const [drag, setDrag] = useState(false);
  const [day, setFilter] = useState("");
  const [sourceKey, setSourceKey] = useState("");
  const [status, setStatus] = useState<Status>("all");
  const all = useMemo(() => buildActs(state), [state]);
  const sourceFilter = state.reports.some((r) => r.fingerprint === sourceKey) ? sourceKey : "";
  const { dates, byDay, groups, selected } = filterLaunchActs(all, sourceFilter, day, status);
  function selectSource(key: string) {
    setSourceKey(key);
    setFilter("");
    setStatus("all");
  }
  const change: ChangeActs = (make, success) => run(async (commit) => { await commit(make()); success?.(); });

  function add(paths?: string[]) {
    run(async (commit) => {
      const files = paths ?? await open({ multiple: true, directory: false, filters: INPUT, title: "Ротні та зведені ПБД" });
      if (!files?.length) return;
      const reports = state.reports.slice();
      const failures: string[] = [];
      for (const path of files) {
        try {
          const report = parseLaunchReport(await invoke("pbd_summary_import", { path }));
          if (reports.some((r) => r.fingerprint === report.fingerprint)) throw new Error("Цей файл уже додано.");
          reports.push(report);
        } catch (e) { failures.push((path.split(/[\\/]/u).pop() ?? "") + " — " + errorText(e)); }
      }
      if (reports.length > state.reports.length) {
        await commit({ ...state, reports });
        setTab("reports");
        selectSource("");
        notifyTransient("success", "Додано ПБД — " + (reports.length - state.reports.length) + ".");
      }
      if (failures.length) notifyTransient("warning", failures.join("\n"));
    });
  }
  function fromSummary() {
    run(async (commit) => {
      const saved = currentPbd.current ? null : await invoke<string | null>("load_workspace_draft", { variant: "pbd-summary" });
      const draft = currentPbd.current ?? (saved ? restorePbdSummary(saved) : null);
      if (!draft?.sources.length) throw new Error("Спочатку додайте донесення на вкладці ПБД або оберіть файл Word.");
      const report = currentLaunchReport(draft);
      const source = state.reports.findIndex((r) => r.fingerprint === report.fingerprint);
      selectSource("");
      if (source >= 0) setModal({ mode: "replace", source, report });
      else await commit({ ...state, reports: [...state.reports, report] });
    });
  }
  const canDrop = active && ready && !modal && !busy && tab === "reports";
  useEffect(() => { if (!canDrop) setDrag(false); }, [canDrop]);
  useNativeFileDrop(canDrop, (event) => {
    const action = nativeFileDropAction(event, busy);
    setDrag(action.dragging);
    if (action.paths?.length) add(action.paths);
  });

  function exportGroups(list: ActGroup[]) {
    run(async (commit) => {
      if (!list.length || list.some((group) => group.problems.length)) throw new Error("Спочатку усуньте конфлікти у вибраних актах.");
      const folder = list.length > 1 ? await open({ directory: true, multiple: false, title: "Виберіть папку для актів" }) : null;
      if (list.length > 1 && !folder) return;
      let next = state;
      let done = 0;
      const failures: string[] = [];
      for (const group of list) {
        const file = actFileName(group.document);
        const path = folder ? await join(folder, file) : await save({ title: "Зберегти новий акт", defaultPath: file, filters: DOCX });
        if (!path) return;
        try {
          await invoke("export_launch_act", { path, document: group.document });
        } catch (e) { failures.push(file + " — " + errorText(e)); continue; }
        next = recordExport(next, group, path);
        try { await commit(next); } catch (e) {
          throw new Error("Файл записано, але збереження в обліку не підтверджено. Списання не виконано. " + errorText(e));
        }
        done++;
      }
      if (done) notifyTransient("success", "Збережено актів — " + done + ". Списання доступне окремо.");
      if (failures.length) notifyTransient("error", failures.join("\n"));
    });
  }
  if (!active) return null;
  if (!ready) return <div className="ps-empty">{error || "Відкриваємо облік актів…"}
    {error && <button className="crew-button" onClick={retry}>Повторити</button>}</div>;
  const hasReports = tab === "reports" && state.reports.length > 0;
  const blocked = selected.filter((g) => g.problems.length).length;
  const settings = () => setTab("settings");
  return <section className="ps-shell la-shell" aria-label="Акти пуску">
    <fieldset disabled={busy} className="la-fields">
      <header className="la-top">
        <nav aria-label="Облік актів">
          <button aria-pressed={tab === "reports"} onClick={() => setTab("reports")}><ClipboardList size={16}/>Акти за день</button>
          <button aria-pressed={tab === "settings"} onClick={settings}><Settings2 size={16}/>Налаштування</button>
          <button aria-pressed={tab === "history"} onClick={() => setTab("history")}><Archive size={16}/>Списані <span>{state.spent.length}</span></button>
        </nav>
        {busy && <span className="la-progress" role="status"><LoaderCircle size={15} className="spin"/>Обробка…</span>}
        {hasReports && <div className="la-buttons">
          <button className="crew-button" onClick={fromSummary}><Files size={16}/>З поточного ПБД</button>
          <button className="crew-button primary" onClick={() => add()}><FilePlus2 size={16}/>Додати ПБД</button>
        </div>}
      </header>
      <div className={"la-content" + (hasReports ? " la-reports" : "")} key={tab}>
        {tab !== "reports" ? <LaunchInventory state={state} change={change} history={tab === "history"} busy={busy}/>
          : !hasReports ? <LaunchEmpty add={() => add()} fromSummary={fromSummary} settings={settings}/>
          : <>
            <LaunchSources reports={state.reports} active={sourceFilter} select={selectSource}
              open={setModal} settings={settings}
              review={(index) => change(() => replaceReport(state, index, { reviewed: !state.reports[index].reviewed }))}
              restore={(index, line) => change(() => patchEntry(state, index, line, { excluded: false }))}/>
            <section className="la-results" aria-label="Акти за вибраними джерелами">
              <header className="la-overview">
                <div className="la-overview-title">
                  <h2>Акти пуску</h2>
                  {(day || dates.length > 1) && <select aria-label="Показати акти за день" value={day}
                    onChange={(event) => { setFilter(event.target.value); setStatus("all"); }}>
                    <option value="">Усі дати</option>
                    {dates.filter(Boolean).map((date) => <option key={date} value={date}>{displayCrewDate(date)}</option>)}
                  </select>}
                  <button className="crew-button primary" disabled={!selected.length || !!blocked}
                    onClick={() => exportGroups(selected)}><Download size={16}/>Зберегти вибрані · {selected.length}</button>
                </div>
                <div className="la-filters" role="group" aria-label="Стан акта">
                  {statuses.map(([key, label]) => <button key={key} onClick={() => setStatus(key)} aria-pressed={status === key}>
                    {label} <span>{key === "all" ? byDay.length : byDay.filter((g) => actStatus(g) === key).length}</span>
                  </button>)}
                </div>
                {!!blocked && <p className="la-blocked">Вибрано актів із зауваженнями · {blocked}. Усуньте їх або зніміть позначки з цих актів.</p>}
                {(sourceFilter || day || status !== "all") && <div className="la-scope">
                  <span>Вибір і збереження діють у межах фільтра.</span>
                  <button className="ps-link" onClick={() => selectSource("")}>Скинути фільтри</button>
                </div>}
              </header>
              <div className="la-result-list" key={JSON.stringify([sourceFilter, day, status])}>
                {!groups.length && <div className="la-no-results">
                  <ClipboardList size={28}/>
                  <strong>{all.length ? "Немає актів за цим фільтром" : "Немає записів для актів"}</strong>
                  {all.length ? <button className="ps-link" onClick={() => selectSource("")}>Показати всі акти</button>
                    : <p>Перевірте документи в джерелах і пропущені записи.</p>}
                </div>}
                {groups.map((group) => <LaunchActCard key={group.key} group={group} open={setModal}
                  toggle={() => change(() => setOption(state, group, group.document.actNumber, !group.selected))}
                  save={() => exportGroups([group])}
                  skip={(index) => change(() => patchEntry(state, group.source, index, { excluded: true }))}/>)}
              </div>
            </section>
          </>}
      </div>
    </fieldset>
    {drag && tab === "reports" && !busy && <div className="la-drop-overlay" role="status"><Upload size={32}/>Відпустіть файли ПБД тут</div>}
    {modal && <ActModal modal={modal} state={state} change={change} busy={busy} close={() => setModal(undefined)} />}
  </section>;
}
