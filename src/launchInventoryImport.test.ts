import { describe, expect, it } from "vitest";
import { addPrevious, buildActs, decodeActs, emptyActs, encodeActs, putAssets } from "./launchActs";
import { inventoryHeaders, previewInventory } from "./launchInventoryImport";

const state = emptyActs();
const aircraft = inventoryHeaders("aircraft");
const ammo = inventoryHeaders("ammo");
const aircraftList = (text: string) => previewInventory(state, text, "aircraft");
const ammoList = (text: string) => previewInventory(state, text, "ammo");
const sample = { name: "Макет-А", serial: "SN-001", code: "0001-03", price: "1250,05" };

describe("Launch inventory list templates", () => {
  it.each(["\t", ";", " | ", " - ", " – ", " — "])("reads both layouts with delimiter %j and optional headings", (separator) => {
    const data = [sample.name, sample.serial, sample.code, "1\u00a0250,05 грн."].join(separator);
    const row = ["Позиція-Б", "00001", "1.05 ₴"].join(separator);
    expect(aircraftList(data).accepted).toEqual([sample]);
    expect(aircraftList("\ufeff" + aircraft.join(separator) + "\r\n" + data).accepted).toEqual([sample]);
    const bk = ammoList(ammo.join(separator) + "\n" + row);
    expect(bk.accepted).toEqual([{ name: "Позиція-Б", serial: "", code: "00001", price: "1.05" }]);
  });

  it("supports the compact template and keeps hyphens in single-column names", () => {
    expect(aircraftList("Зразок-00102-0022-100").accepted).toEqual([
      { name: "Зразок", serial: "00102", code: "0022", price: "100" },
    ]);
    expect(aircraftList("Макет-001").accepted).toHaveLength(0);
    expect(aircraftList(aircraft.join("\t") + "\nМакет-001-002-100").accepted).toHaveLength(0);
    expect(ammoList("Назва-Код номенклатури-Ціна\nПроба-00012-5").accepted[0]).toMatchObject({ code: "00012", price: "5" });
    expect(previewInventory(state, "Проба-К2-120", "ammo", "dash").accepted[0]).toMatchObject({ code: "К2", price: "120" });
    const names = ["БК-ТЕСТ-001", "БК-МОД-1,2", "Проба Б"];
    expect(ammoList(names.join("\n")).accepted.map((v) => v.name)).toEqual(names);
    expect(previewInventory(state, "Тест - А", "ammo", "names").accepted[0].name).toBe("Тест - А");
  });

  it("preserves empty columns, zero prices and quoted labels", () => {
    const result = aircraftList('Макет-А - SN-001 -  - 1,00\n"Текст; ""А""";0002;00;0\nВ;SN-003\nГ;SN-004;');
    expect(result.accepted).toEqual([
      { ...sample, code: "", price: "1,00" }, { name: 'Текст; "А"', serial: "0002", code: "00", price: "0" },
      { name: "В", serial: "SN-003", code: "", price: "" }, { name: "Г", serial: "SN-004", code: "", price: "" },
    ]);
    expect(ammoList("Зразок;;0001;0").accepted[0]).toMatchObject({ name: "Зразок", serial: "", code: "0001", price: "0" });
    expect(aircraftList("Проба -  - 00001 - 1,00").accepted).toEqual([]);
    expect(ammoList("Назва;Серійний номер;Код;Ціна\nМатеріал;001;0002;100").accepted).toEqual([]);
  });

  it("reads reordered Excel columns and keeps the original line numbers, header and rejected lines", () => {
    const header = "№ з/п\tЦіна, грн\tНазва військового майна\tКод\tЗаводський номер";
    const bad = "2\t5,555\tМакет Б\t0000\t00002";
    const parsed = aircraftList(["", header, "1\t1250,05\tМакет-А\t0001-03\tSN-001", header, "", bad].join("\r\n"));
    expect(parsed.accepted).toEqual([sample]);
    expect(parsed.rejected[0]).toMatchObject({ line: 6, raw: bad });
    expect(parsed.remainder).toBe([header, bad].join("\n"));
    const next = previewInventory(putAssets(state, parsed.accepted), parsed.remainder.replace("5,555", "5,55"), "aircraft");
    expect(next.accepted[0]).toMatchObject({ name: "Макет Б", serial: "00002", code: "0000", price: "5,55" });
  });

  it.each(["Назва;Код;Ціна", "Назва;Код;Заводський номер;Код", "Назва;Серійний номер;Категорія"])("blocks an invalid header %s", (header) => {
    const preview = aircraftList(header + "\nМакет;001;002;1");
    expect(preview.headerError).toBeTruthy();
    expect(preview.accepted).toHaveLength(0);
  });

  it("rejects invalid rows independently and never guesses a price or serial", () => {
    const lines = [";SN-01;001;100", "Зразок;—", "Тест; ;01;2", "Не вказано;б/н", "Два;А,Б;001;2",
      "Лапки;\"А;002;9", "Зайве;Г;004;2;5", "Ціна;Д;005;-3", "В;С;004;1 2", "Текст;Б;004;грн", "Б;'7;008;1.223"];
    const result = aircraftList([...lines, "", "Перевірено;SN-22;000;100"].join("\n"));
    expect(result.accepted).toEqual([{ name: "Перевірено", serial: "SN-22", code: "000", price: "100" }]);
    expect(result.rejected.map((row) => row.raw)).toEqual(lines);
    expect(result.remainder).toEqual(lines.join("\n"));
  });
});

