import { describe, expect, it } from "vitest";
import { type BrWorkspaceState, createBrWorkspace, restoreBrWorkspace, serializeBrWorkspace, validateBrDraftPayload } from "./brModel";
import headings from "./journalHeadings.json";
import { buildJournalDay, createJournalSheet, editJournalSheet, journalDocument, restoreJournalSheets, syncJournalSheet } from "./journalSheet";
import { createPbdEvent, createPbdSectionFacts, createPbdWorkspace, PBD_SECTIONS } from "./pbdModel";
import { emptyPbdStructured, PBD_STRUCTURED_BLOCKS } from "./pbdStructured";

const date = "2026-12-03";
const template = {
  "1": "Без змін.", "2": "Без змін.", "3": "Без змін.", "4": "Без змін.",
  "5": "", "6": "", "6.1": "", "6.2": "", "7": "", "8": "", "9": "", "10": "",
  "10.1": "Відсутні.", "10.2": "Відсутні.", "10.3": "Відсутні.", "11": "",
};
const report = () => createPbdWorkspace(date, "Відділ тестування").days[date];
const settings = { signerFullName: "Підписант А", signerRank: "А", signerPosition: "Секретар", unitFullNameGenitive: "канцелярії" };

describe("daily journal snapshot", () => {
  it("creates all manual sections without making up facts and excludes empty renderer prompts", () => {
    const day = report();
    day.structured = { ...emptyPbdStructured(), catalogVersion: 1,
      modes: Object.fromEntries(PBD_STRUCTURED_BLOCKS.map((id) => [id, "structured"])) };
    day.facts = createPbdSectionFacts();
    day.facts.active = { composition_changes: true, enemy_actions: true, completeness: true, assault_actions: true };
    const sheet = createJournalSheet(date, day, [], "", settings);
    expect(sheet).toMatchObject({ date, time: "23:59", title: "ЖУРНАЛ БОЙОВИХ ДІЙ КАНЦЕЛЯРІЇ", note: "Карта\n1:100 000",
      position: settings.signerPosition, rank: settings.signerRank, signer: settings.signerFullName });
    expect(sheet.fields).toEqual(template);
    expect(createJournalSheet(date).fields).toEqual(template);
    expect(headings.slice(-6).map(({ id }) => id)).toEqual(["9", "10", "10.1", "10.2", "10.3", "11"]);
    for (const { id, title } of headings) expect(title.split(" ")[0].replace(/\.$/u, "")).toBe(id);
  });
  it("distinguishes an untouched report from explicitly entered text matching a default", () => {
    const day = report();
    expect(createJournalSheet(date, day).fields).toEqual(template);
    day.values.composition_changes = "—";
    day.values.assault_actions = "Події ще не внесено.";
    const sheet = createJournalSheet(date, day);
    expect(sheet.fields["1"]).toBe("—");
    expect(sheet.fields["6.2"]).toBe("Події ще не внесено.");
    expect(sheet.fields["10.1"]).toBe("Відсутні.");
  });
  it("uses only the chosen date and never combines signers", () => {
    const day = report();
    day.values.signer_given_name = "Олена";
    day.values.signer_surname = "Тестова";
    day.values.composition_changes = "Старий запис";
    expect(createJournalSheet(date, day, [], "", settings)).toMatchObject({ signer: "Олена ТЕСТОВА", rank: "", position: "" });
    const other = createJournalSheet("2026-12-04", day, [{ id: "1", date, text: "Інший день" }], "Архів");
    expect(other.title).toBe("ЖУРНАЛ БОЙОВИХ ДІЙ АРХІВ");
    expect(other.signer).toBe("");
    expect(other.fields).toEqual(template);
    expect(() => createJournalSheet("2026-11-31")).toThrow("ЖБД");
  });
  it("uses the template for zeros, empty descriptions and the structured no-change selection", () => {
    const day = report();
    for (const { fields } of PBD_SECTIONS) {
      for (const { key, numeric } of fields) if (numeric) day.values[key] = "0";
    }
    day.values.equipment_losses_details = "—";
    day.values.ammunition_expenses = " 00 ";
    day.facts = createPbdSectionFacts();
    day.facts.active.composition_changes = true;
    day.facts.compositionChanges.state = "none";
    expect(createJournalSheet(date, day).fields).toEqual(template);
    day.values.own_personnel_total = "2";
    day.values.equipment_losses_details = "Відсутні.";
    const result = buildJournalDay(date, day);
    expect(result.sheet.fields).toEqual({ ...template, "10.1": "" });
    expect(result.review).toContainEqual({ section: "10.1", reportDate: date, text: "Загальні втрати — 2" });
    expect(day.values.own_personnel_other).toBe("0");
  });
  it("removes an obsolete 9.1 heading but preserves body text, dates and references", () => {
    const day = report();
    day.values.equipment_losses_details = "9.1. Втрати своїх військ:\r\nАбзац, див. 9.1";
    day.values.ammunition_expenses = "9.12.2026";
    const sheet = createJournalSheet(date, day);
    expect(sheet.fields["10.1"]).toBe("Абзац, див. 9.1");
    expect(sheet.fields["10.3"]).toBe("");
    expect(buildJournalDay(date, day).review).toContainEqual({ section: "10.3", reportDate: date, text: "9.12.2026" });
    const fields = { ...sheet.fields, "10": "9.1.", "9.1": "9.1 Втрати своїх військ: Вручну" };
    Reflect.deleteProperty(fields, "10.1");
    const old = { [date]: { ...sheet, fields, manual: ["9.1"] } };
    const restored = restoreJournalSheets(old)![date];
    expect(restored.fields).not.toHaveProperty(["9.1"]);
    expect(restored.fields["10"]).toBe("");
    expect(restored.manual).toEqual(["10.1"]);
    expect(syncJournalSheet(restored, sheet).fields["10.1"]).toBe("Вручну");
    expect(old[date].manual).toEqual(["9.1"]);
  });
  it("copies the changed sections, leaving unassigned paragraphs editable", () => {
    const day = report();
    Object.assign(day.values, { composition_changes: "Старий текст", force_composition: "Відділ", completeness: "Відомість",
      enemy_actions: "Запис А", assault_actions: "Запис Б", equipment_losses_details: "Пояснення",
      own_personnel_total: "0", enemy_personnel: "2", ammunition_expenses: "Відомість № 1", next_tasks: "Тільки на завтра" });
    day.facts = createPbdSectionFacts();
    day.facts.active.composition_changes = true;
    day.facts.compositionChanges = { state: "yes", text: "Новий текст" };
    const sheet = createJournalSheet(date, day);
    expect(sheet.fields).toMatchObject({ "1": "Новий текст", "2": "Відділ\nВідомість", "6.1": "Запис А", "6.2": "Запис Б",
      "7": "", "10.1": "Пояснення", "10.2": "", "10.3": "", "11": "" });
    expect(buildJournalDay(date, day).review).toEqual([
      { section: "10.2", reportDate: date, text: "Особовий склад — 2" },
      { section: "10.3", reportDate: date, text: "Відомість № 1" },
    ]);
    expect(Object.values(sheet.fields).join(" ")).not.toContain("Тільки на завтра");
    day.facts.compositionChanges.text = "Виправили після збереження";
    expect(sheet.fields["1"]).toBe("Новий текст");
  });
  it("keeps the report event order and appends distinct daily notes oldest first", () => {
    const day = report();
    day.events = [{ ...createPbdEvent(date), time: "11:00", text: "Обговорення" },
      { ...createPbdEvent(date), time: "09:00", text: "Реєстрація" },
      { ...createPbdEvent(date), included: false, text: "Чернетка" }];
    const entries = ["Другий", "Перший", "Перший", "Обговорення"].map((text, i) => ({ id: String(i), date, text }));
    const before = structuredClone({ day, entries });
    const text = createJournalSheet(date, day, entries).fields["6.2"];
    expect(text).toMatch(/Реєстрація[\s\S]*Обговорення\nПерший\nДругий$/u);
    expect(text.match(/Обговорення/gu)).toHaveLength(1);
    expect(text).not.toContain("Чернетка");
    expect({ day, entries }).toEqual(before);
  });
  it("preserves manual text, spacing and independent copies when restoring", () => {
    expect(restoreJournalSheets(undefined)).toBeUndefined();
    const sheet = createJournalSheet(date);
    sheet.fields["5"] = "  Текст&<>\n\t".padEnd(256 * 1024, "я");
    const saved = { [date]: sheet };
    const copy = restoreJournalSheets(JSON.parse(JSON.stringify(saved)))!;
    expect(copy).toEqual(saved);
    copy[date].fields["5"] = "Зміна";
    expect(sheet.fields["5"]).toContain("Текст");
  });
  it("rejects invalid or oversized snapshots instead of removing sections", () => {
    const sheet = createJournalSheet(date);
    for (const patch of [{ time: "24:00" }, { date: "2026-12-04" }, { time: "1:00" }, { rank: 2 }, { extra: 0 },
      { fields: {} }, { fields: { ...sheet.fields, "12": "" } }, { fields: { ...sheet.fields, "9": "\u0001" } },
      { title: "\ud800" }, { note: "а".repeat(256 * 1024 + 1) }]) {
      expect(() => restoreJournalSheets({ [date]: { ...sheet, ...patch } })).toThrow("ЖБД");
    }
    for (const bad of [null, [], false, { invalid: sheet }, { [date]: [] }]) expect(() => restoreJournalSheets(bad)).toThrow("ЖБД");
  });
});

