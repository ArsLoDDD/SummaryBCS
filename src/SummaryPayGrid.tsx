import { Fragment, memo, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Search, UsersRound } from "lucide-react";
import CustomSelect from "./CustomSelect";
import { displayCrewDate } from "./crewRegister";
import { EditorDialog } from "./EditorDialog";
import { PAYMENT_DAY_MARKERS, PAYMENT_OPTIONS, isPaymentDayMarker, paymentDays, type PaymentDayChoice } from "./paymentsModel";
import { sanctionCovers } from "./summaryPayPeriods";
import { payChoiceLabel } from "./summaryPayModel";
import { rosterNameKey } from "./rosterIdentity";
import type { PayCell, PayRow } from "./summaryPayTypes";

const choices: PaymentDayChoice[] = ["БР", "БР30", "30", "30Б", ...PAYMENT_DAY_MARKERS.map((m) => m.value), "ПУСТО"];
function tone(choice?: PaymentDayChoice) {
  if (!choice) return "blank";
  if (isPaymentDayMarker(choice)) return "absence";
  return ({ БР: "highest", БР30: "service", "30Б": "ten", "30": "base", ПУСТО: "none" })[choice];
}
const eligible = (cell: PayCell, unit: string) => !unit || cell.unit === unit;

export function PayCellDialog({ row, cell, unit, onClose, onSave, onPerson }: {
  row: PayRow; cell: PayCell; unit: string; onClose: () => void;
  onSave: (from: string, through: string, value: PaymentDayChoice | undefined) => void; onPerson: () => void;
}) {
  const [from, setFrom] = useState(cell.date);
  const [through, setThrough] = useState(cell.date);
  const [selected, setSelected] = useState<PaymentDayChoice | undefined>(cell.manual);
  const range = row.cells.filter((day) => day.date >= from && day.date <= through);
  const enabled = range.filter((day) => day.active && eligible(day, unit));
  const previous = enabled.filter((day) => day.manual).length;
  const valid = !!from && !!through && from <= through && enabled.length > 0;
  const first = row.cells[0].date, last = row.cells[row.cells.length - 1].date;
  const automatic = cell.automatic ? payChoiceLabel(cell.automatic) : "порожньо";
  return <EditorDialog title={"Облік за " + displayCrewDate(cell.date)} className="sp-dialog sp-day-dialog" onClose={onClose}
    secondaryActions={<button type="button" className="bcs-data-button" onClick={onPerson}>Картка людини</button>}
    submitLabel={"Застосувати · " + enabled.length} submitDisabled={!valid}
    onSubmit={(e) => { e.preventDefault(); if (valid) onSave(from, through, selected); }}>
    <div className="sp-day-info"><strong>{row.fullName}</strong><span>{cell.unit || "Уточніть підрозділ у картці"}</span></div>
    <div className="sp-callout">
      <p><b>БЧС</b> · {cell.bcs ? [cell.bcs.unit, cell.bcs.section, cell.bcs.location || "Статус не заповнено", cell.bcs.position].filter(Boolean).join(" · ") : "Немає запису за цей день"}</p>
      {cell.pbd.length ? cell.pbd.map((fact, i) => <p key={i}><b>ПБД</b> · {fact.reason}</p>) : <p><b>ПБД</b> · Немає поіменного підтвердження</p>}
      {cell.imported && <p><b>Імпортована таблиця</b> · {payChoiceLabel(cell.imported)}</p>}
      {cell.tableBlank && <p><b>Імпортована таблиця</b> · порожньо</p>}
      {(cell.imported || cell.tableBlank) && cell.automatic && cell.automatic !== cell.imported && <p><b>За БЧС та ПБД</b> · {automatic}</p>}
      <p>За джерелами · <b>{cell.tableBlank ? "порожньо" : cell.imported ? payChoiceLabel(cell.imported) : automatic}</b>{cell.manual && " · Вручну · " + payChoiceLabel(cell.manual)}</p>
    </div>
    {cell.issue && <p className="sp-warn">{cell.issue}</p>}
    <div className="sp-dates">
      <label className="bcs-data-field"><span>З</span><input type="date" required min={first} max={last} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="bcs-data-field"><span>До включно</span><input type="date" required min={from || first} max={last} value={through} onChange={(e) => setThrough(e.target.value)} /></label>
    </div>
    <div className="sp-choices" role="group" aria-label="Ручна позначка">
      {choices.map((choice) => <button key={choice} type="button" className={"sp-tone-" + tone(choice)} aria-pressed={choice === selected}
        onClick={() => setSelected(choice)}>{payChoiceLabel(choice)}
        <small>{isPaymentDayMarker(choice) ? PAYMENT_DAY_MARKERS.find((m) => m.value === choice)?.label
          : choice === "ПУСТО" ? "Ручний нуль" : PAYMENT_OPTIONS.find((o) => o.value === choice)?.detail}</small></button>)}
      <button type="button" className="sp-reset-day" aria-pressed={!selected} onClick={() => setSelected(undefined)}>За джерелами<small>Скинути ручні правки</small></button>
    </div>
    {range.length !== enabled.length && <p className="sp-warn">Днів поза штатом або в іншому підрозділі · {range.length - enabled.length}. Ці дні залишаться без змін.</p>}
    {enabled.length > 1 && previous > 0 && <p className="sp-warn">Попередніх ручних позначок у вибраному періоді · {previous}. Їх буде {selected ? "замінено" : "скинуто"}.</p>}
    {!valid && <p className="sp-warn">Виберіть доступні дні цього місяця.</p>}
  </EditorDialog>;
}