describe("Launch inventory batch checks", () => {
  it("distinguishes matching duplicates, existing records, previously retired serials and conflicts", () => {
    const before = addPrevious(putAssets(state, [sample]), ["SN-005"], "Макет");
    const list = ["Макет-А;SN‑001;0001-03;1250.05", "Макет-А;sn-005;2;3", "В;SN-006;01;1", "В;SN-006;01;1,00",
      "Г;SN-007;02;5", "Г;sn-007;02;6", "Г;SN-008;02;5"];
    const checked = previewInventory(before, list.join("\n"), "aircraft");
    expect(checked.accepted.map((r) => r.serial)).toEqual(["SN-006", "SN-008"]);
    expect(checked.rejected.map((r) => r.line)).toEqual([1, 2, 4, 5, 6]);
    expect(checked.rejected[1].issue).toContain("списано");
    expect(checked.rejected[2].issue).toContain("3");
    const after = decodeActs(encodeActs(putAssets(before, checked.accepted)));
    expect(before.inventory).toEqual([sample]);
    expect(after.inventory[0]).toEqual(sample);
    expect(after.spent).toEqual(before.spent);
    expect(previewInventory(after, checked.remainder, "aircraft").accepted).toEqual([]);
  });

  it("uses the same BK name comparison as the acts and does not overwrite conflicting values", () => {
    const checked = ammoList("Проба-А;0001;12\n«ПРОБА‑А»;0001;15\nПроба-Б;0003;13");
    expect(checked.accepted.map((a) => a.name)).toEqual(["Проба-Б"]);
    const next = putAssets(state, checked.accepted);
    expect(previewInventory(next, "проба-б;0004;12", "ammo").accepted).toEqual([]);
    expect(next.inventory[0].code).toBe("0003");
  });

  it("resolves an existing act after registering the two pools and restoring the draft", () => {
    const before = emptyActs();
    before.reports.push({ date: "2026-12-22", fileName: "Тест.docx", fingerprint: "test", number: "7", warnings: [], reviewed: true,
      entries: [{ date: "2026-12-22", unit: "Тест", line: 1, time: "12:00", name: sample.name, serial: sample.serial,
        ammunition: "Тест-А — 2 шт.", excluded: false }] });
    expect(buildActs(before)[0].lines[0].conflicts).toHaveLength(2);
    const aircraft = putAssets(before, aircraftList("Макет-А;SN-001;0001-03;1250,05").accepted);
    const ready = putAssets(aircraft, previewInventory(aircraft, "Тест-А;005;1,5", "ammo").accepted);
    const [act] = buildActs(decodeActs(encodeActs(ready)));
    expect(act.problems).toEqual([]);
    expect(act.document.rows).toEqual([{ ...sample, quantity: 1 }, { name: "Тест-А", serial: "", code: "005", price: "1,5", quantity: 2 }]);
  });

  it("imports a long list in a single update", () => {
    const text = Array.from({ length: 10000 }, (_, i) => "Макет;SN-" + i + ";0002;1,12").join("\n");
    const result = aircraftList(text);
    expect(result.rejected).toEqual([]);
    const after = decodeActs(encodeActs(putAssets(state, result.accepted)));
    expect(after.inventory).toHaveLength(10000);
    expect(after.inventory.at(-1)?.serial).toBe("SN-9999");
  });
});
