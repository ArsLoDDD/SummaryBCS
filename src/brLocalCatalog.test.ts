import { describe, expect, it, vi } from "vitest";
import { buildBrTextCatalog, type BrTextOption, type ManualTextWorkbook } from "./brTextCatalog";
import {
  BR_LOCAL_CATALOG_MAX_BYTES, catalogFromWorkbook, loadBrLocalCatalog, replaceBrLocalCatalog,
  restoreBrLocalCatalog, saveBrLocalPattern, serializeBrLocalCatalog, type BrLocalCatalog,
} from "./brLocalCatalog";

function workbook(text = "  Готовий текст {{Назва}} & <рядок>\r\n\tКінець  ", fileName = "Власний довідник.xlsx"): ManualTextWorkbook {
  return { fileName, cells: [
    { sheet: "Аркуш", address: "A1", text: "Коротка назва" }, { sheet: "Аркуш", address: "B1", text: "Текст" },
    { sheet: "Аркуш", address: "A2", text: "  Підпис  " }, { sheet: "Аркуш", address: "B2", text },
  ] };
}
function catalog(): BrLocalCatalog { return catalogFromWorkbook(workbook()); }
function entry(row: number, sheet = "Аркуш"): BrTextOption {
  const fileName = "Власний довідник.xlsx"; const labelAddress = `A${row}`; const textAddress = `B${row}`;
  return { id: JSON.stringify([fileName, sheet, labelAddress, textAddress]), fileName, sheet, row, label: "Підпис", text: "Дослівно", labelAddress, textAddress };
}

describe("local catalog cell edits", () => {
  function fixture() {
    const source = restoreBrLocalCatalog({ ...catalog(), entries: [
      { ...entry(2), pbdText: "Перша форма", jbdText: "Друга форма", note: "Примітка" }, entry(3),
    ] });
    const row = source.entries[0];
    const read = vi.fn(async (): Promise<string | null> => serializeBrLocalCatalog(source));
    const write = vi.fn<(payload: string) => Promise<void>>().mockResolvedValue(undefined);
    return { source, row, store: { read, write } };
  }

  it.each(["text", "pbdText", "jbdText"] as const)("writes only %s with whitespace and punctuation intact", async (column) => {
    const { source, row, store } = fixture();
    const before = structuredClone(source);
    const pattern = "  {{Назва}}  $&\r\n\t<текст>  ";
    const saved = await saveBrLocalPattern(source, row.id, column, row[column]!, pattern, store);
    expect(store.write).toHaveBeenCalledTimes(1);
    expect(saved).toEqual({ ...before, entries: [{ ...row, [column]: pattern }, before.entries[1]] });
    expect(restoreBrLocalCatalog(JSON.parse(store.write.mock.calls[0][0]))).toEqual(saved);
    expect(source).toEqual(before);
  });

  it("rejects stale or absent rows, cells, and source files without writing", async () => {
    const { source, row, store } = fixture();
    const edit = () => saveBrLocalPattern(source, row.id, "text", row.text, "Правка", store);
    await expect(saveBrLocalPattern(source, row.id, "text", "Інше", "Правка", store)).rejects.toThrow("Рядок");
    await expect(saveBrLocalPattern(source, "missing", "text", row.text, "Правка", store)).rejects.toThrow("Рядок");
    await expect(saveBrLocalPattern(source, source.entries[1].id, "pbdText", "", "Правка", store)).rejects.toThrow("Рядок");
    store.read.mockResolvedValueOnce(null);
    await expect(edit()).rejects.toThrow("Рядок");
    for (const changed of [entry(3), { ...row, text: "Змінено" }, { ...row, note: "Інша примітка" }]) {
      store.read.mockResolvedValueOnce(serializeBrLocalCatalog({ ...source, entries: [changed] }));
      await expect(edit()).rejects.toThrow("Рядок");
    }
    expect(store.write).not.toHaveBeenCalled();
  });

  it("preserves changes in unrelated rows and skips redundant writes", async () => {
    const { source, row, store } = fixture();
    const newer = structuredClone(source);
    newer.entries[1].text = "Оновлений інший рядок";
    store.read.mockResolvedValue(serializeBrLocalCatalog(newer));
    expect(await saveBrLocalPattern(source, row.id, "text", row.text, row.text, store)).toEqual(newer);
    expect(store.write).not.toHaveBeenCalled();
    const saved = await saveBrLocalPattern(source, row.id, "text", row.text, "Правка", store);
    expect(saved.entries[1]).toEqual(newer.entries[1]);
    expect(store.write).toHaveBeenCalledWith(JSON.stringify(saved));
  });

  it("checks cell and total byte limits before persistence", async () => {
    const { source, row, store } = fixture();
    for (const pattern of ["  \n", "\u0000", "\ud800", "я".repeat(65_537)]) {
      await expect(saveBrLocalPattern(source, row.id, "text", row.text, pattern, store)).rejects.toThrow();
    }
    const text = "x".repeat(128 * 1024);
    const full = { ...source, entries: [row, ...Array.from({ length: 31 }, (_, i) => ({ ...entry(i + 3), text }))] };
    store.read.mockResolvedValueOnce(serializeBrLocalCatalog(full));
    await expect(saveBrLocalPattern(full, row.id, "text", row.text, text, store)).rejects.toThrow("4 МБ");
    expect(store.write).not.toHaveBeenCalled();
  });

  it("waits for a confirmed write and keeps the source on failure", async () => {
    const { source, row, store } = fixture();
    const before = structuredClone(source);
    let reject!: (failure: Error) => void;
    const pending = new Promise<void>((_, fail) => { reject = fail; });
    store.write.mockReturnValueOnce(pending);
    let published = false;
    const save = saveBrLocalPattern(source, row.id, "text", row.text, "Правка", store).then(() => { published = true; });
    await vi.waitFor(() => expect(store.write).toHaveBeenCalledTimes(1));
    expect(published).toBe(false);
    reject(new Error("Збій запису"));
    await expect(save).rejects.toThrow("Збій запису");
    expect(source).toEqual(before);
  });
});

