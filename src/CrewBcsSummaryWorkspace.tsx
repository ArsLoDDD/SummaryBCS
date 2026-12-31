import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import CrewPersonnelCell from "./CrewPersonnelCell";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { ArrowDown, ArrowUp, Download, FilePlus2, FileSpreadsheet, LoaderCircle, Trash2, X } from "lucide-react";
import { COMPACT_CREW_HEADERS, CREW_BCS_HEADERS, crewBcsFooter, type CrewSection } from "./crewBcs";
import { addCrewFiles, crewSummaryName, crewSummaryOutput, type CrewBcsFile } from "./crewBcsFiles";
import { mergeCrewWorkbooks, type CrewWorkbook } from "./crewBcsSummary";
import { displayCrewDate, validCrewDate } from "./crewRegister";
import { moveUnit } from "./model";
import { notifyTransient } from "./notifications";
import { nativeFileDropAction } from "./summaryFiles";
import { useNativeFileDrop } from "./useNativeFileDrop";
import { registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";
import "./crewBcsSummary.css";

const filters = [{ name: "БЧС екіпажів", extensions: ["xlsx"] }];

export function CrewSummaryTable({ section }: { section: CrewSection }) {
  const { title, compact, totals, rows, merges, personnel } = section;
  const headers = compact ? COMPACT_CREW_HEADERS : CREW_BCS_HEADERS;
  const crewColumn = headers.indexOf("Екіпаж");
  const spans = rows.map(() => headers.map((): number => 1));
  for (const { first, last, col } of merges) {
    spans[first][col] = last - first + 1;
    for (let row = first + 1; row <= last; row++) spans[row][col] = 0;
  }
  return <section className="cs-section">
    <header><h3>{title}</h3>
      {totals.map((total) => <span key={total.crewLabel}>{total.crewLabel} <b>{total.crewCount}</b></span>)}
      {!compact && totals.map((total) => <span key={total.label}>{total.label} <b>{total.count}</b></span>)}
    </header>
    <div className="cs-scroll" tabIndex={0} role="region" aria-label={title}>
      <table className={"cs-table" + (compact ? " compact" : "") + (personnel ? " with-personnel" : "")} aria-label={title}>
        <thead><tr>{headers.map((name, j) => <Fragment key={name}>
          <th scope="col">{name}</th>
          {personnel && j === crewColumn && <th className="cs-personnel" scope="col">Особовий склад</th>}
        </Fragment>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i}>{row.map((value, j) =>
          <Fragment key={j}>
            {spans[i][j] > 0 && <td rowSpan={spans[i][j]}>{value || "—"}</td>}
            {personnel && j === crewColumn && <CrewPersonnelCell members={personnel[i]} />}
          </Fragment>)}</tr>)}</tbody>
      </table>
    </div>
  </section>;
}

