import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Check, ChevronLeft, ChevronRight, CircleAlert, FileSpreadsheet, FileText, FolderOpen, LoaderCircle, LockKeyhole,
  Plus, Search, ShieldCheck, Trash2, UploadCloud, X,
} from "lucide-react";
import { checkSize, copyName, exportPayload, processLocally, replaceTextDoc } from "./anonSession";
import { kindLabels, type AnonKind, type AnonResult, type Retained, type Rule, type SourceFile } from "./anonTypes";
import { notifyTransient } from "./notifications";
import { useNativeFileDrop } from "./useNativeFileDrop";
import { registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";
import "./anonymizer.css";

const extensions = ["docx", "doc", "xlsx", "csv", "tsv", "txt"];
const keys = Object.keys(kindLabels) as AnonKind[];
const pageSize = 80;
const errorText = (e: unknown) => e instanceof Error ? e.message : typeof e === "string" ? e : "Не вдалося виконати операцію.";
type Saved = { directory: string; names: string[]; count: number; opened: boolean };
type Session = { files: SourceFile[]; rules: Rule[]; processed?: AnonResult };
const empty = (): Session => ({ files: [], rules: [] });

function Preview({ source, result, select }: { source: SourceFile; result: AnonResult["files"][number]; select: (text: string, selected?: Retained) => void }) {
  const [original, setOriginal] = useState(false);
  const [sheet, setSheet] = useState(0);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const table = source.kind === "table";
  const rows = (original ? source : result).sheets[sheet];
  const needle = query.toLocaleLowerCase("uk").trim();
  const indices = rows.flatMap((row, i) => !needle || row.some((cell) => cell.toLocaleLowerCase("uk").includes(needle)) ? [i] : []);
  const pages = Math.max(1, Math.ceil(indices.length / pageSize));
  const current = Math.min(page, pages - 1);
  const visible = indices.slice(current * pageSize, (current + 1) * pageSize);
  function captureSelection() {
    const selection = window.getSelection();
    const value = selection?.toString().trim();
    if (!selection?.rangeCount || !value || value.length > 500 || /[\n\t]/u.test(value)) return;
    const range = selection.getRangeAt(0);
    const td = range.startContainer.parentElement?.closest<HTMLTableCellElement>("td[data-row]");
    if (td && range.startContainer === range.endContainer && range.startContainer.nodeType === Node.TEXT_NODE) {
      const start = range.startOffset + range.toString().indexOf(value);
      select(value, { s: sheet, r: Number(td.dataset.row), c: Number(td.dataset.col), start, end: start + value.length });
    } else select(value);
  }
  return <>
    <div className="az-viewbar">
      <div className="az-segment" aria-label="Вміст">
        <button aria-pressed={!original} onClick={() => { setOriginal(false); setQuery(""); }}>Копія</button>
        <button aria-pressed={original} onClick={() => { setOriginal(true); setQuery(""); }}>Оригінал</button>
      </div>
      {source.sheets.length > 1 && <select value={sheet} aria-label="Аркуш" onChange={(e) => { setSheet(+e.target.value); setPage(0); }}>
        {source.sheets.map((_, i) => <option key={i} value={i}>{source.source?.format === "xlsx" && i === source.sheets.length - 1 ? "Назви аркушів та інший текст" : "Аркуш " + (i + 1)}</option>)}
      </select>}
      <label className="az-search"><Search size={15}/><input type="search" autoComplete="off" aria-label="Знайти в перегляді" placeholder="Пошук у тексті" value={query}
        onChange={(e) => { setQuery(e.target.value); setPage(0); }} /></label>
      <span className="az-grow" />
      {pages > 1 && <>
        <button className="az-icon" aria-label="Попередні рядки" disabled={!current} onClick={() => setPage(current - 1)}><ChevronLeft size={16}/></button>
        <small>{current + 1} / {pages}</small>
        <button className="az-icon" aria-label="Наступні рядки" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}><ChevronRight size={16}/></button>
      </>}
    </div>
    {original && <div className="az-note az-warning">Оригінал містить чутливі дані. Виділіть пропущене значення, щоб додати заміну для всього пакета.</div>}
    <div className="az-scroll" key={sheet + ":" + current + ":" + needle} onMouseUp={original ? captureSelection : undefined}>
      {!visible.length && <div className="az-note">Збігів не знайдено.</div>}
      {!!visible.length && <table className={table ? "az-table" : "az-doc"} aria-label={original ? "Текст оригіналу" : "Текст копії"}>
        <tbody>{visible.map((i) => <tr key={i}>
          <th scope="row">{i + 1}</th>
          {rows[i].map((cell, j) => {
            const changed = cell !== source.sheets[sheet][i][j];
            return <td key={j} data-row={i} data-col={j} className={changed && !original ? "az-edited" : ""}>{cell || "\u00a0"}</td>;
          })}
        </tr>)}</tbody>
      </table>}
    </div>
  </>;
}