describe("local literal text catalog validation", () => {
  it("round-trips reference text while retaining the shape and IDs of older entries", () => {
    const previous = catalog();
    const current = { ...previous, entries: [...previous.entries,
      { ...entry(3), pbdText: "\tЗвіт  ", jbdText: "Рядок\n{{Назва}}", note: "Запис" },
    ] };
    const restored = restoreBrLocalCatalog(JSON.parse(serializeBrLocalCatalog(current)));
    expect(restored).toEqual(current);
    expect(Object.keys(restored.entries[0])).toEqual(Object.keys(previous.entries[0]));
  });
  it("validates each optional cell and counts its bytes toward the overall text limit", () => {
    for (const key of ["pbdText", "jbdText", "note"]) {
      for (const value of [true, 0, null, {}, " ", "\u0000", "\ufffe", "\ud800", "а".repeat(65_537)]) {
        expect(() => restoreBrLocalCatalog({ ...catalog(), entries: [{ ...entry(2), [key]: value }] })).toThrow();
      }
    }
    const text = "x".repeat(128 * 1024);
    const entries = Array.from({ length: 11 }, (_, index) => ({ ...entry(index + 2), pbdText: text, jbdText: text, note: text }));
    expect(() => restoreBrLocalCatalog({ ...catalog(), entries })).toThrow("4 МБ");
  });
  it("uses the existing mapper and retains exact source text and metadata after save/reopen", () => {
    const source = workbook(); const before = structuredClone(source);
    const value = catalogFromWorkbook(source);
    expect(value).toEqual({ version: 1, fileName: source.fileName, entries: buildBrTextCatalog(source) });
    const payload = serializeBrLocalCatalog(value);
    expect(restoreBrLocalCatalog(JSON.parse(payload))).toEqual(value);
    expect(value.entries[0].text).toBe("  Готовий текст {{Назва}} & <рядок>\r\n\tКінець  ");
    expect(source).toEqual(before);
  });
  it("returns independent validated records without modifying the caller's data", () => {
    const value = catalog(); const restored = restoreBrLocalCatalog(value);
    expect(restored).toEqual(value); expect(restored.entries).not.toBe(value.entries);
    restored.entries[0].text = "Лише новий об’єкт";
    expect(value.entries[0].text).not.toBe(restored.entries[0].text);
  });
  it("rejects empty/unrecognized schemas rather than creating an empty replacement", () => {
    for (const value of [null, {}, { ...catalog(), version: 99 }, { ...catalog(), entries: [] }, { ...catalog(), entries: Array(1) }, { ...catalog(), fileName: " " }, { ...catalog(), unexpected: true }]) expect(() => restoreBrLocalCatalog(value)).toThrow();
    expect(() => catalogFromWorkbook({ fileName: "Інший.xlsx", cells: [] })).toThrow("не знайдено");
    expect(() => catalogFromWorkbook({ fileName: "Інший.xlsx", cells: [
      { sheet: "Аркуш", address: "D1", text: "Як заисано в БР командира роти" }, { sheet: "Аркуш", address: "D2", text: "Немає пари" },
    ] })).toThrow("не знайдено");
  });
  it("rejects duplicate or mismatched identities, rows and workbook ownership", () => {
    const original = catalog();
    expect(() => restoreBrLocalCatalog({ ...original, entries: [...original.entries, original.entries[0]] })).toThrow();
    for (const change of [{ id: "not a source ID" }, { fileName: "Сторонній.xlsx" }, { row: 3 }, { row: 1 }, { row: "2" }, { labelAddress: "A3" }, { textAddress: "B3" }, { labelAddress: "A02" }, { labelAddress: "$A$2" }, { sheet: "Інший аркуш" }]) {
      expect(() => restoreBrLocalCatalog({ ...original, entries: [{ ...original.entries[0], ...change }] })).toThrow();
    }
  });
  it("validates addresses against Excel bounds and requires two distinct columns per sheet", () => {
    const original = catalog();
    for (const [labelAddress, textAddress, row] of [["A2", "A2", 2], ["A2", "XFE2", 2], ["A1048577", "B1048577", 1048577], ["a2", "b2", 2]] as const) {
      const changed = { ...original.entries[0], labelAddress, textAddress, row, id: JSON.stringify([original.fileName, "Аркуш", labelAddress, textAddress]) };
      expect(() => restoreBrLocalCatalog({ ...original, entries: [changed] })).toThrow();
    }
    const second = { ...entry(3), textAddress: "C3", id: JSON.stringify([original.fileName, "Аркуш", "A3", "C3"]) };
    expect(() => restoreBrLocalCatalog({ ...original, entries: [...original.entries, second] })).toThrow("різні пари");
    expect(() => restoreBrLocalCatalog({ ...original, entries: [entry(2), entry(2, "Інший аркуш")] })).not.toThrow();
  });
  it("rejects invalid XML and overlong typed text without changing existing entries", () => {
    const original = catalog(); const before = JSON.stringify(original);
    for (const text of ["\u0000", "\u000b", "\ufffe", "\uffff", "\ud800", "а".repeat(65_537), "  "]) {
      expect(() => restoreBrLocalCatalog({ ...original, entries: [{ ...original.entries[0], text }] })).toThrow();
    }
    expect(JSON.stringify(original)).toBe(before);
  });
  it("preserves options and identifiers when labels/text repeat in independent rows", () => {
    const value = { ...catalog(), entries: [entry(4), entry(2), entry(2, "Другий")] };
    expect(restoreBrLocalCatalog(value)).toEqual(value);
    expect(new Set(value.entries.map(({ id }) => id)).size).toBe(3);
  });
  it("bounds entry count, aggregate authored text and raw saved payload size", async () => {
    const original = catalog();
    expect(() => restoreBrLocalCatalog({ ...original, entries: Array.from({ length: 5001 }, (_, index) => entry(index + 2)) })).toThrow();
    expect(() => restoreBrLocalCatalog({ ...original, entries: Array.from({ length: 33 }, (_, index) => ({ ...entry(index + 2), text: "x".repeat(128 * 1024) })) })).toThrow("4 МБ");
    const loadDefault = vi.fn(async () => workbook()); const write = vi.fn(async () => undefined);
    await expect(loadBrLocalCatalog({ read: async () => "x".repeat(BR_LOCAL_CATALOG_MAX_BYTES + 1), loadDefault, write })).rejects.toThrow("завеликий");
    expect(loadDefault).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
  });
});

