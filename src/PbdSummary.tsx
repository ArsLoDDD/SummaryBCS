import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, Download, FilePlus2, FileText, LoaderCircle, Pencil, RefreshCw, RotateCcw, X } from "lucide-react";
import { displayCrewDate } from "./crewRegister";
import CustomSelect from "./CustomSelect";
import { EditorDialog } from "./EditorDialog";
import { moveUnit } from "./model";
import { notifyTransient } from "./notifications";
import { PbdSummaryPreview } from "./PbdSummaryPreview";
import {
  changeSources, editSection, generateParts, importPbdBatch, newPbdSummary, renameSource, roleTitle,
  BATTALION_FIELDS, type BattalionKey, SUMMARY_FIELDS, summaryDocument, summaryFileName, summaryNumber, type PartResult, type PbdSummaryState, type SummaryHeader,
} from "./pbdSummaryModel";
import { nativeFileDropAction } from "./summaryFiles";
import { useNativeFileDrop } from "./useNativeFileDrop";
import { errorText, usePbdSummaryDraft } from "./usePbdSummaryDraft";
import { registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";
import "./pbdSummary.css";

const WORD_INPUT = [{ name: "Документ Word", extensions: ["docx", "doc"] }];
const DOCX = [{ name: "Документ Word", extensions: ["docx"] }];
type FormKey = keyof SummaryHeader;
type Tab = "files" | "details" | "content" | "sign";
type Dialog = "reset" | "check" | "revert" | { action: "rename" | "remove"; index: number };
type Props = { state: PbdSummaryState; update: (state: PbdSummaryState) => void };

const exportFields = ["recipient", "number", "shortName", "battalion", "regiment", "locality",
  "commanderRank", "commanderName", "chiefRank", "chiefName", "author", "fileNumber", "workstation"] as const;
export function missingSummaryFields(header: SummaryHeader) {
  return exportFields.filter((key) => key === "number" || key === "fileNumber" || key === "workstation"
    ? !summaryNumber(header[key]) : !header[key].trim()).map((key) => SUMMARY_FIELDS[key]);
}

function HeaderFields({ state, update, sign }: Props & { sign: boolean }) {
  const h = state.header;
  const field = (key: FormKey, wide = false, placeholder = "") =>
    <label className={wide ? "ps-wide" : undefined}>{SUMMARY_FIELDS[key]}
      <input maxLength={key === "shortName" ? 96 : 500} value={h[key]} placeholder={placeholder}
        onChange={(e) => {
          const header = { ...h, [key]: e.target.value };
          const affected = key === "shortName" ? ["2", "3.3"] : key === "battalion" ? ["2"] : [];
          const review = [...new Set([...state.review, ...affected.filter((id) => state.overrides[id] !== undefined)])];
          update({ ...state, header, review });
        }} />
    </label>;
  return <div className="ps-grid">
    {sign ? <>
      <h3 className="ps-wide">Командир батальйону</h3>
      {field("commanderRole", true, roleTitle(h, "commander"))}{field("commanderRank")}{field("commanderName")}
      <h3 className="ps-wide">Начальник штабу</h3>
      {field("chiefRole", true, roleTitle(h, "chief"))}{field("chiefRank")}{field("chiefName")}
      <h3 className="ps-wide">Остання сторінка</h3>
      {field("author", true)}{field("fileNumber")}{field("workstation")}{field("reference", true)}
    </> : <>
      <h3 className="ps-wide">Реквізити зведеного ПБД</h3>
      {field("recipient", true, "Командиру …")}{field("number")}{field("shortName")}
      {field("battalion", true)}{field("regiment")}{field("locality")}
      <p className="ps-hint ps-wide">Дату взято із заголовків донесень. Назви автоматично підставляються у підписи, доки ви не вкажете власні посади.</p>
    </>}
  </div>;
}

function BattalionFields({ state, update, part }: Props & { part: PartResult }) {
  const { periods, absentRows, id } = part;
  const fields = (Object.keys(BATTALION_FIELDS) as BattalionKey[]).filter((key) => BATTALION_FIELDS[key][0] === id);
  return <>
    {!!fields.length && <div className="ps-battalion">
      <h3>Дані батальйону</h3>
      {fields.map((key) => {
        const [, label, placeholder] = BATTALION_FIELDS[key];
        return <label key={key}>{label}
          <textarea rows={2} placeholder={placeholder} maxLength={200000} value={state.battalionData?.[key] ?? ""}
            onChange={(e) => update({ ...state, battalionData: { ...state.battalionData, [key]: e.target.value } })}/>
        </label>;
      })}
    </div>}
    {periods.map(({ index, unit, original, expected, confirmed }) => <label key={index} className="ps-confirm">
      <input type="checkbox" checked={confirmed} onChange={(e) => {
        const sources = state.sources.map((s, i) => i === index
          ? { ...s, confirmedPeriod: { ...s.confirmedPeriod, [id]: e.target.checked } } : s);
        update({ ...state, sources });
      }}/>
      <span>{unit} · в оригіналі {original}. Підтверджую, що ці дані стосуються {expected}.</span>
    </label>)}
    {!!absentRows && <label className="ps-confirm">
      <input type="checkbox" checked={!!state.zeroAbsent?.[id]} onChange={(e) =>
        update({ ...state, zeroAbsent: { ...state.zeroAbsent, [id]: e.target.checked } })}/>
      <span>Врахувати 0 за відсутні рядки окремих підрозділів ({absentRows}). Вказані числа збережуться.</span>
    </label>}
  </>;
}

function PartEditor({ state, update, parts, index, select, revert }: Props & {
  parts: PartResult[]; index: number; select: (i: number) => void; revert: () => void;
}) {
  const { id, label, auto, warning, summed } = parts[index];
  const changed = Object.hasOwn(state.overrides, id);
  const review = state.review.includes(id);
  return <>
    <div className="ps-row ps-navigation">
      <button className="crew-button icon" disabled={!index} aria-label="Попередній розділ" onClick={() => select(index - 1)}><ChevronLeft size={16}/></button>
      <CustomSelect ariaLabel="Розділ зведеного ПБД" value={id} portal
        options={parts.map((p) => ({ value: p.id, label: p.id + ". " + p.label + (state.review.includes(p.id) || (p.warning && state.overrides[p.id] === undefined) ? " · перевірити" : state.overrides[p.id] !== undefined || state.additions[p.id] ? " · змінено" : "") }))}
        onChange={(key) => select(parts.findIndex((p) => p.id === key))} />
      <button className="crew-button icon" disabled={index === parts.length - 1} aria-label="Наступний розділ" onClick={() => select(index + 1)}><ChevronRight size={16}/></button>
    </div>
    <div className="ps-section" key={id}>
      {(id === "7" || id === "8") && <label>Вступний рядок за шаблоном
        <input maxLength={500} value={state.introductions[id]} placeholder="Без вступного рядка"
          onChange={(e) => update({ ...state, introductions: { ...state.introductions, [id]: e.target.value } })}/>
      </label>}
      {review && <div className="ps-warning">Джерела змінилися. Зіставте ручну редакцію з новим текстом.
        <details><summary>Оновлений текст із підрозділів</summary><pre>{auto || "Немає тексту"}</pre></details>
        <button className="crew-button" onClick={() => update({ ...state, review: state.review.filter((key) => key !== id) })}><Check size={15}/>Залишити мою редакцію</button>
      </div>}
      {warning && !changed && <p className="ps-warning">{warning}</p>}
      {!changed && <BattalionFields state={state} update={update} part={parts[index]}/>}
      <div className="ps-row">
        <h3>{changed ? "Ручна редакція" : summed ? "Підсумовано за підрозділами" : id === "10" ? "Текст батальйону" : "Зведений текст"}</h3>
        {changed && <button className="ps-link" onClick={revert}><RotateCcw size={14}/>Повернути автоматичний текст</button>}
      </div>
      <textarea className="ps-text" aria-label={`Текст ${id}. ${label}`} value={state.overrides[id] ?? auto}
        placeholder="Введіть текст розділу" maxLength={2_000_000}
        onChange={(e) => update(editSection(state, id, e.target.value === auto ? undefined : e.target.value))} />
      <label>Доповнення батальйону
        <textarea rows={4} aria-label={`Доповнення до пункту ${id}`} value={state.additions[id] ?? ""}
          placeholder="Текст після відомостей підрозділів" maxLength={200000}
          onChange={(e) => update({ ...state, additions: { ...state.additions, [id]: e.target.value } })} />
      </label>
      <p className="ps-hint">Доповнення збережеться, якщо додати або замінити файл. Після зміни основного тексту розділ переходить у ручний режим.</p>
      {(id !== "10" || state.sources.some((s) => s.sections["10"])) && <details className="ps-originals">
        <summary>Текст із вихідних донесень ({state.sources.length})</summary>
        {state.sources.map((s) => <div key={s.fingerprint}><strong>{s.unit}</strong><pre>{s.sections[id] || "Немає тексту"}</pre></div>)}
      </details>}
    </div>
  </>;
}

export default function PbdSummary({ active }: { active: boolean }) {
  const { state, update, loaded, status, native, retry, flush } = usePbdSummaryDraft(active);
  const { sources, header } = state;
  const [tab, setTab] = useState<Tab>("files");
  const [index, setIndex] = useState(0);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [name, setName] = useState("");
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const pending = useRef<Promise<void> | null>(null);
  const parts = useMemo(() => generateParts(state), [state]);
  const report = useMemo(() => summaryDocument(state, parts), [state, parts]);
  const ready = native && loaded && !busy;
  const date = sources[0]?.date;
  const labels: Record<Tab, string> = { files: `Підрозділи (${sources.length})`, details: "Реквізити", content: "Розділи", sign: "Підписи" };
  const missing = missingSummaryFields(header);
  const issues = parts.filter((p) => p.warning && !Object.hasOwn(state.overrides, p.id));
  const hasContent = !!date || !!state.heldDate || !!header.number || !!Object.keys(state.overrides).length || Object.values(state.additions).some(Boolean);
  useEffect(() => registerWorkspaceFlush(async () => { await pending.current; await flush(); }), [flush]);
  function run(action: () => Promise<void>) {
    if (pending.current || !ready) return;
    setBusy(true);
    void trackWorkspaceOperation(pending, action)
      .catch((err) => notifyTransient("error", errorText(err))).finally(() => setBusy(false));
  }
  function add(paths?: string[], replace?: number) {
    run(async () => {
      const files = paths ?? await open({ directory: false, multiple: replace === undefined, filters: WORD_INPUT,
        title: replace === undefined ? "Додати ПБД підрозділів за одну дату" : "Замінити ПБД підрозділу" });
      if (!files || !files.length) return;
      const next = await importPbdBatch(state, Array.isArray(files) ? files : [files],
        (path) => invoke("pbd_summary_import", { path }), replace);
      update(next);
      await flush();
      setTab("files");
      setShowPreview(false);
      if (replace === undefined) notifyTransient("success", `Додано донесень — ${next.sources.length - sources.length}. За ${displayCrewDate(next.sources[0].date)}.`);
      else notifyTransient("success", "Донесення замінено.");
    });
  }
  useNativeFileDrop(active && ready && !dialog, (event) => {
    const action = nativeFileDropAction(event, !!pending.current);
    setDragging(action.dragging);
    if (action.paths?.length) add(action.paths);
  });
  useEffect(() => { if (!active || !ready) setDragging(false); }, [active, ready]);
  function exportDoc() {
    run(async () => {
      const outputPath = await save({ title: "Зберегти зведений ПБД", filters: DOCX, defaultPath: summaryFileName(state) });
      if (!outputPath) return;
      if (sources.some((s) => s.path === outputPath)) throw new Error("Збережіть зведення окремо від ротних документів.");
      const path = await invoke<string>("pbd_summary_export", { document: report, outputPath, sourcePaths: sources.map((s) => s.path) });
      notifyTransient("success", "Зведене донесення збережено у " + path);
    });
  }
  function jump(id: string) { setShowPreview(false); setTab("content"); setIndex(parts.findIndex((p) => p.id === id)); }
  function requestExport() {
    if (state.review.length) {
      jump(state.review[0]);
      notifyTransient("warning", "Після зміни джерел перевірте розділи з ручними правками.");
    } else if (missing.length || issues.length || sources.some((s) => s.warnings.length)) setDialog("check");
    else exportDoc();
  }
  function confirm() {
    try {
      if (dialog === "reset") { update(newPbdSummary(header)); setShowPreview(false); setIndex(0); setTab("files"); }
      else if (dialog === "check") exportDoc();
      else if (dialog === "revert") update(editSection(state, parts[index].id, undefined));
      else if (dialog?.action === "rename") update(renameSource(state, dialog.index, name));
      else if (dialog?.action === "remove") update(changeSources(state, sources.filter((_, i) => i !== dialog.index)));
      setDialog(null);
    } catch (error) { notifyTransient("error", errorText(error)); }
  }
  if (!active) return null;
  return <section role="tabpanel" className={`ps-shell${dragging ? " ps-drag" : ""}${showPreview ? " ps-mobile-preview" : ""}`} aria-label="Зведення ПБД">
    <header className="ps-row ps-toolbar">
      <h2>Зведений ПБД</h2>
      {date && <time dateTime={date}>{displayCrewDate(date)}</time>}
      {busy && <LoaderCircle size={16} className="spin"/>}
      {native && status !== "failed" && <span className="ps-status">{!loaded ? "Завантаження…" : status === "saving" ? "Збереження…" : "Чернетку збережено"}</span>}
      {status === "failed" && <button className="crew-button danger" onClick={retry}><RefreshCw size={14}/>Чернетка · повторити</button>}
      <div className="ps-spacer"/>
      <button className="crew-button" disabled={!ready || !hasContent} onClick={() => setDialog("reset")}>Нове зведення</button>
      <button className="crew-button" disabled={!ready} onClick={() => add()}><FilePlus2 size={16}/>Додати ПБД</button>
      <button className="crew-button primary" disabled={!ready || !date} onClick={requestExport}><Download size={16}/>Експорт DOCX</button>
      {date && <button className="crew-button ps-toggle" onClick={() => setShowPreview(!showPreview)}>{showPreview ? "Редактор" : "Перегляд"}</button>}
    </header>
    {!date && !hasContent ? <div className="ps-empty">
      <FileText size={38} strokeWidth={1.6}/>
      <h3>Додайте донесення підрозділів за одну дату</h3>
      <p>{!native ? "Робота з файлами доступна у встановленій програмі." : !loaded && status === "failed" ? "Не вдалося прочитати чернетку. Повторіть завантаження." : "Перетягніть сюди один або кілька файлів Word (.doc, .docx). Інші підрозділи можна додати пізніше."}</p>
      <button className="crew-button primary" disabled={!ready} onClick={() => add()}><FilePlus2 size={16}/>Вибрати файли</button>
    </div> : <div className="ps-body">
      <section className="ps-controls">
        <nav className="ps-row ps-tabs" aria-label="Зведений ПБД">
          {(Object.keys(labels) as Tab[]).map((key) => <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{labels[key]}</button>)}
        </nav>
        {!!state.review.length && <button className="ps-warning ps-review" onClick={() => jump(state.review[0])}>Перевірити ручні зміни · {state.review.join(", ")}</button>}
        <div className="ps-scroll" key={tab}>
          <fieldset disabled={!ready}>
            {tab === "files" && <>
              <div className="ps-row"><h3>Донесення підрозділів</h3><span className="ps-spacer"/><span className="ps-status">{date && displayCrewDate(date)}</span></div>
              {state.heldDate
                ? <p className="ps-warning">Чернетка за {displayCrewDate(state.heldDate)}. Додайте файл за цю дату або натисніть «Нове зведення» для іншої дати.</p>
                : <p className="ps-hint">Стрілки змінюють порядок підрозділів у документі. Щоб подати уточнений файл за ту саму дату, замініть попередній.</p>}
              <ol className="ps-files">
                {sources.map((s, i) => <li key={s.fingerprint}>
                  <div className="ps-row">
                    <span className="ps-num">{i + 1}</span>
                    <div className="ps-filename"><strong>{s.unit}</strong><small title={s.path}>{s.fileName}</small></div>
                    <button className="crew-button icon" aria-label={`Перейменувати ${s.unit}`} title="Уточнити назву підрозділу" onClick={() => { setName(s.unit); setDialog({ action: "rename", index: i }); }}><Pencil size={14}/></button>
                    <button className="crew-button icon" disabled={!i} aria-label={`Вище · ${s.unit}`} title="Вище" onClick={() => update(changeSources(state, moveUnit(sources, i, i - 1)))}><ArrowUp size={15}/></button>
                    <button className="crew-button icon" disabled={i === sources.length - 1} aria-label={`Нижче · ${s.unit}`} title="Нижче" onClick={() => update(changeSources(state, moveUnit(sources, i, i + 1)))}><ArrowDown size={15}/></button>
                    <button className="crew-button icon" aria-label={`Замінити ПБД · ${s.unit}`} title="Замінити файл" onClick={() => add(undefined, i)}><RefreshCw size={14}/></button>
                    <button className="crew-button icon danger" aria-label={`Прибрати ${s.unit}`} title="Прибрати зі зведення" onClick={() => setDialog({ action: "remove", index: i })}><X size={15}/></button>
                  </div>
                  {s.warnings.map((w) => <p key={w} className="ps-warning">{w}</p>)}
                </li>)}
              </ol>
              {!!date && <>
                <div className="ps-row ps-flow">
                  <button className="crew-button" onClick={() => setTab("details")}>Реквізити</button>
                  <button className="crew-button primary" onClick={() => jump("8")}><Pencil size={15}/>Доповнити пункт 8</button>
                </div>
                {issues.filter((p) => !["1", "6.1", "6.2"].includes(p.id)).map((p) =>
                  <button key={p.id} className="ps-warning ps-review" onClick={() => jump(p.id)}>
                    {p.id}. {p.label}<span>{p.warning}</span>
                  </button>)}
                <h3>Числові поля</h3>
                {parts.filter((p) => ["1", "6.1", "6.2"].includes(p.id)).map((p) => <button key={p.id} className="ps-result" onClick={() => jump(p.id)}>
                  <span>{p.id}. {p.label}</span><small>{Object.hasOwn(state.overrides, p.id) ? "Вручну" : p.warning ? "Перевірити" : "Підсумовано"}</small><ChevronRight size={15}/></button>)}
              </>}
            </>}
            {(tab === "details" || tab === "sign") && <HeaderFields state={state} update={update} sign={tab === "sign"}/>}
            {tab === "content" && <PartEditor state={state} update={update} parts={parts} index={index} select={setIndex} revert={() => setDialog("revert")}/>}
          </fieldset>
        </div>
      </section>
      <PbdSummaryPreview report={report} native={native}/>
    </div>}
    {dialog && <EditorDialog
      title={dialog === "reset" ? "Почати нове зведення?" : dialog === "check" ? "Перевірте перед експортом" : dialog === "revert" ? "Повернути автоматичний текст?" : dialog.action === "rename" ? "Назва підрозділу" : "Прибрати донесення?"}
      submitLabel={dialog === "reset" ? "Почати нове" : dialog === "check" ? "Зберегти як є" : dialog === "revert" ? "Повернути" : dialog.action === "rename" ? "Зберегти" : "Прибрати"}
      onSubmit={(event) => { event.preventDefault(); confirm(); }} onClose={() => setDialog(null)}
      destructive={dialog === "reset" || dialog === "revert" || typeof dialog === "object" && dialog.action === "remove"}>
      {dialog === "reset" ? <p>З поточної чернетки буде прибрано файли, номер та тексти розділів. Реквізити й підписи збережуться. Експортовані документи залишаться на диску.</p>
        : dialog === "revert" ? <p>Замість ручної редакції знову буде текст із джерел. Окреме доповнення залишиться.</p>
        : dialog === "check" ? <div>
          {!!missing.length && <p>Не заповнено — {missing.join(", ")}.</p>}
          {issues.map((p) => <p key={p.id}>{p.id}. {p.warning}</p>)}
          {sources.flatMap((s) => s.warnings.map((w) => <p key={s.fingerprint + w}>{s.unit} · {w}</p>))}
        </div> : dialog.action === "rename" ? <label className="ps-rename">Назва у зведенні<input maxLength={500} value={name} onChange={(e) => setName(e.target.value)} required/></label>
        : <p>Донесення «{sources[dialog.index].unit}» буде прибрано зі зведення. Сам файл залишиться на диску.</p>}
    </EditorDialog>}
  </section>;
}
