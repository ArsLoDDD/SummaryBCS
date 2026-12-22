import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { displayCrewDate } from "./crewRegister";
import { addPrevious, emptyAsset, putAssets, type LaunchState } from "./launchActs";
import { EditorDialog } from "./EditorDialog";

export type ChangeActs = (make: () => LaunchState, success?: () => void) => void;
type Props = { state: LaunchState; change: ChangeActs; history: boolean; busy: boolean };

export function LaunchInventory({ state, change, history, busy }: Props) {
  const [kind, setKind] = useState<"aircraft" | "ammo">("aircraft");
  const [edit, setEdit] = useState<number>();
  const [item, setItem] = useState(emptyAsset);
  const [search, setSearch] = useState("");
  const [paste, setPaste] = useState("");
  const [deleting, setDeleting] = useState<number>();
  const [limit, setLimit] = useState(100);
  const [signer, setSigner] = useState(state.signer);
  const aircraft = kind === "aircraft";
  const title = history ? "Внести раніше списані номери" : aircraft ? "Одноразові БпЛА" : "Боєприпаси";
  const query = search.trim().toUpperCase();
  const filtered = (history ? state.spent : state.inventory).map((asset, i) => ({ asset, i }))
    .filter(({ asset }) => (history || !!asset.serial === aircraft)
      && [asset.name, asset.serial, asset.code].some((v) => v.toUpperCase().includes(query)));
  function reset() { setItem(emptyAsset()); setEdit(undefined); setPaste(""); }
  function add() {
    const serials = item.serial.split(/[\n\r,;]+/u).map((s) => s.trim()).filter(Boolean);
    if (history) return addPrevious(state, serials, item.name);
    if (paste.trim()) {
      const batch = paste.split(/\r?\n/u).filter((row) => row.trim()).map((row, index) => {
        const [name, second, third = "", fourth = "", ...extra] = row.split("\t");
        if (!name.trim() || (aircraft && !second?.trim()) || extra.some((v) => v.trim()) || (!aircraft && fourth.trim()))
          throw new Error("Перевірте стовпці в рядку " + (index + 1) + ".");
        return { name, serial: aircraft ? second : "", code: aircraft ? third : second ?? "", price: aircraft ? fourth : third };
      });
      return putAssets(state, batch);
    }
    if (aircraft && !serials.length) throw new Error("Вкажіть заводський номер.");
    return putAssets(state, aircraft ? serials.map((serial) => ({ ...item, serial })) : [item], edit);
  }
  return <div className="la-inventory">
    <div className="la-stack">
      {!history && <div className="ps-tabs ps-row">
        <button aria-pressed={aircraft} onClick={() => { reset(); setKind("aircraft"); }}>БпЛА</button>
        <button aria-pressed={!aircraft} onClick={() => { reset(); setKind("ammo"); }}>БК</button>
      </div>}
      <form className="la-card la-stack" onSubmit={(e) => { e.preventDefault(); change(add, reset); }}>
        <h3>{edit === undefined ? title : "Редагувати запис"}</h3>
        {!history && edit === undefined && <details>
          <summary>Вставити таблицю з Excel</summary>
          <p className="ps-hint">Скопіюйте стовпці без шапки в такому порядку — {aircraft ? "назва, заводський номер, код, ціна." : "назва, код, ціна."} Код і ціна необов’язкові.</p>
          <textarea rows={5} aria-label="Дані з Excel" value={paste} onChange={(e) => setPaste(e.target.value)}/>
        </details>}
        {!paste.trim() && <>
          <label>{history ? "Назва БпЛА (необов’язково)" : "Назва як у ПБД"}
            <input required={!history} maxLength={500} value={item.name} onChange={(e) => setItem({ ...item, name: e.target.value })}/>
          </label>
          {aircraft && <label>Заводські номери
            <textarea rows={4} required placeholder="По одному на рядок або через кому" value={item.serial}
              onChange={(e) => setItem({ ...item, serial: e.target.value })}/>
          </label>}
          {!history && <div className="ps-grid">
            <label>Код номенклатури<input maxLength={200} value={item.code} onChange={(e) => setItem({ ...item, code: e.target.value })}/></label>
            <label>Ціна, грн<input inputMode="decimal" maxLength={22} value={item.price} onChange={(e) => setItem({ ...item, price: e.target.value })}/></label>
          </div>}
        </>}
        <div className="ps-row">
          <button className="crew-button primary" type="submit"><Plus size={16}/>{edit === undefined ? "Додати" : "Зберегти"}</button>
          {edit !== undefined && <button type="button" className="crew-button" onClick={reset}>Скасувати</button>}
        </div>
      </form>
      {!history && <div className="la-card la-stack">
        <label>Підписант акта<textarea rows={3} maxLength={1000} value={signer} placeholder="Посада, звання, ім’я та прізвище"
          onChange={(e) => setSigner(e.target.value)} /></label>
        <button className="crew-button" disabled={state.signer === signer} onClick={() => change(() => ({ ...state, signer }))}>Зберегти підписанта</button>
      </div>}
    </div>
    <div className="la-card la-stack">
      <div className="ps-row"><h3>{history ? "Списано" : "У довіднику"} · {filtered.length}</h3><div className="ps-spacer"/>
        <input type="search" className="la-search" aria-label="Пошук у довіднику" placeholder="Назва, номер або код" value={search}
          onChange={(e) => { setSearch(e.target.value); setLimit(100); }}/></div>
      {!filtered.length ? <p className="ps-hint">{query ? "Збігів немає." : history
        ? "Після підтвердження списання тут з’являться номери, дата та документ."
        : "Додайте назви й реквізити, щоб перевірити записи з ПБД."}</p>
      : <div className="la-table"><table>
        <thead><tr><th>Назва</th>{aircraft && <th>Заводський номер</th>}
          {history ? <><th>Підрозділ і дата</th><th>Підстава</th></> : <><th>Код</th><th>Ціна, грн</th><th/></>}</tr></thead>
        <tbody>{filtered.slice(0, limit).map(({ asset, i }) => {
          const old = state.spent[i];
          return <tr key={i}><td>{asset.name}</td>{aircraft && <td>{asset.serial}</td>}
            {history ? <><td>{old.unit} {old.date && displayCrewDate(old.date)}</td>
              <td title={old.path}>{old.path ? ["Акт " + old.actNumber, "ПБД " + old.reportNumber].join(" · ") : "Внесено вручну"}</td></>
            : <><td>{asset.code || "—"}</td><td>{asset.price || "—"}</td><td><div className="ps-row">
              <button className="ps-link" aria-label="Редагувати" onClick={() => { setItem(asset); setEdit(i); setPaste(""); }}><Pencil size={15}/></button>
              <button className="ps-link" aria-label="Видалити" onClick={() => setDeleting(i)}><Trash2 size={15}/></button>
            </div></td></>}
          </tr>;
        })}</tbody>
      </table></div>}
      {filtered.length > limit && <button className="ps-link" onClick={() => setLimit(limit + 100)}>Показати ще</button>}
    </div>
    {deleting !== undefined && <EditorDialog title="Видалити з довідника?" submitLabel="Видалити" destructive
      onClose={() => !busy && setDeleting(undefined)} submitDisabled={busy}
      onSubmit={(e) => { e.preventDefault(); change(() => ({ ...state, inventory: state.inventory.filter((_, i) => i !== deleting) }),
        () => { setDeleting(undefined); reset(); }); }}>
      <p>{state.inventory[deleting]?.name} {state.inventory[deleting]?.serial}</p>
      <p>Цей запис не потрапить до списаних. Акти з ним буде перевірено повторно.</p>
    </EditorDialog>}
  </div>;
}