describe("daily sheets in the existing workspace", () => {
  const journal = [{ id: "entry", date, text: "Окремий запис", pbdDate: date }];
  const legacy = { ...createBrWorkspace(), initialized: true, journal };

  it("loads old drafts without adding fields or changing the saved entries", () => {
    for (const workspace of [createBrWorkspace(), legacy]) {
      const restored = restoreBrWorkspace(JSON.parse(validateBrDraftPayload(JSON.stringify(workspace))));
      expect(restored).toStrictEqual(workspace);
      expect(JSON.parse(serializeBrWorkspace(restored))).toStrictEqual(workspace);
    }
  });

  it("keeps the folder, independent daily sheets, edits and original entries through a JSON round trip", () => {
    const sheet = createJournalSheet(date, report(), journal);
    sheet.fields["5"] = "Ручний абзац.\n\tЗ відступом.";
    const next = createJournalSheet("2026-12-04");
    next.fields["5"] = "Текст іншої доби.";
    const workspace = { ...legacy, journalSheets: { [date]: sheet, [next.date]: next }, journalFolder: "C:\\Документи\\Архів за грудень" };
    const payload = serializeBrWorkspace(workspace);
    expect(validateBrDraftPayload(payload)).toBe(payload);
    const restored = restoreBrWorkspace(JSON.parse(payload));
    expect(restored).toStrictEqual(workspace);
    expect(restored.journalSheets?.[date].fields["6.2"]).toBe(journal[0].text);
    expect(restored.journalSheets?.[next.date].fields["6.2"]).toBe("");
  });

  it("rejects bad folders or mismatched sheets both before saving and on import", () => {
    const sheet = createJournalSheet(date);
    const journalSheets = { [date]: sheet };
    const original = { ...legacy, journalSheets, journalFolder: "/tmp/Архів" };
    const before = structuredClone(original);
    const invalidPatches: Partial<BrWorkspaceState>[] = [{ journalFolder: " " }, { journalFolder: "/tmp/\nfoo" }, { journalFolder: "/".repeat(4097) },
      { journalSheets: { "2026-12-05": sheet } }, { journalSheets: { [date]: { ...sheet, time: "12:99" } } },
      { journalSheets: { [date]: { ...sheet, fields: {} } } }];
    for (const patch of invalidPatches) {
      const invalid = { ...original, ...patch };
      expect(() => serializeBrWorkspace(invalid)).toThrow("ЖБД");
      expect(() => validateBrDraftPayload(JSON.stringify(invalid))).toThrow("ЖБД");
    }
    expect(original).toStrictEqual(before);
  });
});

