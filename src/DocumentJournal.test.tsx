import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createBrWorkspace, restoreBrWorkspace, serializeBrWorkspace, validateBrDraftPayload } from "./brModel";
import DocumentJournal, { type DocumentJournalProps } from "./DocumentJournal";
import { createJournalSheet } from "./journalSheet";
import {
  filterJournal, journalDate, JOURNAL_LIMIT, JOURNAL_TEXT_LIMIT,
  restoreJournal, updateJournal, type JournalEntry,
} from "./documentJournalModel";

const entry: JournalEntry = { id: "entry-1", date: "2026-02-03", text: "  Запис & <текст>\r\n\tДодаток  ", brId: "br-a", pbdDate: "2026-02-04" };
const plain: JournalEntry = { id: "entry-2", date: "2026-02-02", text: "Інший запис" };
const props = (): DocumentJournalProps => ({
  entries: [plain, entry], brOptions: [{ value: "br-a", label: "БР №123" }], pbdOptions: [{ value: "2026-02-04", label: "ПБД за 04.02.2026" }],
  disabled: false, onChange: vi.fn(() => true), onOpenBr: vi.fn(), onOpenPbd: vi.fn(),
});

describe("manual document journal", () => {
  it("keeps legacy drafts without a journal and preserves exact text and links in a fresh copy", () => {
    expect(restoreJournal(undefined)).toBeUndefined();
    expect(restoreJournal([])).toEqual([]);
    const restored = restoreJournal(JSON.parse(JSON.stringify([entry, plain])))!;
    expect(restored).toEqual([entry, plain]);
    const copy = restoreJournal(restored)!;
    copy[0].text = "Новий текст";
    expect(restored).toEqual([entry, plain]);
    expect(journalDate(new Date("2026-12-11T23:30:00Z"))).toBe("2026-12-12");
  });
  it("survives a workspace round trip even after deletion of the last linked document", () => {
    const workspace = { ...createBrWorkspace(), journal: [entry, plain] };
    const payload = validateBrDraftPayload(serializeBrWorkspace(workspace));
    expect(restoreBrWorkspace(JSON.parse(payload))).toEqual(workspace);
    const invalid = { ...workspace, journal: [entry, entry] };
    expect(() => serializeBrWorkspace(invalid)).toThrow("ЖБД");
    expect(() => validateBrDraftPayload(JSON.stringify(invalid))).toThrow("ЖБД");
  });
  it("rejects invalid or duplicate entries instead of dropping any notes", () => {
    for (const value of [null, {}, [null], [entry, entry], Array(JOURNAL_LIMIT + 1), [false]]) {
      expect(() => restoreJournal(value)).toThrow("ЖБД");
    }
    for (const patch of [{ id: "" }, { id: "constructor" }, { id: "a".repeat(129) }, { date: "2026-02-29" },
      { text: " \t" }, { text: "\u0000" }, { text: "\ud800" }, { text: 1 }, { text: "я".repeat(JOURNAL_TEXT_LIMIT + 1) },
      { brId: null }, { brId: " " }, { pbdDate: "11.12.2026" }, { extra: true }]) {
      expect(() => restoreJournal([plain, { ...entry, ...patch }])).toThrow("ЖБД");
    }
    expect(restoreJournal([{ ...entry, text: "я".repeat(JOURNAL_TEXT_LIMIT) }])).toHaveLength(1);
  });
  it("protects stale edits and deletions, and never mutates the original list", () => {
    const entries = [plain, entry];
    const before = structuredClone(entries);
    const edit = { ...entry, brId: undefined, text: "Змінений текст" };
    expect(updateJournal(entries, entry, edit)).toEqual([plain, edit]);
    expect(updateJournal(entries, entry, null)).toEqual([plain]);
    expect(updateJournal([plain], null, entry)).toEqual([entry, plain]);
    expect(updateJournal(entries, null, entry)).toBeNull();
    expect(updateJournal(entries, edit, null)).toBeNull();
    expect(updateJournal(entries, edit, entry)).toBeNull();
    expect(updateJournal([plain], entry, edit)).toBeNull();
    expect(updateJournal(entries, entry, plain)).toBeNull();
    expect(entries).toEqual(before);
  });
  it("filters by the journal date separately from report date and searches linked titles", () => {
    const entries = [plain, entry];
    const br = new Map([["br-a", "БР №123"]]);
    const pbd = new Map([["2026-02-04", "ПБД за 04.02.2026"]]);
    expect(filterJournal(entries, "", "", br, pbd)).toEqual([entry, plain]);
    expect(filterJournal(entries, entry.date, "04.02.2026 ЗапиС №123", br, pbd)).toEqual([entry]);
    expect(filterJournal(entries, entry.pbdDate!, "", br, pbd)).toEqual([]);
    expect(filterJournal(entries, "", "інший", br, pbd)).toEqual([plain]);
    expect(entries).toEqual([plain, entry]);
  });
  it("renders literal notes, named links and save status without any automatic write", () => {
    const value = props();
    const markup = renderToStaticMarkup(<DocumentJournal {...value} status={<span>Збережено</span>} />);
    for (const label of ["БР №123", "ПБД за 04.02.2026", "Запис &amp; &lt;текст&gt;", "Збережено", "Додати запис"]) {
      expect(markup).toContain(label);
    }
    expect(value.onChange).not.toHaveBeenCalled();
    expect(value.onOpenBr).not.toHaveBeenCalled();
    expect(value.onOpenPbd).not.toHaveBeenCalled();
  });
  it("keeps unavailable source links visible alongside the original notes", () => {
    const value = props();
    const markup = renderToStaticMarkup(<DocumentJournal {...value} brOptions={[]} pbdOptions={[]} />);
    expect(markup).toContain("БР недоступний");
    expect(markup).toContain("ПБД за 04.02.2026 недоступне");
    expect(markup).toContain("Додаток");
    expect(value.onChange).not.toHaveBeenCalled();
  });
  it("does not invent journal entries, even when source documents exist", () => {
    const value = props();
    const markup = renderToStaticMarkup(<DocumentJournal {...value} entries={[]} disabled />);
    expect(markup).toContain("У журналі ще немає записів");
    expect(markup).not.toContain("БР №123");
    expect(markup).toContain('disabled=""');
    expect(value.onChange).not.toHaveBeenCalled();
  });
});