export default function CrewBcsSummary({ active, savedName = "", regimentName, onRegimentChange }: {
  active: boolean;
  savedName?: string;
  regimentName: string;
  onRegimentChange: (name: string) => void;
}) {
  const [files, setFiles] = useState<CrewBcsFile[]>([]);
  const [manualDate, setManualDate] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [confirmedDate, setConfirmedDate] = useState(false);
  const [confirmedRows, setConfirmedRows] = useState(false);
  const [withPersonnel, setWithPersonnel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const pending = useRef<Promise<void> | null>(null);
  useEffect(() => registerWorkspaceFlush(async () => { await pending.current; }), []);
  const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const hasPersonnel = files.some((file) => file.workbook.sections.some((section) => section.personnel));
  const includePersonnel = hasPersonnel && withPersonnel;
  const model = useMemo(() => mergeCrewWorkbooks(files, name, savedName, includePersonnel), [files, name, savedName, includePersonnel]);
  const knownDate = files.find((file) => file.date)?.date;
  const date = knownDate || manualDate;
  const missingDate = files.some((file) => !file.date);
  const unit = model.battalion;
  const footerLabel = crewBcsFooter(unit, regimentName, model.sections);
  const canExport = native && !busy && !!unit && unit.length <= 250 && !!model.sections.length && validCrewDate(date)
    && (!missingDate || confirmedDate) && (!model.warnings.length || confirmedRows);
  function changeFiles(next: CrewBcsFile[]) {
    setFiles(next);
    setWithPersonnel(false);
    setConfirmedDate(false);
    setConfirmedRows(false);
    if (!next.length) { setName(null); setManualDate(""); }
  }
  function run(action: () => Promise<void>) {
    if (!native || pending.current) return;
    void trackWorkspaceOperation(pending, async () => {
      setBusy(true);
      try { await action(); }
      finally { setBusy(false); }
    }).catch((cause) => notifyTransient("error", cause instanceof Error ? cause.message : String(cause)));
  }
  function choose(dropped?: string[]) {
    run(async () => {
      const paths = dropped ?? await open({ title: "Оберіть БЧС екіпажів за одну дату", filters, directory: false, multiple: true });
      if (!paths) return;
      const next = await addCrewFiles(files, Array.isArray(paths) ? paths : [paths],
        (path) => invoke<CrewWorkbook>("import_crew_bcs", { path }));
      if (next === files) notifyTransient("warning", "Ці файли вже є у зведенні.");
      else changeFiles(next);
    });
  }
  useNativeFileDrop(active && native, (event) => {
    const action = nativeFileDropAction(event, !!pending.current);
    setDragging(action.dragging);
    if (action.paths?.length) choose(action.paths);
  });
  function exportFile() {
    if (!canExport) return;
    run(async () => {
      const path = await save({ title: "Зберегти зведений БЧС екіпажів", filters, defaultPath: crewSummaryName(unit, date) });
      if (!path) return;
      const request = { unitName: unit, footerLabel, reportDate: date,
        sections: model.sections, outputPath: crewSummaryOutput(path, files) };
      const saved = await invoke<string>("export_crew_bcs", { request });
      notifyTransient("success", "Зведений БЧС екіпажів збережено у " + saved);
    });
  }

  return <section className={"cs-workspace" + (dragging ? " dragging" : "")} aria-label="Зведення БЧС екіпажів">
    {!files.length ? <div className="empty-panel">
      <FileSpreadsheet size={40} aria-hidden="true" />
      <h2>{dragging ? "Відпустіть файли тут" : "Додайте БЧС екіпажів"}</h2>
      <p>Оберіть або перетягніть файли «БЧС Екіпажі» у форматі XLSX за одну дату.</p>
      <p>Екіпажі підрозділів зведуться за смугами. Неактивні й ті, що формуються, будуть в окремій таблиці.</p>
      <button className="primary-button" disabled={!native || busy} onClick={() => choose()}>
        {busy ? <LoaderCircle size={17} className="spin" /> : <FilePlus2 size={17} />}Обрати БЧС екіпажів
      </button>
    </div> : <>
      <div className="cs-controls">
        <div className="cs-row">
          <label>Дата БЧС<input aria-label="Дата БЧС екіпажів" type="date" min="2000-01-01" max="2200-12-31"
            value={date} disabled={busy || !!knownDate} onChange={(event) => { setManualDate(event.target.value); setConfirmedDate(false); }} /></label>
          <label>Коротка назва батальйону<input value={name ?? model.suggestedName} maxLength={250}
            required disabled={busy || model.conflict} placeholder="Наприклад, 000 ББпС"
            onChange={(event) => setName(event.target.value)} /></label>
          <label>Коротка назва полку<input value={regimentName} maxLength={250} disabled={busy}
            placeholder="Для підсумку екіпажів" onChange={(event) => onRegimentChange(event.target.value)} /></label>
          <button className="crew-button" onClick={() => choose()} disabled={busy}><FilePlus2 size={16} />Додати XLSX</button>
          <button className="crew-button icon" aria-label="Очистити список БЧС екіпажів" title="Очистити список"
            disabled={busy} onClick={() => changeFiles([])}><Trash2 size={16} /></button>
          <button className="crew-button primary" disabled={!canExport} onClick={exportFile}>
            {busy ? <LoaderCircle size={16} className="spin"/> : <Download size={16}/>}Зберегти зведення XLSX
          </button>
        </div>
        {model.conflict ? <div className="cs-warning" role="alert">
          У файлах вказано різні батальйони. Залиште у зведенні підрозділи одного батальйону.
        </div> : (!unit || unit.length > 250) && <div className="cs-warning" role="status">
          Вкажіть коротку назву батальйону до 250 символів. Вона з’явиться перед назвою кожного підрозділу.
        </div>}
        {model.unknownStrips > 0 && <div className="cs-warning" role="status">
          Рядків із невідомою смугою — {model.unknownStrips}. Вони потрапили до групи «Смугу не вказано».
          Щоб указати смугу, виберіть її в БЧС ОС і повторно експортуйте БЧС екіпажів.
        </div>}
        <div className="cs-stats" role="status">
          {hasPersonnel && <label className="report-option" title="Додати наявний у файлах особовий склад до таблиці й Excel">
            <input type="checkbox" checked={includePersonnel} disabled={busy}
              onChange={(event) => { setWithPersonnel(event.target.checked); setConfirmedRows(false); }} />З ОС
          </label>}
          <span>Підрозділів <b>{model.units.length}</b></span><span>Екіпажів <b>{model.active + model.compact}</b></span>
          <span>Працюють <b>{model.active}</b></span><span>Формуються або неактивні <b>{model.compact}</b></span>
          <span>Позицій <b>{model.positions}</b></span>
          {model.missingReadiness > 0 && <span>Без визначеної готовності <b>{model.missingReadiness}</b></span>}
          {model.duplicates > 0 && <span>Пропущено однакових рядків <b>{model.duplicates}</b></span>}
        </div>
        <details className="cs-files" open>
          <summary>Файли підрозділів · {files.length}</summary>
          <ol>{files.map((file, i) => <li key={file.path}>
            <span title={file.path}>{file.fileName}{!file.date && <strong> · дата не визначена</strong>}</span>
            <small>Екіпажів {file.workbook.sections.reduce((count, section) => count + section.rows.length, 0)}</small>
            <button className="crew-button icon" aria-label={"Вище · " + file.fileName} disabled={busy || i === 0}
              onClick={() => setFiles(moveUnit(files, i, i - 1))}><ArrowUp size={15}/></button>
            <button className="crew-button icon" aria-label={"Нижче · " + file.fileName} disabled={busy || i + 1 === files.length}
              onClick={() => setFiles(moveUnit(files, i, i + 1))}><ArrowDown size={15}/></button>
            <button className="crew-button icon" aria-label={"Прибрати · " + file.fileName} disabled={busy}
              onClick={() => changeFiles(files.filter((item) => item !== file))}><X size={15}/></button>
          </li>)}</ol>
        </details>
        {missingDate && <label className="cs-warning report-option">
          <input type="checkbox" checked={confirmedDate} disabled={busy || !validCrewDate(date)}
            onChange={(event) => setConfirmedDate(event.target.checked)} />
          {validCrewDate(date) ? "Підтверджую, що всі файли без дати в назві також за " + displayCrewDate(date) : "Вкажіть дату БЧС для файлів без дати в назві."}
        </label>}
        {!!model.warnings.length && <div className="cs-warning">
          <ul>{model.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
          <label className="report-option"><input type="checkbox" checked={confirmedRows} disabled={busy}
            onChange={(event) => setConfirmedRows(event.target.checked)}/>Залишити всі відмінні записи цих екіпажів у зведенні</label>
        </div>}
      </div>
      {model.sections.map((section, index) => <CrewSummaryTable section={section} key={index} />)}
      {model.sections.length > 0 && <strong className="crew-bcs-footer">{footerLabel}</strong>}
    </>}
  </section>;
}
