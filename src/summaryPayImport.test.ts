import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyPayBatch, initialSelection, payReviewItems, readPayBatch, readPayFile, stagePayBatch } from "./summaryPayImport";
import { changePayDays, indexPaySources, newSummaryPay, payMonthRows, setPayProfile } from "./summaryPayModel";
import { payPersonId, restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import type { PayBcsFile, PayFile, PayPbdFile, SummaryPayState } from "./summaryPayTypes";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const native = vi.mocked(invoke);
const day = (n: number) => String(n).padStart(2, "0");
const date = (n: number) => "2026-11-" + day(n);
const name = (n: number) => "ПРИКЛАД" + n + " Петро Іванович";
const empty = (): SummaryPayState => ({ ...newSummaryPay(), month: "2026-10" });
const reopen = (state: SummaryPayState) => restoreSummaryPay(JSON.parse(serializeSummaryPay(state)));
const rows = (state: SummaryPayState) => payMonthRows(state, indexPaySources(state.files), date(30));
const read = async (files: PayFile[], saved: PayFile[] = []) =>
  (await readPayBatch(files.map((f) => f.fileName), saved, vi.fn(), new AbortController().signal,
    async (path) => files.find((f) => f.fileName === path)!)).items;

const roster = (n: number, location = "ПУ", fileName = "БЧС.xlsx"): PayBcsFile => ({
  kind: "bcs", date: date(n), fileName, warnings: [],
  people: [{ fullName: name(0), rank: "солдат", position: "Посада", unit: "1 РУБАК", location }],
});
const report = (n: number, fileName = "ПБД.docx"): PayPbdFile => ({
  kind: "pbd", date: date(n), fileName, warnings: [],
  facts: [{ fullName: name(0), date: date(n), status: "БР", reason: "Запис за день" }],
});

// Synthetic native reader responses exercise the actual parsers, not only a
// mock list of payroll choices. The last person in unit A moves on day 20.
function workbook(n: number) {
  const total = n < 14 ? 120 : 160;
  const split = n < 20 ? 60 : 59;
  return {
    version: 1, reportDate: date(n), structureType: "battalion",
    blocks: [{ id: "a", slots: split }, { id: "b", slots: total - split }],
    summaryUnits: [{ name: "1 РУБАК", blockIds: ["a"] }, { name: "2 РУБАК", blockIds: ["b"] }],
    peopleBySlot: Object.fromEntries(Array.from({ length: total }, (_, i) => {
      const blockId = i < split ? "a" : "b";
      const location = ["ПУ", "ВІДП", "ВІДР", "ЛІК"][i] ?? "ШТАБ";
      return [blockId + ":" + (i < split ? i : i - split), { blockId, location, fullName: name(i), rank: "солдат" }];
    })),
  };
}

function document(n: number, fileName: string) {
  const stamp = day(n) + ".11.2026";
  const interval = "з 08:00 год " + stamp + " по 10:00 год " + stamp;
  return { fileName, fingerprint: String(n), paragraphs: [
    "ПІДСУМКОВЕ БОЙОВЕ ДОНЕСЕННЯ №1 КОМАНДИРА ТЕСТ, КСП – Приклад, 18:00 " + stamp + ".",
    "3.3. Хід виконання спланованих завдань.",
    "Із стартової позиції «Приклад» екіпажем «Тест» виконується бойове чергування у складі:",
    "-солдат " + name(0) + " – " + interval + ";",
    "В період " + interval + (n % 2 ? " вильоти не здійснювалися." : " здійснено вильоти у кількості 1: " + stamp + " о 09:00."),
    "3.4. Робота комісій, робочих та інспекційних груп.",
  ] };
}

describe("Summary monthly payroll import", () => {
  beforeEach(() => { native.mockReset(); });

  it("reads 30 XLSX and 30 DOCX one at a time and reopens the complete union with correct day markers", async () => {
    let reading = 0;
    let parallel = 0;
    native.mockImplementation(async (command, args) => {
      parallel = Math.max(parallel, ++reading);
      await Promise.resolve();
      reading--;
      const path = (args as { path: string }).path;
      const file = path.split(/[\\/]/u).at(-1)!;
      const n = Number(file.slice(0, 2));
      if (command === "payments_read_xlsx") return { kind: "bcs", workspace: workbook(n) };
      if (command === "pbd_summary_import") return document(n, file);
      throw new Error(command);
    });
    const paths = Array.from({ length: 30 }, (_, i) => ["C:\\Batch\\" + day(i + 1) + (i % 2 ? ".DOC" : ".DOCX"), "/test/" + day(i + 1) + ".XLSX"]).flat().reverse();
    const progress: number[] = [];
    const { items: batch } = await readPayBatch(paths, [], (count) => progress.push(count), new AbortController().signal);
    expect(progress).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    expect(native).toHaveBeenCalledTimes(60);
    expect(parallel).toBe(1);
    expect(batch.filter((i) => i.error)).toEqual([]);
    expect(initialSelection(batch).size).toBe(60);
    const state = reopen(applyPayBatch(empty(), batch, initialSelection(batch)));
    expect(state.files).toHaveLength(60);
    expect(state.month).toBe("2026-11");
    const people = rows(state);
    expect(people).toHaveLength(160);
    const cells = (n: number) => people.find((p) => p.fullName === name(n))!.cells;
    expect(cells(0).map((c) => c.choice)).toEqual(Array.from({ length: 30 }, (_, i) => i % 2 ? "БР" : "БР30"));
    expect([1, 2, 3].map((n) => cells(n)[9].choice)).toEqual(["ВІДП", "ВІДР", "ЛІК"]);
    expect(cells(59).map((c) => c.unit)).toEqual([...Array(19).fill("1 РУБАК"), ...Array(11).fill("2 РУБАК")]);
    expect(cells(159).map((c) => c.choice)).toEqual([...Array(13).fill(undefined), ...Array(17).fill("30")]);
    expect(people.reduce((count, p) => count + p.cells.filter((c) => c.choice).length, 0)).toBe(13 * 120 + 17 * 160);
    expect(JSON.stringify(state)).not.toMatch(/Batch|\/test\/|стартової позиції/u);
  });

  it("separates renamed monthly transfers from daily sources in the same drop", async () => {
    const editor = { month: "2026-11", unitName: "Перша", people: [{ fullName: name(0), id: "test",
      includedInReport: true, category: "regular", unitName: "Тест", position: "", rank: "", discipline: "", days: { [date(1)]: "БР" } }] };
    const summary = { format: "summary-bcs-payments", version: 1, month: "2026-11", people: [{ fullName: name(1),
      rank: "", attached: false, unitName: "Друга", position: "", calendar: Array(30).fill("Друга"), days: { [date(2)]: "ЛІК" } }] };
    native.mockResolvedValueOnce(JSON.stringify(summary))
      .mockResolvedValueOnce({ kind: "bcs", workspace: workbook(2) })
      .mockResolvedValueOnce({ kind: "table", table: editor })
      .mockResolvedValueOnce(document(2, "Звіт.docx"))
      .mockResolvedValueOnce('{"version":1}');
    const paths = ["/a/місяць.JSON", "C:\\a\\Виплати.xlsx", "/b/БЧС.XLSX", "Звіт.docx", "чужий.json"];
    const progress: number[] = [];
    const { items, tables } = await readPayBatch(paths, [], (done) => progress.push(done), new AbortController().signal);
    expect(progress).toEqual([1, 2, 3, 4, 5]);
    expect(tables).toEqual([{ fileName: "місяць.JSON", table: summary }, { fileName: "БЧС.XLSX", table: editor }]);
    expect(native.mock.calls.map(([cmd]) => cmd)).toEqual(["payments_read_summary", "payments_read_xlsx", "payments_read_xlsx",
      "pbd_summary_import", "payments_read_summary"]);
    const staged = stagePayBatch(empty(), items);
    expect(staged.next.files.map((f) => f.kind)).toEqual(["bcs", "pbd"]);
    expect(staged.next.editorTables).toBeUndefined();
    expect(staged.errors).toMatchObject([{ fileName: "чужий.json", error: expect.stringContaining("JSON") }]);
  });

  it("keeps both kinds of monthly tables out of the draft when a batch is cancelled", async () => {
    const controller = new AbortController();
    native.mockResolvedValueOnce({ kind: "table", table: { month: "2026-11", unitName: "Група",
      people: [{ fullName: name(0), id: "test", includedInReport: true, category: "regular", unitName: "Тест",
        position: "", rank: "", discipline: "", days: { [date(1)]: "БР" } }] } });
    const batch = await readPayBatch(["місяць.xlsx", "копія.json"], [], () => controller.abort(), controller.signal);
    expect(batch).toEqual({ items: [], tables: [] });
    expect(native).toHaveBeenCalledTimes(1);
  });

  it("links PBD-first uploads to later roster rows and leaves all unsourced days blank", async () => {
    const reports = await read([report(2, "2.docx"), report(24, "24.docx")]);
    const prior = applyPayBatch(empty(), reports, initialSelection(reports));
    expect(indexPaySources(prior.files).unmatched).toEqual([{ name: name(0), dates: [date(2), date(24)] }]);
    expect(rows(prior)).toHaveLength(0);
    const next = await read([roster(10)], prior.files);
    const merged = applyPayBatch(prior, next, initialSelection(next));
    expect(indexPaySources(merged.files).unmatched).toEqual([]);
    expect(rows(merged)[0].cells.filter((c) => c.choice).map((c) => [c.date, c.choice]))
      .toEqual([[date(2), "БР"], [date(10), "30"], [date(24), "БР"]]);
  });

  it("stores analysed alternatives outside totals across restarts and resolves only the chosen dates", async () => {
    const current = { ...empty(), files: [roster(1)] };
    const incoming = [roster(1, "ВІДР", "A.xlsx"), roster(2, "ЛІК", "B.xlsx"), roster(2, "ВІДП", "C.xlsx"), report(5)];
    const auto = stagePayBatch(current, [...await read(incoming, current.files), { fileName: "bad.doc", error: "Невідомий формат" }]);
    expect(auto).toMatchObject({ added: 1, conflicts: 3, duplicates: 0, errors: [{ fileName: "bad.doc" }] });
    const saved = reopen(auto.next);
    expect(saved.files).toEqual([roster(1), report(5)]);
    expect(saved.review).toEqual(incoming.slice(0, 3));
    expect(rows(saved)[0].cells[1].choice).toBeUndefined();
    const copy = stagePayBatch(saved, await read(incoming, saved.files));
    expect(copy.next).toBe(saved);
    expect(copy.duplicates).toBe(4);
    const selected = reopen(applyPayBatch(saved, payReviewItems(saved), new Set([2])));
    expect(selected.review).toEqual([incoming[0]]);
    expect(rows(selected)[0].cells[1].choice).toBe("ВІДП");
    const replaced = reopen(applyPayBatch(selected, payReviewItems(selected), new Set([0])));
    expect(replaced.review).toBeUndefined();
    expect(rows(replaced)[0].cells[0].choice).toBe("ВІДР");
    expect(rows(replaced)[0].cells[4].choice).toBe("БР");
  });

  it("ignores exact copies, requires one deliberate selection for conflicting versions and keeps distinct source types", async () => {
    const copies = await read([roster(1), roster(1, "ПУ", "copy.xlsx"), report(1)]);
    expect([...initialSelection(copies)]).toEqual([0, 2]);
    expect(copies[1].duplicate).toBe(true);
    expect(() => applyPayBatch(empty(), copies, new Set([1]))).toThrow();
    const saved = applyPayBatch(empty(), copies, initialSelection(copies));
    const batch = await read([roster(1), report(1), roster(1, "ВІДР", "new.xlsx"), roster(1, "ЛІК", "other.xlsx")], saved.files);
    expect(batch.map((item) => item.duplicate)).toEqual([true, true, false, false]);
    expect(batch[2].replaces).toBe("БЧС.xlsx");
    expect(initialSelection(batch).size).toBe(0);
    expect(() => applyPayBatch(saved, batch, new Set([2, 3]))).toThrow(/одну версію/);
    expect(() => applyPayBatch(saved, batch, new Set())).toThrow();
    expect(saved.files).toHaveLength(2);
    const different = await read([roster(2), roster(2, "ЛІК", "other.xlsx"), report(2)], saved.files);
    expect([...initialSelection(different)]).toEqual([2]);
    expect(() => applyPayBatch(saved, different, new Set([0, 1]))).toThrow();
  });

  it("offers replacement if only a BCS warning changed and leaves the daily choice intact", async () => {
    const source = workbook(10);
    const revised = workbook(10);
    Object.assign(revised.peopleBySlot["a:0"], { note: "АЛКО" });
    native.mockResolvedValueOnce({ kind: "bcs", workspace: source }).mockResolvedValueOnce({ kind: "bcs", workspace: revised });
    const signal = new AbortController().signal;
    const { items: batch } = await readPayBatch(["first.xlsx"], [], vi.fn(), signal);
    const saved = applyPayBatch(empty(), batch, initialSelection(batch));
    const { items: next } = await readPayBatch(["revised.xlsx"], saved.files, vi.fn(), signal);
    expect(next[0]).toMatchObject({ duplicate: false, replaces: "first.xlsx" });
    expect(initialSelection(next).size).toBe(0);
    const updated = reopen(applyPayBatch(saved, next, new Set([0])));
    expect(updated.files[0].warnings).toContainEqual(expect.stringContaining("АЛКО"));
    expect(rows(updated).map((p) => p.cells[9].choice)).toEqual(rows(saved).map((p) => p.cells[9].choice));
  });

  it("preserves staffing, transfers, and manual choices when a replacement changes the automatic choice", async () => {
    const first = await read([roster(12), report(12)]);
    let state = applyPayBatch(empty(), first, initialSelection(first));
    const id = payPersonId(name(0));
    state = setPayProfile(state, id, { periods: [{ from: date(11), through: date(22) }], units: [{ from: date(11), unit: "2 РУБАК" }] });
    state = changePayDays(state, id, date(12), date(12), "ПУСТО");
    const before = structuredClone(state);
    const replacement = await read([roster(12, "ЛІК", "revised.xlsx")], state.files);
    expect(initialSelection(replacement).size).toBe(0);
    const result = reopen(applyPayBatch(state, replacement, new Set([0])));
    expect(state).toEqual(before);
    expect(result.profiles).toEqual(before.profiles);
    expect(result.edits).toEqual(before.edits);
    expect(result.files).toHaveLength(2);
    const cells = rows(result)[0].cells;
    expect(cells[9].active).toBe(false);
    expect(cells[22].active).toBe(false);
    expect(cells[11]).toMatchObject({ unit: "2 РУБАК", manual: "ПУСТО", choice: "ПУСТО", automatic: "ЛІК" });
    const reset = changePayDays(result, id, date(12), date(12), undefined);
    expect(rows(reset)[0].cells[11]).toMatchObject({ choice: "ЛІК", issue: expect.any(String) });
  });

  it("retains other valid results around errors and rejects temporary Office files before native reading", async () => {
    native.mockResolvedValueOnce({ kind: "bcs", workspace: workbook(10) }).mockRejectedValueOnce("Файл пошкоджено").mockResolvedValueOnce(document(2, "one.docx"));
    await expect(readPayFile("C:\\x\\~$temp.xlsx")).rejects.toThrow();
    const { items: batch } = await readPayBatch(["/a/good.xlsx", "C:\\x\\bad.docx", "invalid.xls", "one.docx"], [],
      vi.fn(), new AbortController().signal);
    expect(native).toHaveBeenCalledTimes(3);
    expect(batch[1]).toEqual({ fileName: "bad.docx", error: "Файл пошкоджено" });
    expect(batch[2].error).toMatch(/XLSX/);
    expect([...initialSelection(batch)]).toEqual([0, 3]);
    expect(applyPayBatch(empty(), batch, initialSelection(batch)).files).toHaveLength(2);
    expect(() => applyPayBatch(empty(), batch, new Set([1]))).toThrow();
  });

  it("returns no partial preview when aborted before, during or at the end of a batch", async () => {
    for (const stopAt of [0, 1, 3]) {
      const controller = new AbortController();
      if (!stopAt) controller.abort();
      const read = vi.fn(async (path: string) => {
        if (Number(path) === stopAt) controller.abort();
        return roster(Number(path));
      });
      const saved = [roster(5)];
      const { items: batch } = await readPayBatch(["1", "2", "3"], saved, vi.fn(), controller.signal, read);
      expect(batch).toEqual([]);
      expect(read).toHaveBeenCalledTimes(stopAt);
      expect(saved).toEqual([roster(5)]);
    }
  });
});