type Filter = "all" | "check" | "gap" | "staff" | "edited";
const pageSize = 160;
const filterOptions: [Filter, string][] = [["all", "Усі"], ["check", "Перевірити"], ["gap", "З пропусками"], ["staff", "Зміни складу"], ["edited", "Ручні зміни"]];

const sectionsKey = "summary.payments.showSections";
function initialSections() {
  try { return typeof window === "undefined" || window.localStorage.getItem(sectionsKey) !== "false"; }
  catch { return true; }
}

function describe(cell: PayCell, showSections: boolean) {
  return [displayCrewDate(cell.date), cell.unit, showSections && cell.bcs?.section, cell.bcs?.location, cell.pbd.length ? "ПБД" : "",
    cell.choice ? payChoiceLabel(cell.choice) : "Порожньо", cell.imported ? "Імпортована таблиця" : "", cell.manual ? "Вручну" : "", cell.issue].filter(Boolean).join(" · ");
}
function label(cell: PayCell, locations: boolean) {
  if (locations) return cell.bcs?.location || "";
  if (cell.choice) return cell.choice === "ПУСТО" ? "—" : payChoiceLabel(cell.choice);
  return cell.issue ? "?" : "";
}
function serviceDates(row: PayRow) {
  const periods = row.servicePeriods;
  if (!periods?.length) return "";
  if (periods.length > 1) return "Періодів у штаті · " + periods.length;
  const [{ from, through }] = periods;
  return "з " + displayCrewDate(from) + (through ? " до " + displayCrewDate(through) : "");
}
function countsFor(row: PayRow, unit: string, sources: Set<string>) {
  let high = 0, standard = 0, ten = 0, count = 0;
  let check = false, gap = false, edited = false;
  let seen = "", moved = false, missing = false;
  for (const cell of row.cells) {
    if (!cell.active) continue;
    // Check all days in service even when a filter hides the destination company.
    if (cell.bcs) {
      if (seen && seen !== cell.bcs.unit) moved = true;
      seen = cell.bcs.unit;
    } else if (sources.has("bcs:" + cell.date)) missing = true;
    if (!eligible(cell, unit)) continue;
    if (cell.issue) check = true;
    count++;
    if (!cell.choice) gap = true;
    if (cell.manual) edited = true;
    if (sanctionCovers(row.sanction, cell.date)) continue;
    if (cell.choice === "30Б") ten++;
    if (cell.choice === "БР") high++;
    if (cell.choice === "БР30" || cell.choice === "30") standard++;
  }
  return { high, standard, ten, count, check, gap, edited, staff: moved || (!!seen && missing), all: true };
}

