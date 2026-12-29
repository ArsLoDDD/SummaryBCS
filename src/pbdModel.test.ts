import { describe, expect, it } from "vitest";
import {
  PBD_PARAMETER_FIELDS, PBD_SECTIONS, PBD_TEMPLATE_KEYS, buildPbdDocument, createPbdEvent,
  createPbdShelling, createPbdWorkspace, fillEmptyPbdCounts, initialPbdDate, openPbdDate, pbdDocumentText,
  pbdExportIssues, pbdFileName, pbdParticipants, pbdPeriod, pbdUnmappedTemplateKeys,
  restorePbdWorkspace, setPbdCountDefaults, shiftPbdDate, updatePbdDay, validatePbdDraftPayload, withPbdCountDefaults,
} from "./pbdModel";
import { changedJournalDays, hasReportContent } from "./documentArchive";
import { normalizeEditorData } from "./bcsEditorData";
import { createBlock, emptyPerson, personKey } from "./structure";

function readyDay() {
  const day = createPbdWorkspace("2026-12-08", "1 РУБпАК").days["2026-12-08"];
  for (const item of PBD_PARAMETER_FIELDS.filter((field) => field.required)) day.values[item.key] ||= "ТЕСТ";
  return day;
}
describe("standalone PBD model", () => {
  it("opts into zeros for this report and fresh dates without publishing a preview or changing history", () => {
    const old = "2026-12-07", date = "2026-12-08", fresh = "2026-12-09";
    const current = openPbdDate(createPbdWorkspace(old), date, "");
    const snapshot = { enemy_personnel: "3", own_equipment_total: "", equipment_losses_details: "Рядок" };
    Object.assign(current.days[date].values, snapshot);
    const enabled = setPbdCountDefaults(current, true);
    expect(current.days[date].values).toMatchObject(snapshot);
    expect(enabled.days[old]).toBe(current.days[old]);
    expect(enabled.days[date].values).toMatchObject({ ...snapshot, own_equipment_total: "0", own_personnel_total: "0" });
    expect(setPbdCountDefaults(enabled, true)).toBe(enabled);

    const opened = openPbdDate(enabled, fresh, "");
    expect(changedJournalDays(enabled, opened)).toEqual([]);
    const reload = restorePbdWorkspace(JSON.parse(validatePbdDraftPayload(JSON.stringify(opened))));
    expect(reload).toEqual(opened);
    expect(hasReportContent(reload.days[fresh])).toBe(false);
    expect(withPbdCountDefaults(reload.days[fresh]).values.enemy_personnel).toBe("0");
    expect(buildPbdDocument(reload.days[fresh]).values.own_equipment_total).toBe("0");
    expect(reload.days[fresh].values.own_equipment_total).toBeUndefined();
    expect(changedJournalDays(undefined, reload).map((sheet) => sheet.date)).toEqual([date]);

    const edited = updatePbdDay(reload, (day) => ({ ...day, values: { ...day.values, own_personnel_total: "", enemy_personnel: "7" } }));
    expect(hasReportContent(edited.days[fresh])).toBe(true);
    expect(edited.days[fresh].values.own_equipment_total).toBe("0");
    const saved = restorePbdWorkspace(JSON.parse(validatePbdDraftPayload(JSON.stringify(edited))));
    expect(withPbdCountDefaults(saved.days[fresh]).values.own_personnel_total).toBe("");
    expect(buildPbdDocument(saved.days[fresh]).values.own_personnel_total).toBe("—");
    expect(withPbdCountDefaults(saved.days[old]).values.enemy_personnel).toBeUndefined();
    const pending = openPbdDate(saved, "2026-12-10", "");
    const disabled = setPbdCountDefaults(pending, false);
    expect(disabled.days[fresh]).toBe(saved.days[fresh]);
    expect(disabled.days[fresh].values.enemy_personnel).toBe("7");
    expect(buildPbdDocument(disabled.days["2026-12-10"]).values.enemy_personnel).toBe("—");
    expect(changedJournalDays(pending, disabled)).toEqual([]);
    expect(openPbdDate(disabled, "2026-12-11", "").days["2026-12-11"].pendingCountDefaults).toBeUndefined();
  });

  it("keeps old draft payloads intact and rejects malformed zero preferences", () => {
    const date = "2026-12-08";
    const old = createPbdWorkspace(date);
    expect(restorePbdWorkspace(old)).toStrictEqual(old);
    expect(() => restorePbdWorkspace({ ...old, zeroNewCounts: "true" })).toThrow();
    expect(() => restorePbdWorkspace({ ...old, days: { [date]: { ...old.days[date], pendingCountDefaults: 1 } } })).toThrow();
  });
  it.each(["enemy", "personnel-losses", "equipment-losses"])("fills empty counts only in the selected section %s and day", (sectionId) => {
    const previousDate = "2026-12-08";
    const date = "2026-12-09";
    const state = openPbdDate(createPbdWorkspace(previousDate), date, "");
    const section = PBD_SECTIONS.find(({ id }) => id === sectionId)!;
    const counts = section.fields.filter((field) => field.numeric);
    const [first, second, third] = counts;
    const values = state.days[date].values;
    values[first.key] = "8";
    values[second.key] = "0";
    values[third.key] = " ";
    values.equipment_losses_details = "Ручний опис";
    const before = structuredClone(state);
    const edited = updatePbdDay(state, (day) => fillEmptyPbdCounts(day, section));
    expect(state).toEqual(before);
    expect(edited.days[previousDate]).toBe(state.days[previousDate]);
    const current = edited.days[date];
    const expected = { ...values };
    for (const { key } of counts.slice(1)) expected[key] = "0";
    expect(current.values).toEqual(expected);
    expect(fillEmptyPbdCounts(current, section)).toBe(current);
    const doc = buildPbdDocument(current);
    for (const { key } of counts) expect(doc.values[key]).toBe(expected[key]);
    current.values[third.key] = "4";
    const saved = restorePbdWorkspace(JSON.parse(validatePbdDraftPayload(JSON.stringify(edited))));
    expect(saved.days[date].values[third.key]).toBe("4");
    expect(saved.days[previousDate]).toEqual(before.days[previousDate]);
    const next = openPbdDate(saved, "2026-12-10", "");
    expect(next.days["2026-12-10"].values[first.key]).toBeUndefined();
  });
  it("addresses the report through the staff planning group in the visible preview", () => {
    const text = pbdDocumentText(readyDay());
    expect(text).toContain("(через групу планування штабу)");
    expect(text).not.toContain("(через групу бойового управління штабу)");
  });
  it("owns every placeholder of the original Word template exactly once", () => {
    expect(PBD_TEMPLATE_KEYS).toHaveLength(131);
    expect(pbdUnmappedTemplateKeys()).toEqual([]);
    const keys = [...PBD_PARAMETER_FIELDS, ...PBD_SECTIONS.flatMap((section) => section.fields)].map((field) => field.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => PBD_TEMPLATE_KEYS.includes(key))).toBe(true);
    expect(keys).not.toContain("period_events");
  });
  it("does not invent completeness percentages, losses, KSP, events or participants", () => {
    const day = createPbdWorkspace("2026-12-08", "1 РУБпАК").days["2026-12-08"];
    expect(day.values).toEqual({ unit_short_name: "1 РУБпАК" });
    expect(day.events).toEqual([]);
    expect(day.shellings).toEqual([]);
    const built = buildPbdDocument(day);
    expect(built.values.completeness).toBe("не заповнено");
    expect(built.values.enemy_personnel).toBe("—");
    expect(built.values.own_personnel_total).toBe("—");
    expect(built.values.period_events).toBe("Події ще не внесено.");
    expect(built.values.ksp_outskirts).not.toContain("південні");
  });
  it("uses the original 18:01 to 18:00 reporting period across month/year/leap boundaries", () => {
    expect(pbdPeriod("2027-01-01")).toEqual({ startDate: "2026-12-31", startTime: "18:01", endDate: "2027-01-01", endTime: "18:00" });
    expect(shiftPbdDate("2028-03-01", -1)).toBe("2028-02-29");
    expect(shiftPbdDate("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("defaults to the current calendar date in Kyiv, including before noon and after midnight", () => {
    expect(initialPbdDate(new Date("2026-12-07T21:59:00Z"))).toBe("2026-12-07");
    expect(initialPbdDate(new Date("2026-12-07T22:01:00Z"))).toBe("2026-12-08");
    expect(initialPbdDate(new Date("2026-12-08T09:59:00Z"))).toBe("2026-12-08");
    expect(initialPbdDate(new Date("2026-12-08T10:00:00Z"))).toBe("2026-12-08");
  });
  it("keeps separate days and carries only parameters, not report number or facts", () => {
    const state = createPbdWorkspace("2026-12-08", "1 РУБпАК");
    state.days[state.selectedDate] = { ...readyDay(), events: [{ ...createPbdEvent(state.selectedDate), text: "Подія першої доби" }] };
    state.days[state.selectedDate].values.completeness = "100% — ТЕСТ";
    state.days[state.selectedDate].values.enemy_personnel = "3";
    const before = structuredClone(state);
    const next = openPbdDate(state, "2026-12-09", "2 РУБпАК");
    expect(state).toEqual(before);
    expect(next.days["2026-12-09"].events).toEqual([]);
    expect(next.days["2026-12-09"].values).toMatchObject({ unit_short_name: "2 РУБпАК", recipient: "ТЕСТ" });
    expect(next.days["2026-12-09"].values.report_number).toBeUndefined();
    expect(next.days["2026-12-09"].values.completeness).toBeUndefined();
    expect(next.days["2026-12-09"].values.enemy_personnel).toBeUndefined();
    expect(openPbdDate(next, "2026-12-08", "ЗМІНЕНА НАЗВА").days["2026-12-08"]).toEqual(before.days["2026-12-08"]);
  });
  it("uses the configured battalion on the first date without overriding a separately entered name or a cleared field", () => {
    const first = "2026-12-07", second = "2026-12-08";
    const state = createPbdWorkspace(first, "Рота", { battalionShortName: "  Бат А " });
    const day = state.days[first];
    expect(day.values.military_unit_short_name).toBe("Бат А");
    expect(buildPbdDocument(day).values.battalion_short_name).toBe("Бат А");
    expect(hasReportContent(day)).toBe(false);
    day.values.battalion_short_name = "Назва у завданнях";
    day.values.military_unit_short_name = "";
    const next = openPbdDate(restorePbdWorkspace(state), second, "Рота", { battalionShortName: "Бат Б" });
    expect(next.days[second].values).toMatchObject({ military_unit_short_name: "", battalion_short_name: "Назва у завданнях" });
    expect(openPbdDate(next, first, "Рота", { battalionShortName: "Бат Б" }).days[first]).toEqual(day);
  });
  it("recovers battalion fields after visiting an empty day or an unrelated import, without copying the report", () => {
    const blank = "2026-12-06", filled = "2026-12-07", imported = "2026-12-08", next = "2026-12-09";
    const settings = { battalionShortName: "Бат А" };
    const state = openPbdDate(createPbdWorkspace(blank, "Рота", settings), filled, "Рота", settings);
    const names = { recipient: "Адресат", military_unit_short_name: "Бат Б", battalion_short_name: "Назва у завданнях" };
    Object.assign(state.days[filled].values, names, { report_number: "432", ksp_name: "КСП", completeness: "75%" });
    state.days[filled].events.push(createPbdEvent(filled));
    state.days[imported] = { date: imported, importedWord: true, values: { unit_short_name: "Інша рота", recipient: "Інший адресат" }, events: [], shellings: [] };
    for (const selectedDate of [blank, imported]) {
      const restored = restorePbdWorkspace(JSON.parse(JSON.stringify({ ...state, selectedDate })));
      const fresh = openPbdDate(restored, next, "Рота", settings);
      expect(fresh.days[next]).toEqual({ date: next, values: { unit_short_name: "Рота", ...names }, events: [], shellings: [] });
      expect(fresh.days[selectedDate]).toEqual(state.days[selectedDate]);
      expect(openPbdDate(restored, next, "Третя рота", settings).days[next].values.recipient).toBeUndefined();
    }
  });
  it("reads every populated personnel category without altering BCS or flight data", () => {
    const blocks = ["crew", "attached", "temporary", "operationalSubordination"].map((kind) => createBlock(kind as Parameters<typeof createBlock>[0]));
    const people = Object.fromEntries(blocks.map((block, index) => [personKey(block.id, 0), { ...emptyPerson(block.id), fullName: "ПРИКЛАД " + index, rank: "солдат", callsign: "ТЕСТ-" + index }]));
    const data = normalizeEditorData(blocks, people);
    const before = structuredClone(data);
    const snapshots = pbdParticipants(data);
    expect(snapshots).toHaveLength(4);
    expect(Object.fromEntries(snapshots.map((person) => [person.callsign, person.category]))).toEqual({ "ТЕСТ-0": "regular", "ТЕСТ-1": "attached", "ТЕСТ-2": "temporary", "ТЕСТ-3": "operational" });
    expect(new Set(snapshots.map((person) => person.id)).size).toBe(4);
    expect(snapshots.every((person) => person.callsign.startsWith("ТЕСТ-"))).toBe(true);
    data.peopleBySlot[personKey(blocks[0].id, 0)].fullName = "ІНША ЛЮДИНА";
    expect(snapshots[0].fullName).not.toBe("ІНША ЛЮДИНА");
    expect(before.peopleBySlot[personKey(blocks[0].id, 0)].fullName).toBe("ПРИКЛАД 0");
  });
  it("restores optional participant categories without dropping new metadata or inventing categories in old events", () => {
    const state = createPbdWorkspace("2026-12-08");
    const event = createPbdEvent("2026-12-08");
    const person = { id: "attached", fullName: "ПРИКЛАД Іван", rank: "солдат", position: "Оператор", callsign: "", unitName: "Прикомандировані", category: "attached" as const };
    event.participants = [person]; state.days["2026-12-08"].events = [event];
    expect(restorePbdWorkspace(JSON.parse(JSON.stringify(state)))).toEqual(state);
    for (const category of ["unknown", 12, null, [], { toString: () => "attached" }]) {
      const broken = structuredClone(state); Object.assign(broken.days["2026-12-08"].events[0].participants[0], { category });
      expect(() => restorePbdWorkspace(broken)).toThrow("не перезаписано");
    }
    const legacy = structuredClone(state); delete legacy.days["2026-12-08"].events[0].participants[0].category;
    expect(restorePbdWorkspace(legacy)).toEqual(legacy);
    expect(restorePbdWorkspace(legacy).days["2026-12-08"].events[0].participants[0]).not.toHaveProperty("category");
  });
  it("builds only selected events chronologically and retains entered participant snapshots", () => {
    const day = readyDay();
    const first = { ...createPbdEvent("2026-12-07"), time: "18:01", text: "Перша подія <текст> & {{recipient}}", participants: [{ id: "p", fullName: "ПРИКЛАД Іван", rank: "солдат", position: "Оператор", callsign: "ТЕСТ", unitName: "Рота" }] };
    const later = { ...createPbdEvent("2026-12-08"), time: "18:00", text: "Остання подія" };
    day.events = [later, { ...createPbdEvent(day.date), text: "НЕ ВКЛЮЧАТИ", included: false }, first];
    const before = structuredClone(day);
    const built = buildPbdDocument(day);
    expect(built.values.period_events.indexOf("Перша подія")).toBeLessThan(built.values.period_events.indexOf("Остання подія"));
    expect(built.values.period_events).toContain("солдат ПРИКЛАД Іван (ТЕСТ)");
    expect(built.values.period_events).not.toContain("НЕ ВКЛЮЧАТИ");
    expect(built.values.period_events).toContain("{{recipient}}");
    expect(built.blocks.period_events.some((line) => line.kind === "item")).toBe(true);
    expect(day).toEqual(before);
    expect(pbdExportIssues(day)).toEqual([]);
  });
  it("flags included events outside the reporting period without changing their dates", () => {
    const day = readyDay();
    for (const [date, time] of [["2026-12-07", "18:00"], ["2026-12-08", "18:01"], ["2026-12-09", "06:00"]]) {
      day.events = [{ ...createPbdEvent(date), time, text: "ТЕСТ" }];
      expect(pbdExportIssues(day).join(" ")).toContain("звітний період");
      expect(day.events[0].time).toBe(time);
      day.events[0].included = false;
      expect(pbdExportIssues(day)).toEqual([]);
    }
  });
  it("preserves partial inputs in encrypted drafts, but validates them before export", () => {
    const state = createPbdWorkspace("2026-12-08");
    state.days[state.selectedDate].events = [{ ...createPbdEvent(""), time: "2", text: "" }];
    expect(restorePbdWorkspace(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(pbdExportIssues(state.days[state.selectedDate]).length).toBeGreaterThan(2);
    expect(() => restorePbdWorkspace({ ...state, version: 2 })).toThrow("не перезаписано");
    expect(() => restorePbdWorkspace({ ...state, selectedDate: "2026-02-30" })).toThrow();
    const broken = structuredClone(state);
    broken.days[state.selectedDate].values.unknown_field = "do not silently lose me";
    expect(() => restorePbdWorkspace(broken)).toThrow();
  });
  it("rejects duplicate IDs, malformed values, unsafe characters and unreasonably large drafts", () => {
    const state = createPbdWorkspace("2026-12-08");
    const event = createPbdEvent(state.selectedDate);
    state.days[state.selectedDate].events = [event, { ...event }];
    expect(() => restorePbdWorkspace(state)).toThrow();
    state.days[state.selectedDate].events = [];
    state.days[state.selectedDate].values.problems = String.fromCharCode(0);
    expect(() => restorePbdWorkspace(state)).toThrow();
    state.days[state.selectedDate].values.problems = "x".repeat(32768);
    expect(() => restorePbdWorkspace(state)).toThrow();
  });
  it("validates autosave payloads before an invalid change can replace a readable draft", () => {
    const state = createPbdWorkspace("2026-12-08", "ТЕСТОВА РОТА");
    const payload = JSON.stringify(state);
    expect(validatePbdDraftPayload(payload)).toBe(payload);
    state.days[state.selectedDate].values.problems = "x".repeat(32768);
    expect(() => validatePbdDraftPayload(JSON.stringify(state))).toThrow();
    expect(restorePbdWorkspace(JSON.parse(payload)).days["2026-12-08"].values.problems).toBeUndefined();
  });
  it("keeps the entire sector caption bold and starts a new paragraph after a list in a manual PBD", () => {
    const day = readyDay();
    const title = "У межах смуги оборони 000 обр ТрО (БРО 1 б):";
    const another = "У межах БРО 33б 002 обр ТрО смуги оборони 002 обр ТрО:";
    const raw = ["- попередній запис", title, "Із стартової позиції «Тест».", another].join("\n");
    day.values.flight_operations = raw;
    const built = buildPbdDocument(day);
    expect(built.blocks.flight_operations.slice(1)).toEqual([
      { text: title, kind: "paragraph", bold: true },
      { text: "Зі стартової позиції «Тест».", kind: "paragraph" },
      { text: another, kind: "paragraph", bold: true },
    ]);
    expect(built.values.flight_operations).toBe(raw.replace("Із", "Зі"));
    expect(day.values.flight_operations).toBe(raw);
  });

  it("keeps multiline text, shelling rows, export filename and report date consistent", () => {
    const state = createPbdWorkspace("2026-12-08", "1 РУБпАК");
    const changed = updatePbdDay(state, (day) => ({ ...day, values: { ...day.values, force_composition: "Рядок 1\nРядок 2", report_number: "12" }, shellings: [{ ...createPbdShelling(), time: "10:00", shellingType: "ТЕСТ", target: "Тестовий об’єкт", direction: "ТЕСТ", response: "ТЕСТ" }] }));
    const day = changed.days[changed.selectedDate];
    const built = buildPbdDocument(day);
    expect(built.blocks.force_composition.map((line) => line.text)).toEqual(["Рядок 1", "Рядок 2"]);
    expect(built.values.report_date).toBe("08.12.2026");
    expect(built.values.period_start_date).toBe("07.12.2026");
    expect(built.shellingRows).toHaveLength(1);
    expect(built.shellingRows[0]).not.toHaveProperty("id");
    expect(pbdFileName(day)).toBe("Підсумкове бойове донесення_1 РУБпАК_08.12.2026.docx");
    expect(pbdFileName({ ...day, values: { ...day.values, unit_short_name: "../../bad:unit" } })).not.toContain("/");
    const plain = pbdDocumentText(day);
    expect(plain).toContain("ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ 12");
    expect(plain).toContain("Рядок 1\nРядок 2");
    expect(plain).not.toMatch(/\{\{[a-z_]+\}\}/u);
    expect(state.days[state.selectedDate].shellings).toEqual([]);
  });
});
