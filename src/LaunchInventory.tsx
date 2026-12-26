import { useMemo, useState } from "react";
import { Archive, Boxes, CheckCircle2, CircleAlert, FileText, ListPlus, Pencil, PenLine, Plus, Search, SearchX, Trash2, X } from "lucide-react";
import { displayCrewDate } from "./crewRegister";
import { addPrevious, emptyAsset, putAssets, type LaunchState } from "./launchActs";
import { EditorDialog } from "./EditorDialog";
import { LaunchInventoryList } from "./LaunchInventoryList";
import type { InventoryKind } from "./launchInventoryImport";
import { notifyTransient } from "./notifications";
import "./launchInventory.css";

export type ChangeActs = (make: () => LaunchState, success?: () => void) => void;
type Props = { state: LaunchState; change: ChangeActs; history: boolean; busy: boolean };
type Action = { mode: "item"; index?: number } | { mode: "delete"; index: number } | { mode: "signer" | "list" };
type HistoryFilter = "all" | "acts" | "manual";
const pageSize = 100;

function InventoryItem({ state, history, change, busy, aircraft, index, close, added }: Props & {
  aircraft: boolean; index?: number; close: () => void; added: () => void;
}) {
  const editing = index !== undefined;
  const initial = editing ? state.inventory[index] : emptyAsset();
  const title = history ? "Внести раніше списані номери" : editing ? "Редагувати запис" : aircraft ? "Додати БпЛА" : "Додати БК";
  return <EditorDialog className="lai-dialog" title={title} closeOnBackdrop={false} onClose={close}
    submitLabel={busy ? "Збереження…" : editing ? "Зберегти" : "Додати"} submitDisabled={busy}
    onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      const form = new FormData(event.currentTarget);
      const read = (key: string) => String(form.get(key) ?? "");
      const item = { name: read("name"), serial: read("serial"), code: read("code"), price: read("price") };
      const serials = item.serial.split(/[\n\r,;]+/u).map((s) => s.trim()).filter(Boolean);
      change(() => {
        if (history) return addPrevious(state, serials, item.name);
        if (aircraft && !serials.length) throw new Error("Вкажіть заводський номер.");
        return putAssets(state, aircraft ? serials.map((serial) => ({ ...item, serial })) : [item], index);
      }, () => {
        if (!editing) added();
        notifyTransient("success", editing ? "Запис оновлено." : "Додано записів — " + (aircraft ? serials.length : 1) + ".");
        close();
      });
    }}>
    <fieldset disabled={busy} className="la-fields la-stack">
      {history && <p className="ps-hint">Зазначені номери з’являться в історії як внесені вручну.</p>}
      <label>{history ? "Назва БпЛА (необов’язково)" : "Назва як у ПБД"}
        <input name="name" required={!history} maxLength={500} defaultValue={initial.name} />
      </label>
      {aircraft && <label>Заводські номери
        <textarea name="serial" rows={4} required spellCheck={false} placeholder="По одному на рядок або через кому" defaultValue={initial.serial} />
      </label>}
      {!history && <div className="lai-pair">
        <label>Код номенклатури<input name="code" maxLength={200} defaultValue={initial.code} /></label>
        <label>Ціна, грн<input name="price" inputMode="decimal" maxLength={22} defaultValue={initial.price} /></label>
      </div>}
    </fieldset>
  </EditorDialog>;
}

