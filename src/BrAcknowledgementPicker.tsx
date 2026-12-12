import { useMemo, useState } from "react";
import { Users } from "lucide-react";
import { editorPersonnelRows, type BcsEditorData } from "./bcsEditorData";
import { BR_ACKNOWLEDGEMENTS_LIMIT, restoreBrAcknowledgements, sameSignerProfile, type BrAcknowledgement } from "./brFormModel";
import { EditorDialog } from "./EditorDialog";
import CustomSelect from "./CustomSelect";

type Profile = Omit<BrAcknowledgement, "id">;
const singleLine = (text: string) => text.replace(/\s+/gu, " ").trim();

export function acknowledgementProfiles(data: BcsEditorData, crewId = ""): Profile[] {
  const unique = new Map<string, Profile>();
  for (const { person, block } of editorPersonnelRows(data)) {
    if (crewId && (block.kind !== "crew" || block.id !== crewId)) continue;
    const fullName = singleLine(person.fullName);
    if (!fullName) continue;
    const profile = { fullName, rank: singleLine(person.rank), position: singleLine(person.position) };
    const key = JSON.stringify(profile).normalize().toLocaleLowerCase("uk");
    if (!unique.has(key)) unique.set(key, profile);
  }
  return [...unique.values()].sort((a, b) => a.fullName.localeCompare(b.fullName, "uk"));
}

export function appendAcknowledgements(current: readonly BrAcknowledgement[], picked: readonly Profile[]) {
  const next = [...current];
  for (const profile of picked) {
    if (next.some((entry) => sameSignerProfile(entry, profile))) continue;
    next.push({ id: globalThis.crypto.randomUUID(), fullName: profile.fullName, rank: profile.rank, position: profile.position });
  }
  if (next.length > BR_ACKNOWLEDGEMENTS_LIMIT) throw new Error("Забагато осіб для ознайомлення.");
  return restoreBrAcknowledgements(next)!;
}

interface Props {
  data: BcsEditorData;
  current: readonly BrAcknowledgement[];
  disabled: boolean;
  active: boolean;
  label?: string;
  onChange: (next: BrAcknowledgement[]) => boolean;
}

export default function BrAcknowledgementPicker({ data, current, disabled, active, onChange, label = "Вибрати з особового складу" }: Props) {
  const [open, setOpen] = useState(false);
  const [crewId, setCrewId] = useState("");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Profile[]>([]);
  const [error, setError] = useState("");
  const profiles = useMemo(() => open ? acknowledgementProfiles(data, crewId) : [], [open, data, crewId]);
  const crews = useMemo(() => data.blocks.filter((block) => block.kind === "crew" && block.name.trim()), [data.blocks]);
  const inList = (profile: Profile) => current.some((item) => sameSignerProfile(item, profile));
  const available = profiles.filter((profile) => !inList(profile));
  const terms = query.trim().toLocaleLowerCase("uk").split(/\s+/u);
  const results = profiles.filter(({ fullName, position, rank }) => {
    const label = [fullName, rank, position].join(" ").toLocaleLowerCase("uk");
    return terms.every((term) => label.includes(term));
  });
  const capacity = BR_ACKNOWLEDGEMENTS_LIMIT - current.length;
  function close() { setOpen(false); setCrewId(""); setQuery(""); setPicked([]); setError(""); }
  return <>
    <button type="button" className="crew-button" disabled={disabled || capacity <= 0} onClick={() => setOpen(true)}>
      <Users size={15} aria-hidden="true" />{label}
    </button>
    {open && active && <EditorDialog title="Особи для ознайомлення" className="br-people-dialog" onClose={close}
      submitLabel={'Додати · ' + picked.length} submitDisabled={disabled || !picked.length || picked.length > capacity}
      onSubmit={(event) => {
        event.preventDefault(); event.stopPropagation();
        if (disabled || !picked.length || picked.length > capacity) return;
        if (picked.some((profile) => !profiles.some((row) => sameSignerProfile(row, profile)))) {
          setPicked(picked.filter((profile) => profiles.some((row) => sameSignerProfile(row, profile))));
          setError("Довідник змінився. Повторно виберіть оновлені записи."); return;
        }
        try {
          if (onChange(appendAcknowledgements(current, picked))) close();
          else setError("Не вдалося додати список. Зміни ще не збережено.");
        } catch { setError("Перевірте довжину ПІБ, звання й посади в довіднику."); }
      }}>
      {crews.length > 0 && <div className="br-group-picker">
        <CustomSelect ariaLabel="Джерело списку ознайомлення" value={crewId} disabled={disabled} portal
          options={[{ value: "", label: "Поіменно" }, ...crews.map((crew, i) => ({
            value: crew.id, label: "Екіпаж · " + crew.name + (crews.some((other) => other.id !== crew.id && other.name === crew.name) ? " (" + (i + 1) + ")" : ""),
          }))]}
          onChange={(id) => {
            if (id === crewId) return;
            setCrewId(id); setQuery(""); setError("");
            const people = id ? acknowledgementProfiles(data, id).filter((profile) => !inList(profile)) : [];
            setPicked(people.length > capacity ? [] : people);
          }} />
        <span>Обрано {picked.length} з {capacity}</span>
      </div>}
      {crewId && available.length > capacity && <p className="br-form-warning" role="status">Склад перевищує ліміт. Відмітьте потрібних осіб вручну.</p>}
      <input aria-label="Знайти особу для ознайомлення" type="search" placeholder="ПІБ, звання або посада"
        value={query} disabled={disabled} onChange={(event) => setQuery(event.target.value)} />
      <div className="br-people-options">
        {results.map((profile) => {
          const added = inList(profile);
          const checked = picked.some((item) => sameSignerProfile(item, profile));
          return <label key={JSON.stringify(profile)}>
            <input type="checkbox" checked={added || checked} disabled={disabled || added || (!checked && picked.length >= capacity)}
              onChange={() => {
                setError("");
                setPicked(checked ? picked.filter((item) => !sameSignerProfile(item, profile)) : [...picked, profile]);
              }} />
            <span><strong>{profile.fullName}</strong><small>{[profile.rank, profile.position, added ? "Вже додано" : ""].filter(Boolean).join(" · ")}</small></span>
          </label>;
        })}
        {!results.length && <p className="br-muted">{profiles.length ? "Збігів немає." : crewId ? "В екіпажі немає записів із ПІБ." : "Заповніть ПІБ у вкладці «Дані»."}</p>}
      </div>
      {error && <p role="alert" className="br-form-warning">{error}</p>}
    </EditorDialog>}
  </>;
}