describe("local catalog storage lifecycle", () => {
  it("prefers a valid saved encrypted-workspace payload without re-reading the default file", async () => {
    const saved = catalog(); const loadDefault = vi.fn(async () => { throw new Error("Must not access Downloads"); });
    const write = vi.fn(async () => undefined);
    expect(await loadBrLocalCatalog({ read: async () => serializeBrLocalCatalog(saved), loadDefault, write })).toEqual(saved);
    expect(loadDefault).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
  });
  it("treats a missing default workbook as absence, not a write or a replacement", async () => {
    const loadDefault = vi.fn(async () => null); const write = vi.fn(async () => undefined);
    expect(await loadBrLocalCatalog({ read: async () => null, loadDefault, write })).toBeNull();
    expect(loadDefault).toHaveBeenCalledTimes(1); expect(write).not.toHaveBeenCalled();
  });
  it("does not replace a corrupt saved catalog by reading the default workbook", async () => {
    for (const payload of ["", "not JSON", "{}", '{"version":1,"fileName":"old.xlsx","entries":[]}']) {
      const loadDefault = vi.fn(async () => workbook()); const write = vi.fn(async () => undefined);
      await expect(loadBrLocalCatalog({ read: async () => payload, loadDefault, write })).rejects.toThrow();
      expect(loadDefault).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
    }
  });
  it("does not hide access/default-import failures or overwrite anything after a read failure", async () => {
    const write = vi.fn(async () => undefined); const loadDefault = vi.fn(async () => workbook());
    await expect(loadBrLocalCatalog({ read: async () => { throw new Error("Немає доступу"); }, loadDefault, write })).rejects.toThrow("Немає доступу");
    expect(loadDefault).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
    await expect(loadBrLocalCatalog({ read: async () => null, loadDefault: async () => { throw new Error("Пошкоджений Excel"); }, write })).rejects.toThrow("Пошкоджений Excel");
    expect(write).not.toHaveBeenCalled();
  });
  it("commits a valid default catalog only after its native write confirms completion", async () => {
    let finish!: () => void; const gate = new Promise<void>((resolve) => { finish = resolve; });
    const write = vi.fn(async (payload: string) => { expect(restoreBrLocalCatalog(JSON.parse(payload)).entries).toHaveLength(1); await gate; });
    let published = false;
    const pending = loadBrLocalCatalog({ read: async () => null, loadDefault: async () => workbook(), write }).then((value) => { published = true; return value; });
    await Promise.resolve(); await Promise.resolve();
    expect(write).toHaveBeenCalledTimes(1); expect(published).toBe(false);
    finish(); expect(await pending).toEqual(catalog()); expect(published).toBe(true);
  });
  it("does not publish a failed default save and can retry without an invalid empty state", async () => {
    await expect(loadBrLocalCatalog({ read: async () => null, loadDefault: async () => workbook(), write: async () => { throw new Error("Диск недоступний"); } })).rejects.toThrow("Диск недоступний");
    expect(await loadBrLocalCatalog({ read: async () => null, loadDefault: async () => workbook(), write: async () => undefined })).toEqual(catalog());
  });
  it("keeps the previous visible catalog when explicit replacement validation or persistence fails", async () => {
    let visible = catalog(); const before = structuredClone(visible); const write = vi.fn(async () => undefined);
    try { visible = await replaceBrLocalCatalog({ fileName: "Порожній.xlsx", cells: [] }, write); } catch { /* caller keeps previous state */ }
    expect(write).not.toHaveBeenCalled(); expect(visible).toEqual(before);
    try { visible = await replaceBrLocalCatalog(workbook("Новий текст"), async () => { throw new Error("Збереження відхилено"); }); } catch { /* no optimistic replacement */ }
    expect(visible).toEqual(before);
  });
  it("snapshots literal source values before an asynchronous replacement write", async () => {
    const source = workbook("Новий дослівний текст", "Оновлений.xlsx"); let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const pending = replaceBrLocalCatalog(source, async () => gate);
    (source.cells[3] as { text: string }).text = "Інше значення після початку запису";
    finish(); const replaced = await pending;
    expect(replaced.entries[0].text).toBe("Новий дослівний текст");
    expect(replaced.fileName).toBe("Оновлений.xlsx");
  });
});

