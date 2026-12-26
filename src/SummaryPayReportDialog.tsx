import { useMemo, useState } from "react";
import CustomSelect from "./CustomSelect";
import { displayCrewDate } from "./crewRegister";
import { EditorDialog } from "./EditorDialog";
import { paymentMonthLabel } from "./paymentsModel";
import type { PaySourceIndex } from "./summaryPayModel";
import { defaultApprovals, fillReportText, reportPhrases } from "./summaryPayText";
import { mainReportSections, payReportPreview, reportHeader, reportKey, reportPeriodLabels, reportSections, reportSetup, sectionLabel,
  type ReportPreview, type ReportSection } from "./summaryPayReport";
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
  onExport: (setup: PayReportSetup, header: PayReportHeader, sections: ReportSection[], preview: ReportPreview) => void;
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
  const [setup, setSetup] = useState(() => reportSetup(state, filter));
  const [selected, select] = useState(() => setup.independent.includes(filter) ? filter : "");
  const [sections, setSections] = useState<ReportSection[]>([...mainReportSections]);
  const [reviewed, setReviewed] = useState(false);
  const { independent, headers, approvals = defaultApprovals } = setup;
  const separate = units.filter((name) => independent.includes(name));
  const remaining = units.filter((name) => !independent.includes(name));
  const unit = separate.includes(selected) ? selected : remaining.length ? "" : separate[0] ?? "";
  const choices = [...(remaining.length ? [{ value: "", label: "Батальйон · " + remaining.length + " підр." }] : []),
    ...separate.map((name) => ({ value: name, label: name }))];
  const preview = useMemo(() => payReportPreview(state, rows, index, units, independent, unit, sections),
    [state, rows, index, units, independent, unit, sections]);
  const header = reportHeader(setup, unit);
  const missing = !header.unitShortName.trim() || !header.unitFullNameGenitive.trim() || !header.militaryUnit.trim();
  const disabled = busy || !native || missing || !preview.people.length || (!!preview.checks.length && !reviewed);
  function changeField(field: keyof PayReportHeader, value: string) {
    setSetup({ ...setup, headers: { ...headers, [reportKey(unit)]: { ...header, [field]: value } } });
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
  function toggleUnit(name: string) {
    const add = !independent.includes(name);
    const next = add ? independent.concat(name) : independent.filter((value) => value !== name);
    setSetup({ ...setup, independent: next });
    if (!add && name === unit) select("");
    else if (add && !unit && remaining.length === 1) select(name);
    setReviewed(false);
  }
  function changeSections(next: ReportSection[]) {
    setSections(next);
    setReviewed(false);
  }
  return <EditorDialog title={"Рапорт на ДВ · " + paymentMonthLabel(state.month)} className="sp-dialog sp-report"
    closeOnBackdrop={false} onClose={() => { if (!busy) onClose(); }} submitDisabled={disabled}
    submitLabel={busy ? "Збереження…" : "Зберегти Excel"}
    secondaryActions={<button type="button" className="bcs-data-button" disabled={busy} onClick={() => onSave(setup)}>Зберегти параметри</button>}
    onSubmit={(e) => { e.preventDefault(); if (!disabled) onExport(setup, header, sections, preview); }}>
    <fieldset disabled={busy}>
      <div className="sp-report-target">
        <div className="bcs-data-field"><span>Хто подає рапорт</span>
          <CustomSelect portal ariaLabel="Хто подає рапорт" options={choices} value={unit}
            onChange={(name) => { select(name); setReviewed(false); }} />
        </div>
        <div><b>У рапорті</b><p>{preview.units.join(", ")}</p></div>
      </div>
      <details className="sp-report-assignment">
        <summary>Подають окремо · {separate.length} з {units.length}</summary>
        <p>Позначте підрозділи, які мають свого підписанта. Решту включить батальйон. Вище виберіть, чий рапорт зберегти.</p>
        <div>{units.map((name) => <label key={name} className="sp-check">
          <input type="checkbox" checked={separate.includes(name)} onChange={() => toggleUnit(name)} />{name}
        </label>)}</div>
      </details>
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
      <p>I — 100 000, II — 30 000, III — підпорядковані на 100 000. Вибрані непорожні розділи потраплять в один файл за весь місяць незалежно від пошуку.</p>
      {!sections.length ? <p className="sp-warn">Виберіть розділ.</p> : !preview.people.length
        ? <p className="sp-warn">У вибраних розділах немає записів за цей місяць.</p>
        : <People preview={preview} onPerson={(id) => { setReviewed(false); onPerson(id); }} />}
      {!!preview.missingTax.length && <p className="sp-warn">Без ІПН · {preview.missingTax.length}. Щоб додати ІПН, натисніть на ПІБ у переліку вище.</p>}
      {!!preview.checks.length && <div className="sp-report-checks">
        <details className="sp-warn"><summary>Потребують перевірки · {preview.checks.length}</summary>
          <ul>{preview.checks.map((check, i) => <li key={i}>{check.name}{check.date && " · " + displayCrewDate(check.date)} — {check.detail}</li>)}</ul>
        </details>
        <label className="sp-check"><input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />Перевірив зауваження до цього рапорту</label>
      </div>}
      <div className="sp-report-fields">
        {field("unitShortName", "Коротка назва підрозділу *")}
        {field("militaryUnit", "Номер військової частини *")}
        {field("unitFullNameGenitive", "Повна назва підрозділу в родовому відмінку *")}
        {field("signerPosition", "Посада підписанта")}
        {field("signerRank", "Звання підписанта")}
        {field("signerFullName", "ПІБ підписанта, прізвище першим")}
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
