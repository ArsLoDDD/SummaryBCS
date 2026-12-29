import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, Download, FilePlus2, FileText, LoaderCircle, Pencil, RefreshCw, RotateCcw, Search, Users, X } from "lucide-react";
import { displayCrewDate } from "./crewRegister";
import CustomSelect from "./CustomSelect";
import { PbdCrewOverviewDialog } from "./PbdCrewOverviewDialog";
import { summaryPersonnelOverview } from "./pbdPersonnelOverview";
import { EditorDialog } from "./EditorDialog";
import { moveUnit } from "./model";
import { notifyTransient } from "./notifications";
import { PbdSummaryEditor } from "./PbdSummaryEditor";
import { PbdSummaryPreview } from "./PbdSummaryPreview";
import { PbdSummaryWarning, type InspectSummary } from "./PbdSummaryWarning";
import { sourceWarningLinks } from "./pbdSummaryParse";
import { previewRequest, summaryFieldRequest, type PreviewRequest } from "./pbdSummaryNavigation";
import {
  changeSources, editAddition, editSection, generateParts, importPbdBatch, newPbdSummary, renameSource, roleTitle,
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
type Dialog = "crews" | "reset" | "check" | "revert" | { action: "rename" | "remove"; index: number };
type Props = { state: PbdSummaryState; update: (state: PbdSummaryState) => void };

const exportFields = ["recipient", "number", "shortName", "battalion", "regiment", "locality",
  "commanderRank", "commanderName", "chiefRank", "chiefName", "author", "fileNumber", "workstation"] as const;
function missingSummaryKeys(header: SummaryHeader) {
  return exportFields.filter((key) => key === "number" || key === "fileNumber" || key === "workstation"
    ? !summaryNumber(header[key]) : !header[key].trim());
}
export function missingSummaryFields(header: SummaryHeader) {
  return missingSummaryKeys(header).map((key) => SUMMARY_FIELDS[key]);
}

function HeaderFields({ state, update, sign }: Props & { sign: boolean }) {
  const h = state.header;
  const field = (key: FormKey, wide = false, placeholder = "") =>
    <label className={wide ? "ps-wide" : undefined}>{SUMMARY_FIELDS[key]}
      <input maxLength={key === "shortName" ? 96 : 500} value={h[key]} placeholder={placeholder}
        onChange={(e) => {
          const header = { ...h, [key]: e.target.value };
          const affected = key === "shortName" ? ["2", "3.3"] : key === "battalion" ? ["2"] : key === "regiment" ? ["3.3"] : [];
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

function showWarning(state: PbdSummaryState, part: PartResult) {
  const manual = state.overrides[part.id];
  return !!part.warning && (manual === undefined || manual === part.auto || !!part.details?.length);
}

function PartEditor({ state, update, parts, index, select, revert, disabled, inspect }: Props & {
  inspect: InspectSummary;
  disabled: boolean;
  parts: PartResult[]; index: number; select: (i: number) => void; revert: () => void;
}) {
  const { id, label, auto, summed, expenseStatus } = parts[index];
  const units = useMemo(() => state.sources.map((s) => s.unit), [state.sources]);
  const changed = Object.hasOwn(state.overrides, id);
  const review = state.review.includes(id);
  return <>
    <div className="ps-row ps-navigation">
      <button className="crew-button icon" disabled={!index} aria-label="Попередній розділ" onClick={() => select(index - 1)}><ChevronLeft size={16}/></button>
      <CustomSelect ariaLabel="Розділ зведеного ПБД" value={id} portal
        options={parts.map((p) => ({ value: p.id, label: p.id + ". " + p.label + (state.review.includes(p.id) || showWarning(state, p) ? " · перевірити" : state.overrides[p.id] !== undefined || state.additions[p.id] ? " · змінено" : "") }))}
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
      {showWarning(state, parts[index]) && <PbdSummaryWarning part={parts[index]} inspect={inspect} />}
      {expenseStatus && <>
        {!review && !parts[index].warning && parts[index].text.trim() && <p className="ps-checked"><Check size={15} />{expenseStatus}</p>}
        <p className="ps-hint">Звіряємо БК за назвою та кількістю у п. 3.3 і 7. Одна згадка БК без кількості в п. 3.3 рахується як 1 шт. Вагу не враховуємо.</p>
      </>}
      {!changed && <BattalionFields state={state} update={update} part={parts[index]}/>}
      <div className="ps-row">
        <h3>{changed ? "Ручна редакція" : summed ? "Підсумовано за підрозділами" : id === "10" ? "Текст батальйону" : "Зведений текст"}</h3>
        {changed && <button className="ps-link" onClick={revert}><RotateCcw size={14}/>Повернути автоматичний текст</button>}
      </div>
      <PbdSummaryEditor id={id} units={units} disabled={disabled} label={`Текст ${id}. ${label}`}
        text={state.overrides[id] ?? auto} format={state.formats?.overrides?.[id]}
        change={({ text, format }) => update(editSection(state, id, text === auto && !format ? undefined : text, format))} />
      <h3>Доповнення батальйону</h3>
      <PbdSummaryEditor id={id} units={units} disabled={disabled} extra label={`Доповнення до пункту ${id}`}
        text={state.additions[id] ?? ""} format={state.formats?.additions?.[id]}
        change={({ text, format }) => update(editAddition(state, id, text, format))} />
      <p className="ps-hint">Доповнення збережеться, якщо додати або замінити файл. Після зміни тексту чи форматування основного поля розділ переходить у ручний режим.</p>
      {(id !== "10" || state.sources.some((s) => s.sections["10"])) && <details className="ps-originals">
        <summary>Текст із вихідних донесень ({state.sources.length})</summary>
        {state.sources.map((s) => <div key={s.fingerprint}><strong>{s.unit}</strong><pre>{s.sections[id] || "Немає тексту"}</pre></div>)}
      </details>}
    </div>
  </>;
}

export default function PbdSummary({ active, currentPbd }: { active: boolean; currentPbd?: { current: PbdSummaryState | null } }) {
  const { state, update, loaded, status, native, retry, flush } = usePbdSummaryDraft(active);
  useEffect(() => { if (currentPbd && loaded) currentPbd.current = state; }, [currentPbd, loaded, state]);
  const { sources, header } = state;
  const [tab, setTab] = useState<Tab>("files");
  const [index, setIndex] = useState(0);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [name, setName] = useState("");
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [focus, setFocus] = useState<PreviewRequest>();
  const pending = useRef<Promise<void> | null>(null);
  const parts = useMemo(() => generateParts(state), [state]);
  const report = useMemo(() => summaryDocument(state, parts), [state, parts]);
  const ready = native && loaded && !busy;
  const date = sources[0]?.date;
  const personnel = useMemo(() => dialog === "crews" ? summaryPersonnelOverview(parts, sources, date, header, state.introductions) : [],
    [dialog, parts, sources, date, header, state.introductions]);
  const labels: Record<Tab, string> = { files: `Підрозділи (${sources.length})`, details: "Реквізити", content: "Розділи", sign: "Підписи" };
  const missing = missingSummaryKeys(header);
  const issues = parts.filter((p) => showWarning(state, p));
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
  function showIssue(target?: PreviewRequest) {
    setDialog(null);
    if (!target) {
      notifyTransient("warning", "Цей розділ не включено в поточний документ.");
      return;
    }
    setShowPreview(true);
    setFocus(target);
  }
  const inspect: InspectSummary = (section, issue) => {
    const part = parts.find((p) => p.id === section);
    showIssue(part && previewRequest(report, part, issue));
  };
  function fileWarning(warning: string, unit?: string) {
    return <div className="ps-warning" key={warning}>{sourceWarningLinks(warning).map(({ message, field, section }) => {
      const label = unit ? unit + " · " + message : message;
      const id = field === "unit_short_name" ? "2" : section;
      const part = parts.find((p) => p.id === id);
      const visible = part && (part.id !== "3.5" || part.text.trim());
      if (!visible && field !== "report_date") return <span key={message}>{label}</span>;
      return <button type="button" className="pbd-show-issue" key={message} title="Показати у перегляді"
        onClick={() => part ? inspect(part.id) : showIssue(summaryFieldRequest(report, "number"))}>
        <Search size={14} aria-hidden /><span>{label}</span>
      </button>;
    })}</div>;
  }
  function requestExport() {
    if (state.review.length) {
      jump(state.review[0]);
      notifyTransient("warning", "Після зміни джерел перевірте розділи з ручними правками.");
    } else if (missing.length || issues.length || sources.some((s) => s.warnings.length)) setDialog("check");
    else exportDoc();
  }
  function confirm() {
    if (dialog === "crews") return;
    try {
      if (dialog === "reset") { setFocus(undefined); update(newPbdSummary(state)); setShowPreview(false); setIndex(0); setTab("files"); }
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
      {date && <button type="button" className="crew-button" disabled={!ready} onClick={() => setDialog("crews")}><Users size={16}/>Особовий склад</button>}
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
                  {s.warnings.map((w) => fileWarning(w))}
                </li>)}
              </ol>
              {!!date && <>
                <div className="ps-row ps-flow">
                  <button className="crew-button" onClick={() => setTab("details")}>Реквізити</button>
                  <button className="crew-button primary" onClick={() => jump("8")}><Pencil size={15}/>Доповнити пункт 8</button>
                </div>
                {issues.map((p) =>
                  <PbdSummaryWarning key={p.id} part={p} edit={jump} inspect={inspect}/>)}
                <h3>Числові поля</h3>
                {parts.filter((p) => ["1", "6.1", "6.2"].includes(p.id)).map((p) => <button key={p.id} className="ps-result" onClick={() => jump(p.id)}>
                  <span>{p.id}. {p.label}</span><small>{Object.hasOwn(state.overrides, p.id) ? "Вручну" : p.warning ? "Перевірити" : "Підсумовано"}</small><ChevronRight size={15}/></button>)}
              </>}
            </>}
            {(tab === "details" || tab === "sign") && <HeaderFields state={state} update={update} sign={tab === "sign"}/>}
            {tab === "content" && <PartEditor inspect={inspect} disabled={!ready} state={state} update={update} parts={parts} index={index} select={setIndex} revert={() => setDialog("revert")}/>}
          </fieldset>
        </div>
      </section>
      <PbdSummaryPreview report={report} native={native} focus={focus}/>
    </div>}
    {dialog === "crews" ? <PbdCrewOverviewDialog date={displayCrewDate(date)} sources={sources}
      rows={personnel}
      onClose={() => setDialog(null)} /> : dialog && <EditorDialog
      title={dialog === "reset" ? "Почати нове зведення?" : dialog === "check" ? "Перевірте перед експортом" : dialog === "revert" ? "Повернути автоматичний текст?" : dialog.action === "rename" ? "Назва підрозділу" : "Прибрати донесення?"}
      submitLabel={dialog === "reset" ? "Почати нове" : dialog === "check" ? "Зберегти як є" : dialog === "revert" ? "Повернути" : dialog.action === "rename" ? "Зберегти" : "Прибрати"}
      onSubmit={(event) => { event.preventDefault(); confirm(); }} onClose={() => setDialog(null)}
      destructive={dialog === "reset" || dialog === "revert" || typeof dialog === "object" && dialog.action === "remove"}>
      {dialog === "reset" ? <p>Реквізити, підписи й поля «Дані батальйону» з пунктів 2, 2.2 і 3.3 збережуться. Перевірте укомплектованість і чергування за нову добу. Файли підрозділів, номер донесення, ручні правки та доповнення за попередню добу буде прибрано з чернетки. Експортовані документи залишаться на диску.</p>
        : dialog === "revert" ? <p>Замість ручної редакції знову буде текст із джерел. Окреме доповнення залишиться.</p>
        : dialog === "check" ? <div>
          {!!missing.length && <div className="ps-warning">
            {missing.map((key) => <button key={key} className="pbd-show-issue" type="button" title="Показати у перегляді"
              onClick={() => showIssue(summaryFieldRequest(report, key))}>
              <Search size={14} aria-hidden /><span>Не заповнено — {SUMMARY_FIELDS[key]}</span>
            </button>)}
          </div>}
          {issues.map((p) => <PbdSummaryWarning key={p.id} part={p} inspect={inspect} edit={(id) => { setDialog(null); jump(id); }} />)}
          {sources.map((s) => <div key={s.fingerprint}>{s.warnings.map((w) => fileWarning(w, s.unit))}</div>)}
        </div> : dialog.action === "rename" ? <label className="ps-rename">Назва у зведенні<input maxLength={500} value={name} onChange={(e) => setName(e.target.value)} required/></label>
        : <p>Донесення «{sources[dialog.index].unit}» буде прибрано зі зведення. Сам файл залишиться на диску.</p>}
    </EditorDialog>}
  </section>;
}
