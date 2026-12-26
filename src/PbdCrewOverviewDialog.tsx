import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import CustomSelect from "./CustomSelect";
import { displayCrewDate } from "./crewRegister";
import { EditorDialog } from "./EditorDialog";
import { sourcePersonnelOverview, type PersonnelRow } from "./pbdPersonnelOverview";
import type { PbdSummarySource } from "./pbdSummaryParse";
import { rosterNameKey } from "./rosterIdentity";
import "./pbdCrewOverview.css";

const basisLabels = { БР: "100 000 грн", БР30: "30 000 грн", review: "Уточнити", mention: "Лише згадка" };
const mentionCategories = new Set(["Підписанти", "Виконавці документа", "Інші згадки", "Плани на наступну добу"]);

function basisEntries(row: PersonnelRow) {
  const fallback = mentionCategories.has(row.category) ? "mention" : "review";
  const missing = fallback === "mention"
    ? "Згадка у ПБД не підтверджує участі." : "Бракує даних для визначення підстави.";
  const entries = new Map<string, { status: keyof typeof basisLabels; dates: Set<string>; reason: string }>();
  for (const fact of row.basis) {
    const status = fact.status ?? fallback;
    const reason = fact.reason || (fact.status ? "" : missing);
    const key = status + " " + reason;
    const entry = entries.get(key) ?? { status, dates: new Set<string>(), reason };
    if (fact.date) entry.dates.add(fact.date);
    entries.set(key, entry);
  }
  if (!entries.size) entries.set(fallback, { status: fallback, dates: new Set(), reason: missing });
  return [...entries.values()];
}

function groupPersonnel(rows: PersonnelRow[], query: string, category: string, basis: string) {
  const groups = new Map<string, PersonnelRow[]>();
  const terms = rosterNameKey(query).split(" ").filter(Boolean);
  const names = new Set<string>();
  let count = 0;
  for (const row of rows) {
    if (category && category !== row.category) continue;
    if (basis && !basisEntries(row).some(({ status }) => status === basis)) continue;
    if (terms.length) {
      const text = rosterNameKey([row.category, row.unit, row.crew, row.position, row.area, row.section, row.rank,
        row.fullName, ...row.periods, ...row.basis.flatMap(({ date, reason }) => [date, displayCrewDate(date), reason]),
      ].join(" "));
      if (!terms.every((term) => text.includes(term))) continue;
    }
    const name = rosterNameKey(row.fullName);
    if (name) names.add(name);
    count++;
    const group = groups.get(row.category);
    if (group) group.push(row);
    else groups.set(row.category, [row]);
  }
  return { groups, count, names: names.size };
}

function Assignment({ row }: { row: PersonnelRow }) {
  const place = row.category.includes("КСП") ? "КСП" : "Позиція";
  return <>
    {row.crew && <div>Екіпаж «{row.crew}»</div>}
    {row.position && <div>{place} «{row.position}»</div>}
    {row.area && <div>Смуга «{row.area}»</div>}
    {row.unit && <div className={row.crew || row.position || row.area ? "pbd-crew-secondary" : undefined}>{row.unit}</div>}
    {!row.crew && !row.position && !row.area && !row.unit && <span className="pbd-crew-secondary">—</span>}
  </>;
}

function Basis({ row }: { row: PersonnelRow }) {
  return basisEntries(row).map(({ dates, status, reason }, index) => <div key={index} className="pbd-crew-basis">
    <div>
      <strong data-status={status}>{basisLabels[status]}</strong>
      {[...dates].map((date) => <time key={date} dateTime={date}>{displayCrewDate(date)}</time>)}
    </div>
    {reason && <div className="pbd-crew-secondary">{reason}</div>}
  </div>);
}

