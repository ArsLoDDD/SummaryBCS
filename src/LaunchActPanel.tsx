import { Archive, Check, CircleAlert, CircleCheck, Download, FileText, FileUp, Files, Pencil, Settings2, Trash2 } from "lucide-react";
import { displayCrewDate } from "./crewRegister";
import type { ActGroup, LaunchState } from "./launchActs";
import type { LaunchEntry, LaunchReport } from "./launchReport";

export type ActModalState = { mode: "edit"; source: number; index: number; entry: LaunchEntry }
  | { mode: "remove" | "number"; source: number }
  | { mode: "retire" | "act"; group: ActGroup }
  | { mode: "replace"; source: number; report: LaunchReport };

export function LaunchEmpty({ add, fromSummary, settings }: {
  add: () => void; fromSummary: () => void; settings: () => void;
}) {
  return <div className="la-start">
    <div className="la-dropzone">
      <div className="la-paper" aria-hidden="true"><FileUp size={32} strokeWidth={1.65}/></div>
      <h2>Додайте ПБД для формування актів</h2>
      <p>Перетягніть сюди один або кілька файлів Word. Для кожного підрозділу й дня пуску буде окремий акт.</p>
      <div className="la-buttons">
        <button className="crew-button primary" onClick={add}><FileUp size={16}/>Вибрати документи</button>
        <button className="crew-button" onClick={fromSummary}><Files size={16}/>З поточного ПБД</button>
      </div>
      <small>Ротні та зведені ПБД · DOC, DOCX</small>
    </div>
    <button className="la-start-settings" onClick={settings}><Settings2 size={17}/>Налаштувати довідник БпЛА, БК і підписанта</button>
  </div>;
}

type OpenModal = (modal: ActModalState) => void;
export function LaunchSources({ reports, active, select, open, review, restore, settings }: {
  reports: LaunchState["reports"]; active: string; select: (value: string) => void; open: OpenModal;
  review: (index: number) => void; restore: (index: number, line: number) => void; settings: () => void;
}) {
  return <aside className="la-sources" aria-label="Джерела актів">
    <header><h3>Джерела <span>{reports.length}</span></h3>
      <button className="ps-link" onClick={settings}><Settings2 size={14}/>Довідник</button>
    </header>
    {reports.length > 1 && <button className="la-all" aria-pressed={!active} onClick={() => select("")}><Files size={16}/>Усі ПБД</button>}
    <div className="la-source-list">
      {reports.map((report, source) => {
        const skipped = report.entries.flatMap((entry, index) => entry.excluded ? [{ entry, index }] : []);
        const selected = active === report.fingerprint;
        return <section className={"la-source" + (selected ? " is-current" : "")} key={report.fingerprint}>
          <div className="la-source-title">
            <button type="button" aria-pressed={selected} title={report.fileName}
              onClick={() => select(selected ? "" : report.fingerprint)}>
              <FileText size={17}/><strong>{report.fileName}</strong>
            </button>
            <button type="button" className="la-remove" title="Прибрати ПБД" aria-label={"Прибрати ПБД " + report.fileName}
              onClick={() => open({ mode: "remove", source })}><Trash2 size={15}/></button>
          </div>
          <div className="la-source-meta">{displayCrewDate(report.date)} · {report.entries.length
            ? "Записів " + (report.entries.length - skipped.length) : "Немає записів про пуски"}</div>
          <button className="ps-link" onClick={() => open({ mode: "number", source })}>
            {report.number ? "ПБД № " + report.number : "Вказати номер ПБД"}<Pencil size={13}/></button>
          {!!report.warnings.length && <div className={report.reviewed ? "la-reviewed" : "la-unchecked"}>
            <details><summary>Зауваження до ПБД і п. 7 · {report.warnings.length}</summary>
              <ul>{report.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
            </details>
            <label className="la-check"><input type="checkbox" checked={report.reviewed} onChange={() => review(source)}/>Перевірено вручну</label>
          </div>}
          {!!skipped.length && <details className="la-skipped"><summary>Пропущено · {skipped.length}</summary>
            {skipped.map(({ entry, index }) => <div key={index}>
              <span>{entry.time} · {entry.name} · {entry.serial}</span>
              <button className="ps-link" onClick={() => restore(source, index)}>Повернути</button>
            </div>)}
          </details>}
        </section>;
      })}
    </div>
  </aside>;
}

export function actStatus(group: ActGroup) {
  return group.retired ? "spent" : group.problems.length ? "issues" : group.path ? "saved" : "ready";
}
const statuses = { spent: "Списано", issues: "Потрібна перевірка", ready: "Готово", saved: "Збережено" };

export function LaunchActCard({ group, open, toggle, save, skip }: {
  group: ActGroup; open: OpenModal; toggle: () => void; save: () => void; skip: (index: number) => void;
}) {
  const { document: doc, lines, problems, retired, source } = group;
  const status = actStatus(group);
  const Icon = retired ? Archive : problems.length ? CircleAlert : CircleCheck;
  return <article className="la-act">
    <header className="la-act-head">
      <div className="la-act-title">
        <label className="la-check">
          <input type="checkbox" checked={group.selected && !retired} disabled={retired} onChange={toggle}/>
          <strong>{doc.unit || "Уточніть підрозділ"}</strong>
        </label>
        <span className={"la-badge la-" + status}><Icon size={14}/>{statuses[status]}</span>
      </div>
      <div className="la-buttons">
        {!retired && <button className="crew-button" disabled={!!problems.length} onClick={save}>
          <Download size={15}/>Зберегти DOCX</button>}
        {group.path && <button className="crew-button primary" onClick={() => open({ mode: "retire", group })}>
          <Archive size={15}/>Списати · {lines.length}</button>}
      </div>
      <div className="la-act-meta">
        <time>{doc.date ? displayCrewDate(doc.date) : "Дата не вказана"}</time>
        <span title={group.report.fileName}>ПБД № {doc.reportNumber || "—"}</span>
        <span>Пусків · {lines.length}</span>
        <button className="ps-link" disabled={retired} onClick={() => open({ mode: "act", group })}>
          {doc.actNumber ? "Акт № " + doc.actNumber : "Вказати номер акта"}<Pencil size={13}/></button>
      </div>
    </header>
    {status === "issues" && <div className="la-problem" role="status"><CircleAlert size={16}/>{problems.join(" ")}</div>}
    {group.path && <div className="la-saved-path"><Check size={15}/><span>{group.path}</span></div>}
    <div className="la-table la-lines" tabIndex={0}><table aria-label={"Пуски " + doc.unit}>
      <thead><tr><th>Час</th><th>БпЛА</th><th>Заводський номер</th><th>БК</th><th>Перевірка</th><th>Дії</th></tr></thead>
      <tbody>{lines.map(({ entry, index, conflicts }) => <tr key={index} className={conflicts.length && !retired ? "la-conflict" : ""}>
        <td title={"Рядок " + entry.line}>{entry.time}</td><td>{entry.name || "—"}</td><td>{entry.serial || "—"}</td>
        <td>{entry.ammunition || "—"}</td>
        <td className={retired ? "" : conflicts.length ? "la-red" : "la-ok"}>{conflicts.length ? conflicts.join(" ") :
          <span className="la-match"><Check size={14}/>Збіг</span>}</td>
        <td><div className="la-line-actions">
          <button className="ps-link" onClick={() => open({ mode: "edit", source, index, entry })}>Уточнити</button>
          <button className="ps-link" onClick={() => skip(index)}>Пропустити</button>
        </div></td>
      </tr>)}</tbody>
    </table></div>
    {!problems.length && <details className="la-assets">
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
}