export default function AnonymizerApp() {
  const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const [session, setSession] = useState<Session>(empty);
  const { files, rules, processed } = session;
  const [selected, setSelected] = useState(0);
  const [reviewed, setReviewed] = useState(new Set<number>());
  const [drag, setDrag] = useState(false);
  const [working, setWorking] = useState("");
  const [manual, setText] = useState("");
  const [selection, setSelection] = useState<Retained>();
  function setManual(value: string, selected?: Retained) { setText(value); setSelection(selected); }
  const [kind, setKind] = useState<AnonKind>("other");
  const [errors, setErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState<Saved>();
  const pending = useRef<Promise<void> | null>(null);
  const controller = useRef<AbortController>();
  const [revision, setRevision] = useState(0);
  const busy = !!working;
  const preview = processed?.files[selected];
  const source = files[selected];
  const textOnly = source?.source?.docMode === "text";
  const retained = source?.retained ?? [];
  const canKeep = selection && preview?.edits.some((edit) =>
    edit.text && !/^[ \n]?Пункт \d+(?:\nПункт \d+)*$/u.test(edit.text)
    && edit.s === selection.s && edit.r === selection.r && edit.c === selection.c
    && edit.start < selection.end && selection.start < edit.end);
  const approved = !!processed && reviewed.size === files.length && !manual.trim();
  useEffect(() => {
    const off = registerWorkspaceFlush(async () => { await pending.current; });
    return () => { off(); controller.current?.abort(); };
  }, []);
  function report(error: unknown) { notifyTransient("error", errorText(error)); }

  function clear() {
    setSession(empty()); setSaved(undefined); setErrors([]); setManual(""); setReviewed(new Set()); setSelected(0); setKind("other");
  }
  async function process(input: Session, focus: number, signal: AbortSignal) {
    if (!input.files.length) { clear(); return; }
    checkSize(input.files);
    setWorking("Пошук чутливих даних…");
    const result = await processLocally(input.files, input.rules, (n) =>
      setWorking((n <= input.files.length ? "Аналіз" : "Заміна") + " · " + (n <= input.files.length ? n : n - input.files.length) + " з " + input.files.length), signal);
    if (signal.aborted) return;
    setSession({ ...input, processed: result });
    setSelected(Math.min(focus, input.files.length - 1));
    setReviewed(new Set()); setSaved(undefined); setRevision((i) => i + 1);
    if (input.rules !== rules && input.rules.length >= rules.length) setManual("");
  }
  function task(run: (signal: AbortSignal) => Promise<void>) {
    if (controller.current || pending.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setWorking("Підготовка…");
    void run(abort.signal).catch((e) => { if (!abort.signal.aborted) report(e); }).finally(() => {
      setWorking(""); controller.current = undefined;
    });
  }
  function add(paths?: string[]) {
    if (!native || busy) return;
    task(async (signal) => {
      const chosen = paths ?? await open({ title: "Документи для знеособлення", multiple: true, filters: [{ name: "Документи й таблиці", extensions }] });
      if (!chosen || signal.aborted) return;
      const incoming = [...new Set(Array.isArray(chosen) ? chosen : [chosen])];
      if (incoming.length + files.length > 100) throw new Error("В одному пакеті може бути до 100 файлів.");
      const accepted = files.slice();
      const problems: string[] = [];
      for (const [i, path] of incoming.entries()) {
        if (signal.aborted) return;
        setWorking("Читання · " + (i + 1) + " з " + incoming.length);
        const name = path.split(/[\\/]/u).at(-1)!;
        try {
          const data = await invoke<Omit<SourceFile, "name">>("anon_read", { path });
          checkSize([...accepted, data]);
          accepted.push({ ...data, name });
        } catch (error) {
          problems.push(name + " — " + errorText(error));
        }
      }
      if (signal.aborted) return;
      setErrors(problems);
      if (accepted.length > files.length) await process({ files: accepted, rules }, files.length, signal);
    });
  }
  function chooseDocx() {
    if (!native || busy || !textOnly) return;
    task(async (signal) => {
      const path = await open({ title: "Замінити DOC документом із оформленням", multiple: false,
        filters: [{ name: "Документ Word", extensions: ["docx"] }] });
      if (!path || signal.aborted) return;
      setWorking("Читання DOCX…");
      const data = await invoke<Omit<SourceFile, "name">>("anon_read", { path });
      if (signal.aborted) return;
      const next = replaceTextDoc(files, selected, { ...data, name: path.split(/[\\/]/u).at(-1)! });
      // process commits the new batch only after all files have succeeded.
      await process({ files: next, rules }, selected, signal);
      if (signal.aborted) return;
      setSelection(undefined);
      notifyTransient("success", "DOC замінено на DOCX. Перевірте копії ще раз.");
    });
  }
  useNativeFileDrop(native && !busy, (event) => {
    setDrag(event.type === "over" || event.type === "enter");
    if (event.type === "drop") add(event.paths);
  });
  function change(patch: Partial<Session>, index = selected) {
    task((signal) => process({ ...session, ...patch }, index, signal));
  }
  function keep(ranges: Retained[]) {
    const next = files.slice();
    next[selected] = { ...source, retained: ranges };
    setManual("");
    change({ files: next });
  }
  function save() {
    if (!processed || !approved || pending.current || busy) return;
    setWorking("Виберіть папку…");
    void trackWorkspaceOperation(pending, async () => {
      const directory = await open({ title: "Виберіть папку для збереження копій", directory: true, multiple: false });
      if (!directory) return;
      setWorking("Створення тестових документів…");
      const output = await invoke<Saved>("anon_export", { request: exportPayload(processed, reviewed, directory, files) });
      setSaved(output);
      notifyTransient("success", "Створено копій · " + output.count);
    }).catch(report).finally(() => setWorking(""));
  }
  function check(checked: boolean) {
    const next = new Set(reviewed);
    if (checked) next.add(selected); else next.delete(selected);
    setReviewed(next);
  }
  const next = files.findIndex((_, i) => !reviewed.has(i));
  return <main className="az-app" spellCheck={false}>
    <header className="az-top">
      <div className="az-logo"><ShieldCheck size={25}/></div>
      <div><h1>Знеособлення документів</h1><span className="az-local"><LockKeyhole size={12}/>Локальна обробка · без надсилання файлів</span></div>
      <span className="az-grow" />
      <button className="az-btn" disabled={busy || !native} onClick={() => add()}><Plus size={17}/>Додати файли</button>
      <button className="az-btn az-primary" disabled={busy || !approved} onClick={save}><FolderOpen size={17}/>Зберегти копії{files.length > 0 && " · " + files.length}</button>
    </header>
    {!!errors.length && <div className="az-problems" role="alert">
      <button className="az-icon" aria-label="Закрити сповіщення" onClick={() => setErrors([])}><X size={17}/></button>
      <strong>Пропущено файлів · {errors.length}</strong>
      {errors.map((message,i) => <div key={i}>{message}</div>)}
    </div>}
    {saved && <div className="az-note az-success">Копії збережено у папці «{saved.directory}». {saved.opened ? "" : "Не вдалося автоматично відкрити папку."}</div>}
    <div className="az-body" ref={(node) => { if (node) node.inert = busy; }}>
      <aside className="az-aside">
        <section>
          <h2>Точкові заміни</h2>
          <p>Змінюються імена й назви, координати, номери розпоряджень та АРМ. У вильотах окремо замінюються тип, назва й серійний номер БпЛА. Дати, час, кількість і текст завдань зберігаються.</p>
          <p>У пункті 7 ПБД назви узгоджуються з текстом, кількості зберігаються. У пункті 8 кожне питання замінюється рядком «Пункт 1», «Пункт 2» тощо.</p>
          <p>У перегляді видно текст. Оформлення перевірте у збереженій копії.</p>
        </section>
        <section className="az-files">
          <div className="az-row"><h2>Файли · {files.length}</h2>
            {!!files.length && <button className="az-link" onClick={clear}>Очистити</button>}</div>
          {!files.length && <p>Додайте пов’язані документи разом. Однакові значення отримають спільні тестові позначки.</p>}
          {files.map((file, i) => <div key={i} className={"az-file" + (i === selected ? " az-active" : "")}>
            <button className="az-file-main" onClick={() => { setSelection(undefined); setSelected(i); }} aria-current={i === selected ? "true" : undefined}>
              {reviewed.has(i) ? <Check size={17} className="az-ok"/> : file.kind === "table" ? <FileSpreadsheet size={17}/> : <FileText size={17}/>}
              <span title={file.name}>{file.name}</span>
              {file.source?.docMode === "text" && <small className="az-txt-tag">Лише TXT</small>}
            </button>
            <button className="az-icon" aria-label={"Вилучити з пакета " + file.name} onClick={() => change({ files: files.filter((_, j) => j !== i) }, selected > i ? selected - 1 : selected)}><X size={15}/></button>
          </div>)}
        </section>
        {!!files.length && <section>
          <h2>Додаткові заміни</h2>
          <p>Виділіть текст в оригіналі або впишіть значення. Заміна діє на весь пакет. Щоб скасувати одну заміну, виділіть відповідне слово в оригіналі.</p>
          <form className="az-rules" autoComplete="off" onSubmit={(e) => {
            e.preventDefault();
            const text = manual.trim();
            if (!text || !/[\p{L}\p{N}]/u.test(text)) { report("Вкажіть текст або номер."); return; }
            change({ rules: [...rules.filter((r) => r.text.toLowerCase() !== text.toLowerCase()), { text, kind }] });
          }}>
            <input aria-label="Що замінити" value={manual} maxLength={500} placeholder="Значення з документа" onChange={(e) => setManual(e.target.value)}/>
            <select value={kind} aria-label="Категорія заміни" onChange={(e) => setKind(e.target.value as AnonKind)}>
              {keys.map((key) => <option key={key} value={key}>{kindLabels[key]}</option>)}
            </select>
            <button className="az-btn" disabled={!manual.trim()}>Замінити</button>
          </form>
          {selection && canKeep && <button className="az-link" onClick={() => keep([...retained, selection])}>
            Залишити тут як в оригіналі
          </button>}
          {manual.trim() && <p role="status">Перед збереженням підтвердьте дію або <button className="az-link" onClick={() => setManual("")}>очистьте поле</button>.</p>}
          {retained.length > 0 && <p>Залишено без заміни в цьому файлі</p>}
          {retained.map((range, i) => <div key={i} className="az-row az-rule">
            <span>Арк. {range.s + 1}, рядок {range.r + 1}, клітинка {range.c + 1}</span>
            <button className="az-link" onClick={() => keep(retained.filter((_, j) => j !== i))}>Відновити заміну</button>
          </div>)}
          {rules.map((rule, i) => <div key={i} className="az-row az-rule">
            <span title={rule.text}>{rule.text}</span>
            <small>{processed?.rulesMatched[i] || "Не знайдено"}</small>
            <button className="az-icon" aria-label={"Видалити заміну " + (i+1)} onClick={() => change({ rules: rules.filter((_, j) => j !== i) })}><Trash2 size={14}/></button>
          </div>)}
        </section>}
        <p className="az-memory">Після закриття вікна список і правила замін очищаються. Оригінали залишаються на диску без змін.</p>
      </aside>
      {!preview || !processed ? <section className="az-empty">
        <div><UploadCloud size={42} strokeWidth={1.5}/><h2>Перетягніть документи й таблиці сюди</h2>
          <p>БР, ПБД, ЖБД, списки та довідки у форматах DOC, DOCX, XLSX, CSV, TSV або TXT.</p>
          <button className="az-btn az-primary" disabled={!native} onClick={() => add()}><FolderOpen size={16}/>Вибрати файли</button>
          <small>{native ? "Копії зберігаються безпосередньо у вибраній папці. Наявні файли залишаться без змін." : "Для роботи з локальними файлами відкрийте настільний застосунок."}</small>
        </div>
      </section> : <section className="az-main">
        <div className="az-preview-title"><div className="az-row"><h2>{saved?.names?.[selected] ?? copyName(preview.kind, selected, source.source?.format, source.copyTitle)}</h2>
          <span className="az-grow"/><small>Перевірено · {reviewed.size} з {files.length}</small>
        </div>
        {textOnly && <div className="az-txt-notice az-warning">
          <div><strong>DOC · лише основний текст</strong>
            <div>Зберегти можна тільки TXT без оформлення, зображень і колонтитулів. Для оформлення збережіть оригінал у Word як DOCX і виберіть його тут.</div>
          </div>
          <button className="az-btn az-primary" disabled={!native || busy} onClick={chooseDocx}>Вибрати DOCX</button>
        </div>}
        <div className="az-counts">
          {keys.map((key) => preview.counts[key] && <span key={key}>{kindLabels[key]} · {preview.counts[key]}</span>)}
          {preview.counts.issues && <span>Питання у п. 8 · {preview.counts.issues}</span>}
          {!Object.keys(preview.counts).length && <strong>Автоматичних замін немає. Звірте весь текст.</strong>}
        </div>
        {!!files[selected].warnings.length && <details key={selected} open><summary>Особливості файла</summary>
          {files[selected].warnings.map((w, i) => <p key={i}>{w}</p>)}</details>}
        </div>
        <Preview key={revision + "-" + selected} source={files[selected]} result={preview} select={setManual}/>
        <div className="az-review">
          <div><CircleAlert size={16}/>{textOnly
            ? "Звірте текст з оригіналом. У TXT можуть бути відсутні окремі частини документа."
            : "Звірте всі аркуші, імена, підписи й останню сторінку. Перевірте також зображення та контакти перед передаванням."}</div>
          <div className="az-row">
            <label><input type="checkbox" checked={reviewed.has(selected)} onChange={(e) => check(e.target.checked)}/>
              {textOnly ? "Я перевірив текст і погоджуюся зберегти TXT без оформлення" : "Я перевірив цю копію"}</label>
            {reviewed.has(selected) && next >= 0 && <button className="az-btn" onClick={() => { setSelection(undefined); setSelected(next); }}>Наступний файл<ChevronRight size={16}/></button>}
          </div>
        </div>
      </section>}
    </div>
    {(drag || busy) && <div className="az-overlay" role="status">{busy ? <LoaderCircle size={28} className="spin"/> : <UploadCloud size={32}/>}
      {busy ? working : "Відпустіть файли для локальної обробки"}
      {controller.current && <button className="az-btn" onClick={() => controller.current?.abort()}>Скасувати</button>}
    </div>}
  </main>;
}