describe("additional report rows in the saved catalog", () => {
  function withExtra() {
    const source = workbook();
    const cells = [...source.cells, ...[["C1", "Текст ПБД"], ["D1", "Текст ЖБД"], ["A3", "Реєстрація"],
      ["C3", "  Текст  "], ["D3", "Журнал"]].map(([address, text]) => ({ address, text, sheet: "Аркуш" }))];
    return catalogFromWorkbook({ ...source, cells });
  }
  it("round-trips old, mixed and report-only catalogs, keeping stable separate identities", () => {
    const source = withExtra();
    expect(catalog()).not.toHaveProperty("reportEntries");
    expect(source.entries).toHaveLength(1);
    expect(source.reportEntries).toHaveLength(1);
    const row = source.reportEntries![0];
    expect(row).toMatchObject({ row: 3, labelAddress: "A3", textAddress: "B3", text: "", pbdText: "  Текст  ", jbdText: "Журнал" });
    for (const value of [source, { ...source, entries: [] }]) {
      const restored = restoreBrLocalCatalog(JSON.parse(serializeBrLocalCatalog(value)));
      expect(restored).toEqual(value);
      expect(restored.reportEntries?.[0]).not.toBe(row);
    }
  });
  it("rejects invalid or duplicate report-only rows, including conflicts across both lists", () => {
    const source = withExtra();
    const row = source.reportEntries![0];
    for (const reportEntries of [null, {}, [null], [source.entries[0]], [row, row], Array(1)]) {
      expect(() => restoreBrLocalCatalog({ ...source, reportEntries })).toThrow();
    }
    for (const patch of [{ text: "Сторонній текст" }, { textAddress: "D2" }, { row: 2 }, { id: "x" },
      { pbdText: "\u0000" }, { jbdText: " " }, { sheet: "Інший" }, { extra: true }]) {
      expect(() => restoreBrLocalCatalog({ ...source, reportEntries: [{ ...row, ...patch }] })).toThrow();
    }
    expect(() => restoreBrLocalCatalog({ ...source, reportEntries: [{ ...row, pbdText: undefined, jbdText: undefined }] })).toThrow();
    expect(() => restoreBrLocalCatalog({ ...source, entries: [entry(3)] })).toThrow("повторюється");
    expect(() => restoreBrLocalCatalog({ ...source, entries: Array.from({ length: 5000 }, (_, i) => entry(i + 4)) })).toThrow();
    const text = "x".repeat(128 * 1024);
    const entries = Array.from({ length: 31 }, (_, i) => ({ ...entry(i + 4), text }));
    expect(() => restoreBrLocalCatalog({ ...source, entries, reportEntries: [{ ...row, pbdText: text }] })).toThrow("4 МБ");
  });
  it("saves only the requested column and never creates primary text on an additional row", async () => {
    const source = withExtra();
    const before = structuredClone(source);
    const row = source.reportEntries![0];
    const write = vi.fn(async () => undefined);
    const store = { read: async () => serializeBrLocalCatalog(source), write };
    await expect(saveBrLocalPattern(source, row.id, "text", "", "Зміна", store)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    const next = await saveBrLocalPattern(source, row.id, "pbdText", row.pbdText!, "Довідка {{ПІБ}}", store);
    expect(source).toEqual(before);
    expect(next).toEqual({ ...source, reportEntries: [{ ...row, pbdText: "Довідка {{ПІБ}}" }] });
    expect(write).toHaveBeenCalledWith(JSON.stringify(next));
    await expect(saveBrLocalPattern(next, row.id, "jbdText", row.jbdText!, "Текст", store)).rejects.toThrow("Рядок");
    expect(write).toHaveBeenCalledTimes(1);
  });
});
