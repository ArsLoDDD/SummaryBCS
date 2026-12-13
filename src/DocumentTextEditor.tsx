import { localityFields, localityRows } from "./documentPlaceFields";
import { editableDocumentText } from "./editableDocumentText";
import DocumentLocalities from "./DocumentLocalities";
import { notifyTransient } from "./notifications";
import { changePersonParagraph, personRecords, resizePersonRecords } from "./personRecords";
import { useMemo, useRef, useState } from "react";
import { Braces, Check, Save, Pencil } from "lucide-react";
import type { BcsEditorData } from "./bcsEditorData";
import CustomSelect from "./CustomSelect";
import DocumentHours from "./DocumentHours";
import { dateFields, fieldValue } from "./sampleCalendar";
import { validCrewDate } from "./crewRegister";
import { defaultHours, validHours } from "./attendanceHours";
import DocumentSampleDates from "./DocumentSampleDates";
import DocumentPeopleFields from "./DocumentPeopleFields";
import { crewStrips, documentDirectory, groupDisplay, positionFields, type DirectoryName } from "./documentDirectory";
import { rosterPattern } from "./rosterPattern";
import { newSpreadsheetPattern } from "./documentPlaceholders";
import { useBrTextCatalogState } from "./brTextCatalogWorkspace";
import {
  changeNameFormat, currentNameFormat, nameFormats, toggleHoursPattern,
  documentFieldCaption, documentFieldNames, editDocumentText, fieldMarker, fillDocumentText, missingFields,
  patchDocumentText, personFields, presentFields, personRequirements, restoreDocumentFill, textKeys, withPositionFields,
  type DocumentField, type DocumentFill, type FieldText,
} from "./documentTextFields";
import "./DocumentTextEditor.css";

export interface PatternSource { id: string; column: "text" | "pbdText" | "jbdText"; original: string }
interface Props {
  id: string; label: string; value: FieldText; max: number; data?: BcsEditorData; selectedDate?: string;
  disabled: boolean; onChange: (next: FieldText) => void; source?: PatternSource;
}
const others: DocumentField[] = ["area", "locality", "localities", "coordinates", "strip", "person", "profile", "roster", "hours", "rank", "job", "unit", "office", "vehicle", "plate"];
const shortcuts: DocumentField[] = ["crew", "position", "name"];
function DirectorySelect({ rows, selected, disabled, label, onChange, onManualChange }: {
  rows: DirectoryName[]; selected?: DirectoryName; disabled: boolean; label: string;
  onChange: (row?: DirectoryName) => void; onManualChange: (row?: DirectoryName) => void;
}) {
  const [manual, setManual] = useState(!!selected?.id.startsWith("manual-"));
  const current = selected && rows.find((row) => row.id === selected.id && row.name === selected.name);
  const names = new Map<string, number>();
  for (const { name } of rows) names.set(name, (names.get(name) || 0) + 1);
  const options = rows.map(({ id, name }, i) => ({ value: id, label: names.get(name)! > 1 ? name + " · " + (i + 1) : name }));
  const typing = manual || !rows.length;
  return <div className="dt-select"><div className="dt-label-line"><span>{label}</span>
    {!!rows.length && <button type="button" disabled={disabled} onClick={() => setManual(!typing)}
      aria-label={(typing ? "Обрати з даних · " : "Вписати вручну · ") + label}>
      <Pencil size={12} aria-hidden="true" />{typing ? "З даних" : "Вручну"}</button>}
    </div>
    {typing ? <input type="text" value={selected?.name ?? ""} aria-label={label + " вручну"} maxLength={250} disabled={disabled}
      onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
      onChange={(event) => onManualChange(event.target.value.trim() ? { id: "manual-field", name: event.target.value } : undefined)} />
      : <CustomSelect portal ariaLabel={label} options={[{ value: "", label: "Вибрати" }, ...options]}
        value={current?.id ?? ""} disabled={disabled} onChange={(id) => onChange(rows.find((option) => option.id === id))} />}
    {selected && !current && !typing && <small>Збережено «{selected.name}».</small>}
  </div>;
}

