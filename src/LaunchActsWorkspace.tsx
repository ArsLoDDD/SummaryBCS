import { useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { join } from "@tauri-apps/api/path";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Check, CircleAlert, Download, FilePlus2, Files, Pencil, X } from "lucide-react";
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
type Modal = { mode: "edit"; source: number; index: number; entry: LaunchEntry }
  | { mode: "remove" | "number"; source: number }
  | { mode: "retire" | "act"; group: ActGroup }
  | { mode: "replace"; source: number; report: LaunchReport };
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

export default function LaunchActsWorkspace({ active, currentPbd }: Props) {
  const { ready, state, error, retry, busy, run } = useLaunchActs(active);
  const [tab, setTab] = useState<Tab>("reports");
  const [modal, setModal] = useState<Modal>();
  const [drag, setDrag] = useState(false);
  const [filter, setFilter] = useState("");
  const all = useMemo(() => buildActs(state), [state]);
  const dates = [...new Set(all.map((group) => group.document.date))];
  const day = dates.includes(filter) ? filter : "";
  const groups = day ? all.filter((g) => g.document.date === day) : all;
  const selected = groups.filter((g) => g.selected && !g.retired);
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
        setFilter("");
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
      setFilter("");
      if (source >= 0) setModal({ mode: "replace", source, report });
      else await commit({ ...state, reports: [...state.reports, report] });
    });
  }
  useNativeFileDrop(active && ready && !modal && tab === "reports", (event) => {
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
  return <section className={"ps-shell la-shell" + (drag ? " la-drag" : "")}>
    <fieldset disabled={busy} className="la-fields">
      <div className="ps-row ps-toolbar">
        <nav className="ps-tabs ps-row" aria-label="Облік актів">
          <button aria-pressed={tab === "reports"} onClick={() => setTab("reports")}>Акти за день</button>
          <button aria-pressed={tab === "settings"} onClick={() => setTab("settings")}>Налаштування</button>
          <button aria-pressed={tab === "history"} onClick={() => setTab("history")}>Списані · {state.spent.length}</button>
        </nav>
        <div className="ps-spacer"/>{busy && <span className="ps-status">Обробка…</span>}
        {tab === "reports" && <>
          <button className="crew-button" onClick={fromSummary}><Files size={16}/>З поточного ПБД</button>
          <button className="crew-button" onClick={() => add()}><FilePlus2 size={16}/>Додати ПБД</button>
          <button className="crew-button primary" disabled={!selected.length || selected.some((g) => g.problems.length > 0)}
            onClick={() => exportGroups(selected)}><Download size={16}/>Зберегти вибрані · {selected.length}</button>
        </>}
      </div>
      <div className="la-content" key={tab}>
        {tab !== "reports" ? <LaunchInventory state={state} change={change} history={tab === "history"} busy={busy}/>
        : !state.reports.length ? <div className="ps-empty">
          <Files size={36}/><h3>Додайте ротний або зведений ПБД</h3>
          <p>Перетягніть DOC чи DOCX або візьміть відкрите зведення. Для кожного підрозділу буде окремий акт за датою пуску.</p>
          <button className="crew-button primary" onClick={() => add()}>Вибрати документи</button>
          <button className="ps-link" onClick={() => setTab("settings")}>Налаштувати пул БпЛА та БК</button>
        </div> : <div className="la-stack">
          <h3>Джерела · {state.reports.length}</h3>
          {state.reports.map((report, source) => {
            const skipped = report.entries.flatMap((entry, index) => entry.excluded ? [{ entry, index }] : []);
            return <div key={report.fingerprint} className="la-card la-stack">
              <div className="ps-row la-flex">
                <strong>{report.fileName}</strong><span>{displayCrewDate(report.date)}</span>
                <button className="ps-link" onClick={() => setModal({ mode: "number", source })}>
                  {report.number ? "ПБД № " + report.number : "Вказати номер ПБД"}<Pencil size={14}/></button>
                <div className="ps-spacer"/>
                <span className="ps-status">{report.entries.length ? "Записів · " + report.entries.length : "Записів про пуски не знайдено"}</span>
                <button className="ps-link" aria-label="Прибрати ПБД" onClick={() => setModal({ mode: "remove", source })}><X size={18}/></button>
              </div>
              {!!report.warnings.length && <div className={report.reviewed ? "la-note" : "ps-warning"}>
                <details><summary>Зауваження до ПБД та пункту 7 · {report.warnings.length}</summary>
                  <ul>{report.warnings.map((message, i) => <li key={i}>{message}</li>)}</ul></details>
                <label className="la-check"><input type="checkbox" checked={report.reviewed}
                  onChange={() => change(() => replaceReport(state, source, { reviewed: !report.reviewed }))}/>Перевірено вручну</label>
              </div>}
              {!!skipped.length && <details><summary>Пропущено · {skipped.length}</summary>
                {skipped.map(({ entry, index }) => <div key={index} className="ps-row">{entry.time} · {entry.name} · {entry.serial}
                  <button className="ps-link" onClick={() => change(() => patchEntry(state, source, index, { excluded: false }))}>Повернути</button>
                </div>)}</details>}
            </div>;
          })}
          <div className="ps-row la-flex">
            <h3>Акти · {groups.length}</h3>
            {dates.length > 1 && <select aria-label="Показати акти за день" value={day} onChange={(event) => setFilter(event.target.value)}>
              <option value="">Усі дати</option>
              {dates.filter(Boolean).map((date) => <option key={date} value={date}>{displayCrewDate(date)}</option>)}
            </select>}
            <span className="ps-hint">Для кожного ПБД записи згруповано за підрозділом і датою пуску. Повторні номери блокують збереження.</span>
            <div className="ps-spacer"/><button className="ps-link" onClick={() => setTab("settings")}>Відкрити довідник</button>
          </div>
          {groups.map((group) => {
            const { document: doc, lines, problems, key, retired } = group;
            return <article key={key} className="la-card la-stack">
              <div className="ps-row la-flex">
                <label className="la-check"><input type="checkbox" checked={group.selected && !retired} disabled={retired}
                  onChange={() => change(() => setOption(state, group, doc.actNumber, !group.selected))}/>
                  <strong>{doc.unit || "Уточніть підрозділ"} · {doc.date ? displayCrewDate(doc.date) : "Дата не вказана"}</strong>
                </label>
                <span className="ps-status">Пусків · {lines.length} · ПБД № {doc.reportNumber || "—"}</span>
                <button className="ps-link" disabled={retired} onClick={() => setModal({ mode: "act", group })}>
                  {doc.actNumber ? "Акт № " + doc.actNumber : "Вказати номер акта"}<Pencil size={14}/></button>
                <div className="ps-spacer"/>
                {!retired && <button className="crew-button" disabled={!!problems.length} onClick={() => exportGroups([group])}>Зберегти DOCX</button>}
                {group.path && <button className="crew-button primary" onClick={() => setModal({ mode: "retire", group })}>Списати · {lines.length}</button>}
              </div>
              {retired ? <strong className="la-note">Усі номери вже списані</strong>
                : problems.length ? <div className="la-alert"><CircleAlert size={16}/>{problems.join(" ")}</div>
                : <div className="la-note"><Check size={16}/>{group.path ? "Збережено · " + group.path : "Номери, назви БпЛА та БК звірено з довідником"}</div>}
              <div className="la-table"><table><thead><tr>
                <th>Час</th><th>БпЛА</th><th>Заводський номер</th><th>БК</th><th>Перевірка</th><th/>
              </tr></thead>
              <tbody>{lines.map(({ entry, index, conflicts }) => <tr key={index}>
                <td title={"Рядок " + entry.line}>{entry.time}</td><td>{entry.name || "—"}</td><td>{entry.serial || "—"}</td>
                <td>{entry.ammunition || "—"}</td>
                <td className={conflicts.length ? "la-red" : "la-ok"}>{conflicts.length ? conflicts.join(" ") : "Збіг"}</td>
                <td><div className="ps-row">
                  <button className="ps-link" onClick={() => setModal({ mode: "edit", source: group.source, index, entry })}>Уточнити</button>
                  <button className="ps-link" onClick={() => change(() => patchEntry(state, group.source, index, { excluded: true }))}>Пропустити</button>
                </div></td>
              </tr>)}</tbody></table></div>
              {!problems.length && <details>
                <summary>Майно в акті · {doc.rows.length}</summary>
                <div className="la-table"><table>
                  <thead><tr><th>Назва військового майна</th><th>Заводський номер</th><th>Код номенклатури</th><th>Кількість</th><th>Ціна, грн</th></tr></thead>
                  <tbody>{doc.rows.map((row, i) => <tr key={i}>
                    <td>{row.name}</td><td>{row.serial || "—"}</td><td>{row.code || "—"}</td><td>{row.quantity}</td><td>{row.price || "—"}</td>
                  </tr>)}</tbody>
                </table></div>
                {doc.rows.some((row) => !row.price) && <p className="ps-hint">Вказано не всі ціни. Загальна сума в акті залишиться порожньою.</p>}
              </details>}
            </article>;
          })}
        </div>}
      </div>
    </fieldset>
    {modal && <ActModal modal={modal} state={state} change={change} busy={busy} close={() => setModal(undefined)} />}
  </section>;
}