describe("automatic journal day refresh", () => {
  function source(first: string, second: string, signature = "А") {
    const day = report();
    day.values.composition_changes = first;
    return createJournalSheet(date, day, [{ id: "note", date, text: second }], "", {
      signerFullName: "Підписант " + signature, signerRank: "Ранг " + signature, signerPosition: "Посада " + signature,
    });
  }

  it("updates only automatic paragraphs from the latest sources and reuses unchanged state", () => {
    const original = source("Початковий запис", "Перша нотатка");
    const saved = syncJournalSheet(undefined, original);
    expect(saved.manual).toEqual([]);
    expect(syncJournalSheet(saved, structuredClone(original))).toBe(saved);
    const revised = source("Змінений запис", "Оновлена нотатка", "Б");
    const current = syncJournalSheet(saved, revised);
    expect(current.fields).toMatchObject({ "1": "Змінений запис", "6.2": "Оновлена нотатка" });
    expect(current.signer).toBe("Підписант Б");
    expect(saved.fields["1"]).toBe("Початковий запис");
    expect(syncJournalSheet(current, revised)).toBe(current);
    const removed = syncJournalSheet(current, createJournalSheet(date));
    expect(removed.fields["1"]).toBe("Без змін.");
    expect(removed.fields["6.2"]).toBe("");
    expect(removed.signer).toBe("");
  });

  it("preserves edits and cleared fields through a full draft reload, including all signatory details", () => {
    const initial = source("Початковий запис", "Перша нотатка");
    const saved = editJournalSheet(undefined, {
      ...initial, time: "18:05", note: "", title: "Архів", signer: "",
      fields: { ...initial.fields, "1": "", "5": "Ручний текст" },
    }, initial);
    const payload = serializeBrWorkspace({ ...createBrWorkspace(), journalSheets: { [date]: saved } });
    const restored = restoreBrWorkspace(JSON.parse(payload)).journalSheets![date];
    const revised = source("Новий запис", "Друга нотатка", "Б");
    const merged = syncJournalSheet(restored, revised);
    expect(merged).toMatchObject({ title: "Архів", note: "", time: "18:05",
      signer: "", position: "Посада А", rank: "Ранг А",
      fields: { "1": "", "5": "Ручний текст", "6.2": "Друга нотатка" } });
    expect(merged.manual).toHaveLength(6);
    expect(JSON.stringify(merged.manual)).not.toContain("Ручний текст");
    const outgoing = journalDocument(merged);
    expect(Object.keys(outgoing).sort()).toEqual(Object.keys(initial).sort());
    expect(outgoing).not.toHaveProperty("manual");
    outgoing.fields["5"] = "Зміна";
    expect(merged.fields["5"]).toBe("Ручний текст");
  });

  it("never treats incidental matching text as consent to overwrite an edited paragraph", () => {
    const original = source("Початок", "Додаток");
    const edited = editJournalSheet(undefined, { ...original, fields: { ...original.fields, "1": "Збережено" } }, original);
    const sameText = source("Збережено", "Додаток");
    expect(syncJournalSheet(edited, sameText)).toBe(edited);
    expect(editJournalSheet(edited, structuredClone(edited), sameText)).toBe(edited);
    const newer = source("Виправлено", "Додаток");
    expect(syncJournalSheet(edited, newer).fields["1"]).toBe("Збережено");
    const accepted = editJournalSheet(edited, { ...edited, fields: { ...edited.fields, "1": newer.fields["1"] } }, newer);
    expect(accepted.manual).toEqual([]);
    expect(syncJournalSheet(accepted, original).fields["1"]).toBe("Початок");
  });

  it("keeps a manually cleared default and an edited subheading after restart and a PBD update", () => {
    const initial = createJournalSheet(date);
    const edited = editJournalSheet(undefined, { ...initial,
      fields: { ...initial.fields, "10.1": "Вручну", "10.3": "" } }, initial);
    const restored = restoreJournalSheets(JSON.parse(JSON.stringify({ [date]: edited })))![date];
    const day = report();
    Object.assign(day.values, { equipment_losses_details: "Текст", enemy_personnel: "3", ammunition_expenses: "Інше" });
    const { sheet, review } = buildJournalDay(date, day);
    const updated = syncJournalSheet(restored, sheet);
    expect(review).toContainEqual({ section: "10.2", reportDate: date, text: "Особовий склад — 3" });
    expect(journalDocument(updated).fields).toEqual({ ...template, "10.1": "Вручну", "10.2": "", "10.3": "" });
    expect(syncJournalSheet(updated, initial).fields).toEqual({ ...template, "10.1": "Вручну", "10.3": "" });
  });

  it("retains manual clearing when an automatic source is later filled", () => {
    const empty = createJournalSheet(date);
    const typed = editJournalSheet(undefined, { ...empty, fields: { ...empty.fields, "1": "Тимчасово" } }, empty);
    const cleared = editJournalSheet(typed, { ...typed, fields: { ...typed.fields, "1": "" } }, empty);
    expect(syncJournalSheet(cleared, source("Новий запис", "Нотатка")).fields["1"]).toBe("");
  });

  it("keeps independent dates and refuses to apply edits to a different date", () => {
    const first = source("День А", "Нотатка А");
    const edited = editJournalSheet(undefined, { ...first, rank: "Вписано вручну" }, first);
    const otherDay = "2026-12-04";
    const second = createJournalSheet(otherDay, undefined, [{ date: otherDay, id: "b", text: "Нотатка Б" }]);
    const next = syncJournalSheet(edited, second);
    expect(next.date).toBe(otherDay);
    expect(next.rank).toBe("");
    expect(next.fields["6.2"]).toBe("Нотатка Б");
    expect(next.manual).toEqual([]);
    expect(() => editJournalSheet(edited, first, second)).toThrow("Дата");
    expect(edited.rank).toBe("Вписано вручну");
  });

  it("keeps historical snapshots and rejects malformed ownership data", () => {
    const legacy = createJournalSheet(date);
    const update = source("Новий запис", "Додаток");
    expect(syncJournalSheet(legacy, update)).toBe(legacy);
    const accepted = editJournalSheet(legacy, { ...legacy, fields: { ...legacy.fields, "1": "Новий запис" } }, update);
    const result = syncJournalSheet(accepted, source("Виправлено", "Інша нотатка"));
    expect(result.fields["1"]).toBe("Виправлено");
    expect(result.fields["6.2"]).toBe("");
    for (const manual of [null, 1, "signer", ["signer", "signer"], ["unknown"], ["__proto__"], [1], ["fields"], ["date"]]) {
      expect(() => restoreJournalSheets({ [date]: { ...legacy, manual } })).toThrow("ЖБД");
    }
  });
});
