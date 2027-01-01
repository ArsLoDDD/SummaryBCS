import { useMemo, useState } from "react";
import "./summaryPayReportDialog.css";
import { displayCrewDate } from "./crewRegister";
import { EditorDialog } from "./EditorDialog";
import { commandGroups, upsertSigner } from "./summaryPayCommand";
import { SummaryPayCommandPanel, type CommandEdit } from "./SummaryPayCommandPanel";
import { SummaryPaySignerForm } from "./SummaryPaySignerForm";
import { paymentMonthLabel } from "./paymentsModel";
import type { PaySourceIndex } from "./summaryPayModel";
import { defaultApprovals, fillReportText, reportPhrases } from "./summaryPayText";
import { assignReportUnits, completeReportHeader, mainReportSections, reportHeader, reportKey, reportPeriodLabels,
  reportSections, reportSetup, reportUnits, sectionLabel, selectedPayReports,
  type ReportMode, type ReportPreview, type ReportSection } from "./summaryPayReport";
import type { PayApproval, PayReportHeader, PayReportSetup, PayRow, SummaryPayState } from "./summaryPayTypes";

interface Props {
  state: SummaryPayState;
  rows: PayRow[];
  units: string[];
  filter: string;
  index: PaySourceIndex;
  native: boolean;
  busy: boolean;
  onClose: () => void;
  onSave: (setup: PayReportSetup) => void;
  onPerson: (id: string) => void;
  onExport: (setup: PayReportSetup, header: PayReportHeader, sections: ReportSection[], preview: ReportPreview,
    additional?: { header: PayReportHeader; preview: ReportPreview }[]) => void;
}