export const SummaryPayGrid = memo(function SummaryPayGrid({ month, rows, units, unit, setUnit, sources, onPerson, onCell }: {
  month: string; rows: PayRow[]; units: string[]; unit: string; setUnit: (name: string) => void;
  sources: Set<string>; onPerson: (row: PayRow) => void; onCell: (row: PayRow, cell: PayCell) => void;
}) {
  const [query, setQuery] = useState("");
  const [locations, setLocations] = useState(false);
  const [showSections, setShowSections] = useState(initialSections);
  function toggleSections() {
    setShowSections(!showSections);
    try { window.localStorage.setItem(sectionsKey, String(!showSections)); }
    catch { /* The view still works when local preferences are unavailable. */ }
  }
  const [filter, setFilter] = useState<Filter>("all");
  const [requested, setPage] = useState(0);
  const dates = paymentDays(month);
  const filtered = useMemo(() => {
    const words = rosterNameKey(query).split(" ").filter(Boolean);
    const matches = rows.flatMap((row) => {
      if (unit && !row.cells.some((cell) => cell.unit === unit && cell.active)) return [];
      const group = unit || row.unit;
      const placement = row.placementByUnit?.get(group);
      if (words.length) {
        const haystack = rosterNameKey([row.fullName, row.rank, group, placement?.section].join(" "));
        if (!words.every((word) => haystack.includes(word))) return [];
      }
      return [{ row, group, placement, counts: countsFor(row, unit, sources) }];
    });
    if (unit) matches.sort((a, b) => (a.placement?.order ?? Number.MAX_SAFE_INTEGER) - (b.placement?.order ?? Number.MAX_SAFE_INTEGER));
    return matches;
  }, [rows, query, unit, sources]);
  const shown = useMemo(() => filtered.filter(({ counts }) => counts[filter]), [filtered, filter]);
  const bcsCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { row } of shown) {
      for (const cell of row.cells) {
        if (cell.bcs && eligible(cell, unit)) counts.set(cell.date, (counts.get(cell.date) ?? 0) + 1);
      }
    }
    return counts;
  }, [shown, unit]);
  const pages = Math.ceil(shown.length / pageSize);
  const page = Math.max(0, Math.min(requested, pages - 1));
  const visible = shown.slice(page * pageSize, (page + 1) * pageSize);
  const groupCounts = new Map<string, number>();
  const sectionCounts = new Map<number, number>();
  const detailed = new Set<string>();
  for (const { group, placement } of shown) {
    groupCounts.set(group, (groupCounts.get(group) ?? 0) + 1);
    if (placement?.section) {
      detailed.add(group);
      sectionCounts.set(placement.sectionOrder, (sectionCounts.get(placement.sectionOrder) ?? 0) + 1);
    }
  }
  return <>
    <div className="sp-filters">
      <label className="sp-search"><Search size={15} /><input type="search" aria-label="Пошук за ПІБ або званням" placeholder="ПІБ або звання"
        value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} /></label>
      <div className="sp-unit"><CustomSelect portal ariaLabel="Підрозділ для обліку" value={unit}
        options={[{ value: "", label: "Усі підрозділи" }, ...units.map((name) => ({ value: name, label: name }))]}
        onChange={(name) => { setUnit(name); setPage(0); }} /></div>
      <div className="sp-segment">{filterOptions.map(([key, title]) => <button type="button" key={key} aria-pressed={filter === key}
        onClick={() => { setFilter(key); setPage(0); }}>{title} <b>{filtered.filter(({ counts }) => counts[key]).length}</b></button>)}</div>
      <div className="sp-view-controls">
        {detailed.size > 0 && <button type="button" className="sp-btn sp-section-toggle" role="switch"
          aria-checked={showSections} onClick={toggleSections}>
          <span aria-hidden="true" />Підпідрозділи
        </button>}
        <button type="button" className="sp-btn sp-locations" aria-pressed={locations} onClick={() => setLocations(!locations)}>{locations ? "Показати виплати" : "Місце за БЧС"}</button>
      </div>
    </div>
    {filter === "staff" && <div className="sp-scope">Людина змінила підрозділ або є лише в частині БЧС за дні у штаті. Натисніть на ПІБ, щоб звірити дати зарахування та виключення.</div>}
    {unit && <div className="sp-scope">Показано людей за їхніми днями в «{unit}». Дні в інших підрозділах затемнено і виключено з підсумків.</div>}
    {visible.length ? <div className="sp-scroll" key={[month, page, filter, unit].join("|")}>
      <table className={"sp-grid" + (locations ? " sp-show-place" : "")} aria-label="Поденний облік виплат">
        <thead><tr><th scope="col" className="sp-person">Військовослужбовець</th>
          {dates.map((date) => <th key={date} scope="col" className={new Date(date).getUTCDay() % 6 === 0 ? "sp-weekend" : ""}
            title={displayCrewDate(date) + " · " + (sources.has("bcs:" + date) ? "Осіб у БЧС за фільтром · " + (bcsCounts.get(date) ?? 0) : "Без БЧС") + " · " + (sources.has("pbd:" + date) ? "Є ПБД" : "Без ПБД")}>
            {date.slice(-2)}<small className="sp-headcount">{sources.has("bcs:" + date) ? bcsCounts.get(date) ?? 0 : "·"}</small>
            <span className="sp-dots"><i className={sources.has("bcs:" + date) ? "bcs" : ""} /><i className={sources.has("pbd:" + date) ? "pbd" : ""} /></span>
          </th>)}
          <th scope="col" className="sp-total sp-high" title="Днів із позначкою 100">100</th><th scope="col" className="sp-total sp-standard" title="Днів із позначками 30 і БР 30">30</th>
          <th scope="col" className="sp-total" title="Днів із позначкою 10">10</th>
        </tr></thead>
        <tbody>{visible.map(({ row, group, placement, counts }, i) => {
          const firstInGroup = !i || group !== visible[i - 1].group;
          const firstInBlock = firstInGroup || placement?.sectionOrder !== visible[i - 1].placement?.sectionOrder;
          const split = row.cells.some((cell) => cell.active && cell.unit && cell.unit !== row.unit);
          return <Fragment key={row.id}>
            {firstInGroup && <tr className="sp-group">
              <th scope="rowgroup" colSpan={dates.length + 4}><span><UsersRound size={14} />{group} · {groupCounts.get(group)}</span></th>
            </tr>}
            {showSections && firstInBlock && detailed.has(group) && <tr className="sp-section">
              <th scope="rowgroup" colSpan={dates.length + 4}><span>
                {placement?.section ? placement.section + " · " + sectionCounts.get(placement.sectionOrder)
                  : placement ? "БЧС без назви групи" : "За періодом у картці"}
              </span></th>
            </tr>}
            <tr className={row.sanction ? "sp-excluded" : undefined}>
              <th className="sp-person" scope="row"><button type="button" onClick={() => onPerson(row)} aria-label={"Картка " + row.fullName} title={row.fullName}>
                <strong>{row.fullName}</strong>{row.sanction && <small className="sp-sanction" title={row.sanction.order}>
                  Стягнення · {displayCrewDate(row.sanction.from ?? dates[0])} – {displayCrewDate(row.sanction.through ?? dates[dates.length - 1])}</small>}<small>{[counts.count === 0 ? "Поза штатом" : "", split ? "Зміна підрозділу" : "", serviceDates(row), row.rank].filter(Boolean).join(" · ")}</small>
              </button></th>
              {row.cells.map((cell) => {
                if (!cell.active || !eligible(cell, unit)) {
                  const reason = cell.active ? "Інший підрозділ" : "Поза штатом";
                  const title = [displayCrewDate(cell.date), reason, cell.unit].filter(Boolean).join(" · ");
                  return <td key={cell.date} title={title} className="sp-locked">
                    <button type="button" aria-label={row.fullName + " · " + title} disabled />
                  </td>;
                }
                const excluded = sanctionCovers(row.sanction, cell.date);
                const title = describe(cell, showSections) + (excluded ? " · Стягнення, без нарахування" : "");
                const switched = !unit && cell.unit && cell.unit !== row.unit;
                return <td key={cell.date} title={title} className={["sp-tone-" + tone(locations ? undefined : cell.choice),
                  excluded ? "sp-sanction-day" : "", cell.issue ? "sp-issue" : "", cell.manual ? "sp-manual" : "", switched ? "sp-switched" : ""].join(" ")}>
                  <button type="button" aria-label={row.fullName + " · " + title}
                    onClick={() => onCell(row, cell)}>{label(cell, locations)}</button>
                </td>;
              })}
              <td className="sp-total sp-high">{counts.high}</td><td className="sp-total sp-standard">{counts.standard}</td><td className="sp-total">{counts.ten}</td>
            </tr>
          </Fragment>;
        })}</tbody>
      </table>
    </div> : <div className="sp-no-results">За цими фільтрами немає людей.</div>}
    <div className="sp-legend">
      <span><i className="bcs" /> БЧС · під датою кількість осіб за фільтром</span><span><i className="pbd" /> ПБД</span>
      <span className="sp-key-check">Потрібна перевірка</span><span className="sp-key-manual">Вручну</span>
      <span className="sp-key-unit">Інший підрозділ у цей день</span>
      <span>Підсумки у днях · 30 включає БР 30</span>
      {rows.some((row) => row.sanction) && <span>Стягнення · сірі дні не включено до виплат</span>}
      {pages > 1 && <nav aria-label="Сторінки виплат"><button type="button" className="sp-btn" aria-label="Попередні люди" disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
        {page + 1} / {pages}
        <button type="button" className="sp-btn" aria-label="Наступні люди" disabled={page + 1 === pages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button></nav>}
    </div>
  </>;
});