it("indexes a historical place name independently from the text and rejects mixed modes", () => {
  const item = { ...entry, place: { kind: "area" as const, name: "Приклад" } };
  const [saved] = restoreJournal([item])!;
  item.place.name = "Інша назва";
  expect(filterJournal([saved], "", "приклад", new Map(), new Map())).toEqual([saved]);
  expect(updateJournal([saved], item, null)).toBeNull();
  expect(restoreJournal([{ ...entry, place: { kind: "position", name: "Зразок" } }])![0].place?.name).toBe("Зразок");
  for (const place of [null, {}, { kind: "other", name: "Зразок" }, { kind: "area", name: " " }, { kind: "position", name: "X", area: "Y" }]) {
    expect(() => restoreJournal([{ ...entry, place }])).toThrow();
  }
});

describe("daily journal screen", () => {
  const daily = () => ({ native: true, reports: null, onEdit: vi.fn(() => true), onSaveAs: vi.fn(), onOpenFolder: vi.fn() });

  it("resumes the journal day and view unless a document opens an explicit link", () => {
    const saved = { dayDate: "2026-01-02", showEntries: false, date: "", query: "", page: 0,
      scroll: new Map(), narrowView: "document" as const };
    const navigation = { current: saved };
    const value = { ...props(), daily: daily(), navigation };
    const day = renderToStaticMarkup(<DocumentJournal {...value} />);
    expect(day).toContain('value="2026-01-02"');
    expect(day).toContain("pbd-show-document");
    navigation.current = { ...saved, showEntries: true, query: "Примітка" };
    expect(renderToStaticMarkup(<DocumentJournal {...value} />)).toContain('value="Примітка"');
    const linked = renderToStaticMarkup(<DocumentJournal {...value} initialReference={{ pbdDate: entry.date }} />);
    expect(linked).toContain('value="' + entry.date + '"');
    expect(linked).not.toContain('value="Примітка"');
    expect(value.daily.onEdit).not.toHaveBeenCalled();
  });

  it("opens a linked day directly, next to its preview, without changing a document or opening a dialog", () => {
    const value = props();
    const actions = daily();
    const markup = renderToStaticMarkup(<DocumentJournal {...value} initialReference={{ pbdDate: entry.date }}
      daily={{ ...actions, status: <span>Збережено в архів</span> }} />);
    for (const label of ["Попередня дата ЖБД", "Наступна дата ЖБД", 'value="' + entry.date + '"',
      "Запис &amp; &lt;текст&gt;", "Відкрити папку", "Зберегти як…", "Перегляд Word", "Збережено в архів"]) {
      expect(markup).toContain(label);
    }
    expect(markup).not.toContain(plain.text);
    for (const label of ['role="dialog"', "Сформувати ЖБД", "Вибрати папку", "Зберегти чернетку", "Зберегти день і книгу"]) {
      expect(markup).not.toContain(label);
    }
    expect(value.onChange).not.toHaveBeenCalled();
    expect(actions.onEdit).not.toHaveBeenCalled();
    expect(actions.onSaveAs).not.toHaveBeenCalled();
    expect(actions.onOpenFolder).not.toHaveBeenCalled();
  });

  it("previews the seven defaults with correct numbering, without writing anything on navigation", () => {
    const actions = daily();
    const markup = renderToStaticMarkup(<DocumentJournal {...props()} entries={[]} daily={actions} />);
    expect(markup.match(/>Без змін\.<\/textarea>/gu)).toHaveLength(4);
    expect(markup.match(/>Відсутні\.<\/textarea>/gu)).toHaveLength(3);
    expect(markup.match(/<small>З шаблону<\/small>/gu)).toHaveLength(7);
    expect(markup).toMatch(/<strong>10\.1 [\s\S]+<strong>10\.2\. [\s\S]+<strong>10\.3\. /u);
    expect(markup).not.toContain("<strong>9.1");
    expect(markup).toContain("Оновити перегляд Word");
    expect(actions.onEdit).not.toHaveBeenCalled();
    expect(actions.onSaveAs).not.toHaveBeenCalled();
  });

  it("does not start a Word preview or enable saving when all sections were manually cleared", () => {
    const sheet = createJournalSheet(entry.date);
    sheet.manual = Object.keys(sheet.fields);
    for (const id of sheet.manual) sheet.fields[id] = "";
    const markup = renderToStaticMarkup(<DocumentJournal {...props()} entries={[]} initialReference={{ pbdDate: entry.date }}
      daily={{ ...daily(), sheets: { [entry.date]: sheet } }} />);
    expect(markup).toContain("Заповніть хоча б один пункт");
    expect(markup).toMatch(/class="crew-button primary" disabled=""/u);
    expect(markup).not.toContain("Оновити перегляд Word");
  });
});