export function LaunchInventory(props: Props) {
  const { state, change, history, busy } = props;
  const [kind, setKind] = useState<InventoryKind>("aircraft");
  const [origin, setOrigin] = useState<HistoryFilter>("all");
  const [search, setSearch] = useState("");
  const [action, setAction] = useState<Action>();
  const [limit, setLimit] = useState(pageSize);
  const [signer, setSigner] = useState(state.signer);
  const aircraft = history || kind === "aircraft";
  const query = search.trim().toLocaleUpperCase("uk");
  const assets = history ? state.spent : state.inventory;
  const counts = useMemo(() => history
    ? state.spent.filter((item) => item.path).length
    : state.inventory.filter((item) => item.serial).length, [history, state.spent, state.inventory]);
  const filtered = useMemo(() => {
    const rows: number[] = [];
    assets.forEach((asset, i) => {
      const spent = history ? state.spent[i] : undefined;
      if (spent ? origin !== "all" && !!spent.path !== (origin === "acts") : !!asset.serial !== aircraft) return;
      if (query) {
        const fields = [asset.name, asset.serial, asset.code];
        if (spent) fields.push(spent.unit, spent.actNumber, spent.reportNumber, spent.date && displayCrewDate(spent.date));
        if (!fields.some((value) => value.toLocaleUpperCase("uk").includes(query))) return;
      }
      rows.push(i);
    });
    return rows;
  }, [assets, history, state.spent, origin, aircraft, query]);
  const close = () => { if (!busy) setAction(undefined); };
  function filter(text: string) { setSearch(text); setLimit(pageSize); }
  function afterAdd() {
    filter("");
    if (history && origin === "acts") setOrigin("manual");
  }
  const tabs = history ? [
    { label: "Усі", count: assets.length, active: origin === "all", select: () => setOrigin("all") },
    { label: "За актами", count: counts, active: origin === "acts", select: () => setOrigin("acts") },
    { label: "Вручну", count: assets.length - counts, active: origin === "manual", select: () => setOrigin("manual") },
  ] : [
    { label: "БпЛА", count: counts, active: aircraft, select: () => setKind("aircraft") },
    { label: "БК", count: assets.length - counts, active: !aircraft, select: () => setKind("ammo") },
  ];
  const emptyHistory = origin === "manual" ? "Вручну ще не внесено номерів"
    : origin === "acts" ? "Списань за актами ще немає" : "Записів про списання ще немає";
  const hasSigner = !!state.signer.trim();
  const addLabel = history ? "Внести списані номери" : aircraft ? "Додати БпЛА" : "Додати БК";
  return <section className="lai-root">
    <header className="lai-heading">
      <div>
        <h2>{history ? "Історія списань" : "Довідник майна"}</h2>
        <p>{history ? "Списані заводські номери й документи, за якими їх внесено." : "Дані для звірки БпЛА та боєприпасів у ПБД."}</p>
      </div>
      <div className="lai-actions">
        {!history && <>
          <button type="button" className="crew-button" onClick={() => { setSigner(state.signer); setAction({ mode: "signer" }); }}
            title={hasSigner ? state.signer : "Підписанта ще не вказано"}>
            <PenLine size={16} />Підписант акта
            {hasSigner ? <CheckCircle2 size={14} className="lai-signed" aria-label="Вказано" />
              : <CircleAlert size={14} className="lai-unsigned" aria-label="Не вказано" />}
          </button>
          <button type="button" className="crew-button" onClick={() => setAction({ mode: "list" })}>
            <ListPlus size={17} />Додати списком
          </button>
        </>}
        <button className="crew-button primary" type="button" onClick={() => setAction({ mode: "item" })}>
          <Plus size={17} />{addLabel}
        </button>
      </div>
    </header>
    <div className="lai-panel">
      <div className="lai-toolbar">
        <div className="lai-segment" role="group" aria-label={history ? "Джерело записів" : "Вид майна"}>
          {tabs.map((tab) => <button key={tab.label} type="button" aria-pressed={tab.active} aria-label={tab.label + " · " + tab.count}
            onClick={() => { if (!tab.active) { tab.select(); filter(""); } }}>
            {tab.label}<span>{tab.count}</span>
          </button>)}
        </div>
        <div className="lai-search"><Search size={16} aria-hidden="true" />
          <input type="search" aria-label={history ? "Пошук в історії" : "Пошук у довіднику"}
            placeholder={history ? "Назва, номер, підрозділ або дата" : aircraft ? "Назва, номер або код" : "Назва або код"}
            value={search} onChange={(e) => filter(e.target.value)} />
          {search && <button type="button" aria-label="Очистити пошук" onClick={() => filter("")}><X size={15} /></button>}
        </div>
      </div>
      {!filtered.length ? <div className="lai-empty">
        <span>{query ? <SearchX size={25} /> : history ? <Archive size={25} /> : <Boxes size={25} />}</span>
        <h3>{query ? "Збігів немає" : history ? emptyHistory : aircraft ? "Додайте перший БпЛА" : "Додайте боєприпаси"}</h3>
        <p>{query ? "Змініть пошуковий запит або очистьте поле пошуку." : history
          ? origin === "manual" ? "Скористайтеся кнопкою «Внести списані номери»." : "Після підтвердження списання тут з’являться номери, дати та підстави."
          : "Внесіть один запис або вставте список з Excel через «Додати списком»."}</p>
        {query && <button type="button" className="ps-link" onClick={() => filter("")}>Очистити пошук</button>}
      </div> : <>
        <div className="lai-scroll" key={history ? origin : kind}>
          <table aria-label={history ? "Списані БпЛА" : aircraft ? "Одноразові БпЛА" : "Боєприпаси"}>
            <thead><tr><th scope="col">{aircraft ? "Назва БпЛА" : "Назва БК"}</th>
              {aircraft && <th scope="col">Заводський номер</th>}
              {history ? <><th scope="col">Підрозділ</th><th scope="col">Дата</th><th scope="col">Підстава</th></>
                : <><th scope="col">Код номенклатури</th><th scope="col" className="lai-price">Ціна, грн</th>
                  <th scope="col" className="lai-tools">Дії</th></>}</tr></thead>
            <tbody>{filtered.slice(0, limit).map((i) => {
              const asset = assets[i], old = history ? state.spent[i] : undefined;
              return <tr key={i}>
                <th scope="row">{asset.name}</th>
                {aircraft && <td className="lai-id">{asset.serial}</td>}
                {old ? <><td>{old.unit || "—"}</td><td className="lai-date">{old.date ? displayCrewDate(old.date) : "—"}</td>
                  <td title={old.path}>{old.path ? <span className="lai-origin"><FileText size={14} />
                    Акт № {old.actNumber || "—"} · ПБД № {old.reportNumber || "—"}</span> : <span className="lai-manual">Внесено вручну</span>}</td></>
                  : <><td className="lai-id">{asset.code || "—"}</td><td className="lai-price">{asset.price || "—"}</td>
                    <td className="lai-tools">
                      <button type="button" title="Редагувати" aria-label={"Редагувати " + (asset.serial || asset.name)}
                        onClick={() => setAction({ mode: "item", index: i })}><Pencil size={15} /></button>
                      <button type="button" title="Видалити" aria-label={"Видалити " + (asset.serial || asset.name)}
                        onClick={() => setAction({ mode: "delete", index: i })}><Trash2 size={15} /></button>
                    </td></>}
              </tr>;
            })}</tbody>
          </table>
        </div>
        <footer className="lai-footer">
          <span role="status">Показано {Math.min(limit, filtered.length)} з {filtered.length}</span>
          {filtered.length > limit && <button type="button" className="ps-link" onClick={() => setLimit(limit + pageSize)}>Показати ще</button>}
        </footer>
      </>}
    </div>
    {action?.mode === "item" && <InventoryItem {...props} aircraft={aircraft} index={action.index} close={close} added={afterAdd} />}
    {action?.mode === "list" && <LaunchInventoryList state={state} kind={kind} busy={busy} change={change}
      onClose={close} onAdded={afterAdd} />}
    {action?.mode === "signer" && <EditorDialog className="lai-dialog" title="Підписант акта" submitLabel="Зберегти підписанта"
      closeOnBackdrop={false} onClose={close} submitDisabled={busy || state.signer === signer}
      onSubmit={(e) => { e.preventDefault(); if (!busy && state.signer !== signer) change(() => ({ ...state, signer }), close); }}>
      <div className="la-fields">
        <label>Посада, звання, ім’я та прізвище
          <textarea rows={5} disabled={busy} maxLength={1000} value={signer} onChange={(e) => setSigner(e.target.value)} />
        </label>
      </div>
    </EditorDialog>}
    {action?.mode === "delete" && <EditorDialog className="lai-dialog" title="Видалити з довідника?" submitLabel="Видалити" destructive
      onClose={close} submitDisabled={busy} onSubmit={(e) => {
        e.preventDefault();
        if (!busy) change(() => ({ ...state, inventory: state.inventory.filter((_, i) => i !== action.index) }), close);
      }}>
      <strong>{state.inventory[action.index]?.name} {state.inventory[action.index]?.serial}</strong>
      <p>Цей запис не потрапить до списаних. Акти з ним буде перевірено повторно.</p>
    </EditorDialog>}
  </section>;
}