export default function DocumentTextEditor({ value: savedValue, source, data, id, label, max, disabled, onChange, selectedDate }: Props) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [confirm, setConfirm] = useState(false);
  const [saved, setSaved] = useState("");
  const { savePattern, saving, catalog } = useBrTextCatalogState();
  const value = useMemo(() => editableDocumentText(savedValue, max, data), [savedValue, max, data]);
  const fill = value.fill ?? { pattern: value.text };
  const { pattern } = fill;
  const keys = useMemo(() => presentFields(pattern), [pattern]);
  const hasDirectory = keys.some((key) => key === "crew" || key === "position" || key === "additional" || personFields.includes(key));
  const persons = personRequirements(pattern);
  const sections = useMemo(() => personRecords(pattern), [pattern]);
  const original = source?.original;
  const initial = useMemo(() => original ? newSpreadsheetPattern(original, selectedDate) : undefined, [original, selectedDate]);
  const asHours = useMemo(() => toggleHoursPattern(pattern), [pattern]);
  const updatedList = useMemo(() => !source && persons.indexed ? rosterPattern(pattern) : pattern,
    [source, persons.indexed, pattern]);
  const nameFormat = currentNameFormat(keys);
  const options = useMemo(() => documentDirectory(hasDirectory ? data : undefined), [data, hasDirectory]);
  const hasStripSource = keys.includes("strip") || keys.includes("crew") || persons.minimum > 0;
  const strips = useMemo(() => crewStrips(hasStripSource ? data : undefined), [data, hasStripSource]);
  const strip = fill.strip && (strips.rows.find((row) => row.name === fill.strip) ?? { id: "manual-field", name: fill.strip });
  const missing = missingFields(fill);
  const [poolId, setPoolId] = useState("");
  const pool = fill.crew?.id ?? poolId;
  const [withinGroup, setWithinGroup] = useState(true);
  const group = useMemo(() => pool ? groupDisplay(data, pool) : null, [data, pool]);
  const candidates = group && group.people.length && withinGroup ? group.people : options.people;
  const locked = disabled || saving;
  function switchHours() {
    const stamp = dateFields(pattern).find((field) => field.isDate)?.stamp;
    const date = stamp && fieldValue(stamp);
    choose({ pattern: asHours, times: fill.times ? undefined : defaultHours(date && validCrewDate(date) ? date : selectedDate) });
  }
  const savedPattern = source && (catalog?.entries.find((item) => item.id === source.id)
    ?? catalog?.reportEntries?.find((item) => item.id === source.id))?.[source.column];
  function apply(update: () => FieldText) {
    if (locked) return;
    try {
      const next = editableDocumentText(update(), max, data);
      // A manually added row may be incomplete while the user is typing.
      if (next.fill && (!next.fill.times || validHours(next.fill.times)) && !next.fill.people?.some((row) => !row.name.trim())
        && !next.fill.additional?.some((row) => !row.name.trim())) restoreDocumentFill(next.fill, next.text, max);
      onChange(next); setConfirm(false);
    } catch (failure) { notifyTransient("error", failure instanceof Error ? failure.message : "Не вдалося змінити поле."); }
  }
  function choose(patch: Partial<DocumentFill>) {
    apply(() => {
      const next = { ...fill, ...patch };
      if (sections && patch.people) next.pattern = resizePersonRecords(pattern, fill.people ?? [], patch.people, initial);
      if (patch.position && patch.coordinates !== undefined) next.pattern = withPositionFields(next.pattern);
      return fillDocumentText(next, max);
    });
  }
  function chooseGroup(crew?: DirectoryName) {
    setPoolId(keys.includes("crew") ? "" : crew?.id ?? ""); setWithinGroup(true);
    // Returning to a name search removes the filter without losing edits.
    if (!crew && !keys.includes("crew")) return;
    const profile = groupDisplay(data, crew?.id);
    // Copy the name fields requested by this pattern only. Never write to the directory.
    const people = persons.indexed && profile.people.length > persons.minimum ? [] : profile.people;
    choose({ crew, ...profile, people, strip: crew && strips.byCrew.get(crew.id) });
  }
  function choosePosition(position?: DirectoryName) {
    const row = data?.positions.find((item) => item.id === position?.id);
    choose({ position, ...positionFields(row) });
  }
  function insert(key: DocumentField) {
    const target = input.current;
    if (!target || locked) return;
    const offset = (length: number) => {
      // DOM textarea offsets count CRLF as one character.
      let p = 0;
      for (let i = 0; i < length; i++) p += value.text.startsWith("\r\n", p) ? 2 : 1;
      return p;
    };
    const start = offset(target.selectionStart), end = offset(target.selectionEnd);
    apply(() => {
      const updated = patchDocumentText(value, start, end, fieldMarker(key), max);
      if (key !== "strip" || keys.includes("strip") || !updated.fill || !pool) return updated;
      return fillDocumentText({ ...updated.fill, strip: strips.byCrew.get(pool) }, max);
    });
  }
  async function store() {
    if (!source || !savePattern || locked) return;
    try {
      await savePattern(source.id, source.column, saved || source.original, pattern);
      setSaved(pattern); setConfirm(false);
    } catch (failure) { notifyTransient("error", failure instanceof Error ? failure.message : "Не вдалося зберегти шаблон."); }
  }
  return <div className="dt-editor">
    <textarea ref={input} id={id} rows={Math.min(8, Math.max(3, Math.ceil(value.text.length / 80)))} maxLength={max}
      aria-label={label} value={value.text} disabled={locked}
      onChange={(event) => apply(() => editDocumentText(value, event.target.value, max))} />
    <div className="dt-tools">
      <span><Braces size={15} />Вставити поле</span>
      {shortcuts.map((key) => <button type="button" key={key} disabled={locked} onClick={() => insert(key)}
        aria-label={"Вставити поле " + documentFieldNames[key]}>{documentFieldNames[key]}</button>)}
      <CustomSelect portal ariaLabel="Інші поля шаблону" placeholder="Ще" value="" disabled={locked}
        options={others.map((key) => ({ value: key, label: documentFieldNames[key] }))} onChange={insert} />
    </div>
    {!keys.length && <small className="dt-hint">Виділіть фрагмент для заміни або поставте курсор у місце вставлення.</small>}
    {!!keys.length && <div className="dt-values">
      {keys.includes("crew") && <DirectorySelect rows={options.crews} label="Екіпаж у тексті" selected={fill.crew}
        disabled={locked} onChange={chooseGroup} onManualChange={(crew) => {
          if (fill.crew && !fill.crew.id.startsWith("manual-")) chooseGroup(crew);
          else choose({ crew });
        }} />}
      {!keys.includes("crew") && persons.minimum > 0 && options.crews.length > 0 && <div className="dt-select">
        <span>Джерело списку</span>
        <CustomSelect portal ariaLabel="Вибір групи для тексту" value={poolId} disabled={locked}
          options={[{ value: "", label: "Поіменно" }, ...options.crews.map((row) => ({ value: row.id, label: "Екіпаж · " + row.name }))]}
          onChange={(id) => chooseGroup(options.crews.find((row) => row.id === id))} />
      </div>}
      {keys.includes("position") && <DirectorySelect rows={options.positions} key={fill.crew?.id || "position"} label="Позиція в тексті" selected={fill.position}
        disabled={locked} onChange={choosePosition} onManualChange={(position) => {
          if (fill.position && !fill.position.id.startsWith("manual-")) choosePosition(position);
          else choose({ position });
        }} />}
      {keys.includes("strip") && <DirectorySelect key={"strip-" + pool} rows={strips.rows} label="Смуга у тексті" selected={strip || undefined}
        disabled={locked} onChange={(row) => choose({ strip: row?.name })} onManualChange={(row) => choose({ strip: row?.name })} />}
      {textKeys.filter((key) => key !== "strip" && keys.includes(key)).map((key) => key === "localities" ?
        <DocumentLocalities key={key} rows={localityRows(fill.localities, fill.localityCount)} max={max} disabled={locked}
          onChange={(rows) => choose(localityFields(rows))} /> :
        <label className="dt-select" key={key}><span>{key === "area" ? "Район вручну" : documentFieldCaption(pattern, key)}</span>
          <input type="text" aria-label={documentFieldCaption(pattern, key) + " у тексті"} value={fill[key] ?? ""} disabled={locked} maxLength={250}
            onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
            onChange={(event) => choose({ [key]: event.target.value })} /></label>)}
      {nameFormat && <div className="dt-select">
        <span>Формат ПІБ</span>
        <CustomSelect portal ariaLabel="Формат ПІБ" value={nameFormat} disabled={locked}
          options={nameFormats.map((option) => ({ value: option, label: documentFieldNames[option] }))}
          onChange={(format) => choose({ pattern: changeNameFormat(pattern, format) })} />
      </div>}
      {updatedList !== pattern && <div className="dt-population">
        <span>Окремі поля ПІБ можна об’єднати в один список.</span>
        <button type="button" disabled={locked} onClick={() => choose({ pattern: updatedList })}>Об’єднати в список</button>
      </div>}
      {asHours !== pattern && <div className="dt-hours-switch">
        <label><input type="checkbox" checked={!!fill.times} disabled={locked} onChange={switchHours} />
          Додати години чергування</label>
      </div>}
      {persons.minimum > 0 && group && group.people.length > 0 && <div className="dt-population">
        {persons.indexed && group.people.length > persons.minimum
          ? <span>У списку {group.people.length}. Виберіть {persons.minimum} у потрібному порядку.</span>
          : <span>У довіднику · {group.people.length}</span>}
        <button type="button" disabled={locked} onClick={() => setWithinGroup(!withinGroup)}>
          {withinGroup ? "Шукати серед усіх" : "Лише цей екіпаж"}</button>
      </div>}
      {sections && <small className="dt-people-hint">Кожна людина має окремий абзац. Перевірте приклади з таблиці перед вставленням.</small>}
      {persons.minimum > 0 && <DocumentPeopleFields key={"people-" + (pool || "") + "-" + withinGroup + "-" + persons.minimum} {...persons} people={candidates} fullDirectory={options.people} disabled={locked}
        selected={fill.people ?? []} onChange={(people) => choose({ people })} />}
      {sections && !!fill.people?.length && <div className="dt-paragraphs">
        {sections.records.map((item, i) => <details key={fill.people?.[i]?.id ?? i}>
          <summary>{fill.people?.[i]?.name || "Особа " + (i + 1)}{!item.body.trim() && <b> · Додайте текст</b>}</summary>
          <textarea rows={3} aria-label={"Текст під ПІБ " + (i + 1)} disabled={locked} maxLength={max}
            value={item.body.replace(/^\r?\n/u, "")}
            onChange={(event) => apply(() => fillDocumentText({ ...fill, pattern: changePersonParagraph(pattern, i, event.target.value) }, max))} />
        </details>)}
      </div>}
      {keys.includes("additional") && <div className="dt-people">
        <strong>Інші особи в окремому абзаці</strong>
        <DocumentPeopleFields people={options.people} disabled={locked} minimum={1} indexed={false} showJob={false} showRank
          selected={fill.additional ?? []} onChange={(additional) => choose({ additional })} />
      </div>}
    </div>}
    {fill.times && <DocumentHours value={fill.times} people={fill.people ?? []} disabled={locked}
      onChange={(times) => choose({ times })} />}
    <DocumentSampleDates pattern={pattern} disabled={locked} onChange={(next) => choose({ pattern: next })} />
    {keys.length > 0 && <div className="dt-status">
      {missing.length ? <span>Заповніть · {missing.join(", ")}</span> : <span className="dt-done"><Check size={14} />Поля заповнено</span>}
      {source && !sections && savePattern && pattern !== savedPattern && pattern !== (saved || initial) && !confirm &&
        <button type="button" disabled={locked} onClick={() => setConfirm(true)}><Save size={14} />Зберегти шаблон</button>}
      {saved && saved === pattern && <span className="dt-done">Шаблон збережено</span>}
    </div>}
    {confirm && <div className="dt-confirm">
      <strong>Оновити шаблон у локальному довіднику?</strong>
      <pre>{pattern}</pre>
      <small>Перевірте, що замість змінних даних залишилися позначки полів. Файл Excel залишиться без змін.</small>
      <div><button type="button" disabled={locked} onClick={() => setConfirm(false)}>Скасувати</button>
        <button type="button" disabled={locked} onClick={() => void store()}>Оновити шаблон</button></div>
    </div>}
  </div>;
}