function People({ preview, onPerson }: { preview: ReportPreview; onPerson: (id: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  return <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>Перевірити людей і періоди · {preview.people.length}</summary>
    {expanded && <div className="sp-report-people">
      {preview.people.map((person) => <div key={person.id}>
        <button type="button" onClick={() => onPerson(person.id)}>{person.fullName}
          {!person.taxId && <small> · без ІПН</small>}</button>
        <span>{reportPeriodLabels(person).map((entry, i) => <span key={i}><b>{entry.name}</b> · {entry.dates}</span>)}
          {person.discipline && <span>{person.discipline}</span>}</span>
      </div>)}
    </div>}
  </details>;
}

export function SummaryPayReportDialog({ state, rows, units, index, filter, native, busy, onClose, onSave, onPerson, onExport }: Props) {
  const [setup, setSetup] = useState(() => {
    const saved = reportSetup(state, filter);
    return { ...saved, ...reportUnits(units, saved) };
  });
  const [editing, edit] = useState<CommandEdit>();
  const [otherMode, setOtherMode] = useState<Pick<typeof setup, "combined" | "independent" | "command">>();
  const [selected, select] = useState(filter);
  const [sections, setSections] = useState<ReportSection[]>([...mainReportSections]);
  const [reviewed, setReviewed] = useState(new Set<string>());
  const { combined, independent, command, headers, approvals = defaultApprovals } = setup;
  const groups = useMemo(() => commandGroups(units, rows, index), [units, rows, index]);
  const previews = useMemo(() => selectedPayReports(state, rows, index, units, { combined, independent, command }, sections, groups),
    [state, rows, index, units, combined, independent, command, sections, groups]);
  const reports = previews.map((item) => {
    const header = reportHeader(setup, item.unit);
    const missing = !completeReportHeader(header);
    const status = !item.preview.people.length ? "Немає записів"
      : command && !header.signerFullName ? "Оберіть підписанта" : missing ? "Заповніть реквізити"
      : item.preview.checks.length && !reviewed.has(item.unit) ? "Перевірте зауваження" : "";
    return { ...item, header, missing, status };
  });
  const batch = command ? reports.filter((report) => report.preview.people.length) : reports;
  const current = reports.find(({ unit }) => unit === selected) ?? batch[0] ?? reports[0];
  function changeMode() {
    setOtherMode({ command, combined, independent });
    const included = [...combined, ...independent];
    const next = otherMode ?? (command ? { command: undefined, combined: [], independent: [] }
      : { command: {}, combined: [], independent: included.length ? included : units });
    setSetup({ ...setup, ...next });
    select("");
    setReviewed(new Set());
  }
  if (editing) return <EditorDialog key="signer" title={(editing.signer ? "Змінити підписанта" : "Створити підписанта") + " · " + (editing.group.key || "Батальйон")}
    className="sp-dialog sp-report" showSubmit={false} showCancel={false} closeOnBackdrop={false}
    onSubmit={(event) => event.preventDefault()} onClose={() => edit(undefined)}>
    <SummaryPaySignerForm group={editing.group} initial={editing.signer} rows={rows}
      onCancel={() => edit(undefined)} onSave={(signer) => {
        setSetup({ ...setup, ...upsertSigner(setup, signer) });
        setReviewed(new Set());
        select(signer.unit);
        edit(undefined);
      }} />
  </EditorDialog>;
  function assign(mode: ReportMode, name?: string) {
    const next = assignReportUnits(units, setup, mode, name);
    setSetup({ ...setup, ...next });
    if (mode === "combined") select("");
    if (mode === "independent") select(name ?? units[0]);
    setReviewed(new Set());
  }
  const together = new Set(combined), separate = new Set(independent);
  const assignment = <section className="sp-report-units" aria-label="Підрозділи для рапортів">
    <div className="sp-report-units-heading">
      <b>Підрозділи для рапортів</b>
      <button type="button" className="sp-command-switch" onClick={changeMode}>{command ? "Ручний розподіл" : "За підпорядкуванням"}</button>
      {!command && <button type="button" onClick={() => assign("combined")}>Усі разом</button>}
      <button type="button" onClick={() => assign("independent")}>{command ? "Вибрати всі" : "Усі окремо"}</button>
      <button type="button" onClick={() => assign("omit")}>Очистити вибір</button>
    </div>
    {command ? <SummaryPayCommandPanel groups={groups} setup={setup} onEdit={edit}
      onChange={(next, key) => {
        setSetup(next);
        if (key !== undefined) select(key);
        setReviewed(new Set());
      }} /> : <div className="sp-report-unit-list">
      {units.map((name, i) => <div className="sp-report-unit" key={name} role="radiogroup" aria-label={name}>
        <span>{name}</span>
        {(["combined", "independent", "omit"] as const).map((mode) => {
          const active = together.has(name) ? "combined" : separate.has(name) ? "independent" : "omit";
          return <label key={mode}>
            <input type="radio" name={"report-unit-" + i} checked={active === mode} onChange={() => assign(mode, name)} />
            {mode === "combined" ? "Спільний" : mode === "independent" ? "Окремий" : "Не включати"}
          </label>;
        })}
      </div>)}
    </div>}
  </section>;
  const saveParams = <button type="button" className="bcs-data-button" disabled={busy} onClick={() => onSave(setup)}>Зберегти параметри</button>;
  const title = "Рапорт на ДВ · " + paymentMonthLabel(state.month);
  if (!current) return <EditorDialog title={title} className="sp-dialog sp-report" showSubmit={false}
    onSubmit={(e) => e.preventDefault()} onClose={() => { if (!busy) onClose(); }} closeOnBackdrop={false} secondaryActions={saveParams}>
    <fieldset disabled={busy}>{assignment}
      <p>{units.length ? "Оберіть підрозділи для одного спільного рапорту або створіть окремий рапорт для кожного вибраного підрозділу."
        : "У таблиці немає підрозділів. Перевірте назви підрозділів у картках людей."}</p>
    </fieldset>
  </EditorDialog>;
  const { header, preview, unit, missing } = current;
  const disabled = busy || !native || !!current.status;
  const batchDisabled = busy || !native || batch.some((report) => report.status);
  const includedUnits = preview.units.filter((name) => !current.commanders.includes(name));
  function changeField(field: keyof PayReportHeader, value: string) {
    const base = command ? reportHeader({ ...setup, command: undefined }, unit) : header;
    setSetup({ ...setup, headers: { ...headers, [reportKey(unit)]: { ...base, [field]: value } } });
  }
  function field(key: keyof PayReportHeader, label: string) {
    return <label className="bcs-data-field"><span>{label}</span>
      <input maxLength={32767} value={header[key] ?? ""} onChange={(e) => changeField(key, e.target.value)} />
    </label>;
  }
  function textField(key: keyof PayReportHeader, label: string, fallback = "", rows = 3) {
    return <label className="bcs-data-field"><span>{label}</span>
      <textarea rows={rows} maxLength={32767} value={header[key] ?? fallback}
        onChange={(e) => changeField(key, e.target.value)} />
    </label>;
  }
  function approvalField(item: PayApproval, index: number, key: keyof PayApproval, label: string, rows = 0) {
    const props = { value: item[key], maxLength: 32767,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        setSetup({ ...setup, approvals: approvals.map((entry, i) => i === index ? { ...entry, [key]: e.target.value } : entry) });
      } };
    return <label className="bcs-data-field"><span>{label}</span>
      {rows ? <textarea {...props} rows={rows} /> : <input {...props} />}
    </label>;
  }
  const hasHundred = sections.includes("100") && preview.counts["100"].people > 0;
  const hasThirty = sections.includes("30") && preview.counts["30"].people > 0;
  const onlyTen = sections.length === 1 && sections.includes("10");
  function changeSections(next: ReportSection[]) {
    setSections(next);
    setReviewed(new Set());
  }
  return <EditorDialog title={title} className="sp-dialog sp-report"
    closeOnBackdrop={false} onClose={() => { if (!busy) onClose(); }} submitDisabled={disabled}
    submitLabel={busy ? "Збереження…" : reports.length > 1 ? "Зберегти поточний" : "Зберегти Excel"}
    secondaryActions={<>{saveParams}
      {batch.length > 1 && <button type="button" className="bcs-data-button" disabled={batchDisabled}
        onClick={() => onExport(setup, batch[0].header, sections, batch[0].preview, batch.slice(1))}>
        Зберегти всі · {batch.length}
      </button>}
    </>}
    onSubmit={(e) => { e.preventDefault(); if (!disabled) onExport(setup, header, sections, preview); }}>
    <fieldset disabled={busy}>
      {assignment}
      <div className="sp-report-targets">
        {reports.map((report) => <button key={report.unit} type="button" aria-pressed={unit === report.unit}
          onClick={() => select(report.unit)}>
          <b>{report.label}</b>
          <small>{report.status || "Готово"} · осіб {report.preview.people.length}</small>
        </button>)}
      </div>
      <div className="sp-report-scope">
        <b>{unit ? "Окремий рапорт" : command ? "Рапорт батальйону" : "Спільний рапорт"}</b>
        {!!includedUnits.length && <p>{includedUnits.join(", ")}</p>}
        {!!current.commanders.length && <p>Лише командири й ТВО · {current.commanders.join(", ")}</p>}
        {command && (header.signerFullName ? <p>Подає {header.signerPosition} · {header.signerRank} {header.signerFullName}</p>
          : <p className="sp-warn">Створіть або виберіть підписанта батальйону вище.</p>)}
      </div>
      {reports.length > 1 && <p>Відкрийте кожен рапорт вище, щоб перевірити людей і заповнити реквізити.
        Вибрані розділи діють для всіх рапортів. Коли всі рапорти будуть готові, можна зберегти їх разом.</p>}
      <div className="sp-report-modes">
        <button type="button" className="bcs-data-button" onClick={() => changeSections([...mainReportSections])}>Основний рапорт</button>
        <button type="button" className="bcs-data-button" onClick={() => changeSections(["10"])}>Лише 10 000</button>
      </div>
      <div className="sp-report-sections">
        {reportSections.map((code) => <label key={code}>
          <input type="checkbox" checked={sections.includes(code)}
            onChange={() => changeSections(reportSections.filter((item) => item === code ? !sections.includes(code) : sections.includes(item)))} />
          <b>{sectionLabel[code]}</b>
          <small>{preview.counts[code].people} осіб{code !== "sanctions" && " · " + preview.counts[code].days + " дн."}</small>
        </label>)}
      </div>
      <p>I — 100 000, II — 30 000, III — підпорядковані на 100 000. Кожен файл міститиме вибрані непорожні розділи за весь місяць незалежно від пошуку.</p>
      {!sections.length ? <p className="sp-warn">Виберіть розділ.</p> : !preview.people.length
        ? <p className="sp-warn">У вибраних розділах немає записів за цей місяць.</p>
        : <People preview={preview} onPerson={(id) => { setReviewed(new Set()); onPerson(id); }} />}
      {!!preview.missingTax.length && <p className="sp-warn">Без ІПН · {preview.missingTax.length}. Щоб додати ІПН, натисніть на ПІБ у переліку вище.</p>}
      {!!preview.checks.length && <div className="sp-report-checks">
        <details className="sp-warn"><summary>Потребують перевірки · {preview.checks.length}</summary>
          <ul>{preview.checks.map((check, i) => <li key={i}>{check.name}{check.date && " · " + displayCrewDate(check.date)} — {check.detail}</li>)}</ul>
        </details>
        <label className="sp-check"><input type="checkbox" checked={reviewed.has(unit)} onChange={(e) => {
          const next = new Set(reviewed);
          if (e.target.checked) next.add(unit);
          else next.delete(unit);
          setReviewed(next);
        }} />Перевірив зауваження до цього рапорту</label>
      </div>}
      <div className="sp-report-fields">
        {field("unitShortName", "Коротка назва підрозділу *")}
        {field("militaryUnit", "Номер військової частини *")}
        {field("unitFullNameGenitive", "Повна назва підрозділу в родовому відмінку *")}
        {!command && <>
          {field("signerPosition", "Посада підписанта")}
          {field("signerRank", "Звання підписанта")}
          {field("signerFullName", "ПІБ підписанта, прізвище першим")}
        </>}
      </div>
      {sections.some((s) => s !== "sanctions") && <details className="sp-report-text">
        <summary>Райони, підстави й клопотання</summary>
        <div>
          {field("corpsUnitCode", "Номер військової частини вищого органу")}
          {sections.includes("100") && textField("areaText", "Райони для I та III · кожен з нового рядка")}
          {field("corpsOrderReference", "Бойове розпорядження вищого органу · номер і дата")}
          {field("unitOrderReference", "Бойовий наказ частини · номер і дата")}
          {sections.includes("30") && <>
            {textField("basisSecond", "Журнали й донесення")}
            {textField("basisThird", "Перелік завдань", reportPhrases.basisThird)}
          </>}
          {sections.includes("10") && textField("tenBasis", "Підстава для 10 000")}
          {sections.includes("30") && textField("petition", "Клопотання на 30 000", reportPhrases.petition, 6)}
          {sections.includes("100") && <>
            {textField("sectionThreeFirst", "Підстава для 100 000 · заголовок, накази та донесення", reportPhrases.sectionThreeFirst, 5)}
            {textField("sectionThreeSecond", "Продовження підстави · журнали й донесення", reportPhrases.sectionThreeSecond)}
            {textField("sectionThreeThird", "Клопотання на 100 000", reportPhrases.sectionThreeThird, 6)}
          </>}
          <p>Поля для підстановки — {"{{підрозділ}}, {{частина}}, {{орган}}, {{місяць}}, {{розпорядження}}, {{наказ}}"}.</p>
        </div>
      </details>}
      {(hasHundred || hasThirty) && <p className="sp-warn">Заповніть пропуски в підставах і перевірте клопотання. Шаблон містить твердження про відсутність порушень.
        {!header.corpsUnitCode?.trim() && " Номер вищої частини не заповнено."}</p>}
      {!onlyTen && <details className="sp-report-text">
        <summary>Погодження · спільні для всіх подавачів</summary>
        {approvals.map((item, i) => <div key={i}>
          <b>{i + 1}. {fillReportText(item.position, state.month, header) || "Погодження"}</b>
          {approvalField(item, i, "text", "Текст погодження", 2)}
          {approvalField(item, i, "position", "Посада", 2)}
          <div className="sp-report-target">
            {approvalField(item, i, "rank", "Звання")}
            {approvalField(item, i, "fullName", "ПІБ, прізвище першим")}
          </div>
        </div>)}
      </details>}
      {missing && <p>Заповніть обов’язкові поля зі зірочкою.</p>}
      {!native && <p className="sp-warn">Для експорту відкрийте настільну програму Summary.</p>}
    </fieldset>
  </EditorDialog>;
}