export function PbdCrewOverviewDialog({ rows, date, sources, onClose }: {
  rows: PersonnelRow[]; date: string; sources?: readonly PbdSummarySource[]; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [category, setCategory] = useState("");
  const [basis, setBasis] = useState("");
  const source = sources?.find((item) => item.fingerprint === sourceId);
  const selected = useMemo(() => source ? sourcePersonnelOverview(source) : rows, [source, rows]);
  const categories = [...new Set(selected.map((row) => row.category))];
  const { groups, count, names } = groupPersonnel(selected, query, category, basis);

  return <EditorDialog title={"Особовий склад · ПБД за " + displayCrewDate(source?.date || date)} className="pbd-crew-overview"
    onClose={onClose} onSubmit={(event) => event.preventDefault()} showCancel={false} showSubmit={false}>
    <div className="pbd-crew-search">
      <label><Search size={16} aria-hidden="true" /><input type="search" value={query}
        placeholder="ПІБ, підрозділ, екіпаж, КСП, позиція" aria-label="Пошук за ПІБ, підрозділом, екіпажем, КСП або позицією"
        onChange={(event) => setQuery(event.target.value)} /></label>
      {!!sources?.length && <CustomSelect portal ariaLabel="Джерело даних про особовий склад"
        value={source?.fingerprint ?? ""} onChange={(id) => { setSourceId(id); setCategory(""); }} options={[
          { value: "", label: "Зведене ПБД · поточна редакція" },
          ...sources.map((item) => ({ value: item.fingerprint, label: (item.unit || item.fileName) + " · вихідне ПБД" })),
        ]} />}
      <CustomSelect portal ariaLabel="Категорія" value={category} onChange={setCategory}
        options={[{ value: "", label: "Усі категорії" }, ...categories.map((value) => ({ value, label: value }))]} />
      <CustomSelect portal ariaLabel="Попередня підстава" value={basis} onChange={setBasis}
        options={[{ value: "", label: "Усі підстави" }, ...Object.entries(basisLabels).map(([value, label]) => ({ value, label }))]} />
    </div>
    <div className="pbd-crew-meta">
      <span role="status">ПІБ без повторів · {names} &nbsp; Записів · {count} з {selected.length}</span>
      {(query || category || basis) && <button type="button" onClick={() => {
        setQuery(""); setCategory(""); setBasis("");
      }}>Скинути фільтри</button>}
      <span>Це попередня оцінка за ПБД. Звірте підстави з документами.</span>
    </div>
    {!selected.length ? <p>У цьому ПБД не знайдено відомостей про особовий склад.</p>
      : !count ? <p>За вибраними умовами записів не знайдено.</p>
      : <div className="pbd-crew-scroll" tabIndex={0} role="region" aria-label="Перегляд особового складу" key={JSON.stringify([sourceId, query, category, basis])}>
        <table aria-label="Особовий склад за категоріями">
          <thead><tr>
            <th scope="col">ПІБ та звання</th><th scope="col">Екіпаж, місце, підрозділ</th>
            <th scope="col">Період і пункт ПБД</th><th scope="col">Попередня підстава</th>
          </tr></thead>
          {[...groups].map(([title, records]) => <tbody key={title}>
            <tr><th scope="rowgroup" colSpan={4}>{title} <span>{records.length}</span></th></tr>
            {records.map((row, index) => <tr key={index}>
              <th scope="row">
                {row.fullName || <span className="pbd-crew-secondary">ПІБ не розпізнано</span>}
                {row.rank && <div className="pbd-crew-secondary">{row.rank}</div>}
              </th>
              <td><Assignment row={row} /></td>
              <td>
                <span className="pbd-crew-caption" aria-hidden="true">Період і пункт ПБД</span>
                {row.periods.map((period, i) => <div key={i}>{period}</div>)}
                {row.section && <div className="pbd-crew-secondary">{/^\d/u.test(row.section) ? "п. " : ""}{row.section}</div>}
                {!row.periods.length && !row.section && "—"}
              </td>
              <td>
                <span className="pbd-crew-caption" aria-hidden="true">Попередня підстава</span>
                <Basis row={row} />
              </td>
            </tr>)}
          </tbody>)}
        </table>
      </div>}
  </EditorDialog>;
}
