import { describe, expect, it } from "vitest";
import { anonymize } from "./anonEngine";
import { flightMatcher } from "./anonFlights";
import type { SourceFile } from "./anonTypes";

const file = (...lines: string[]): SourceFile => ({ kind: "pbd", name: "ПБД.doc", warnings: [], sheets: [lines.map((s) => [s])] });
const first = "08:30 (19.12.2026), Макет X: «Зразок 7» з\u00a0аналоговою\u00a0денною камерою, s/n: Z90000001;";
const copy = "08:30 (19.12.2026), ТИП-БПЛА-ТЕСТ-001: «БПЛА-ТЕСТ-001» з\u00a0аналоговою\u00a0денною камерою, s/n: SN-TEST-001;";

describe("flight records", () => {
  it("keeps each timestamp, quotation marks, camera description and spacing", () => {
    const next = '09:12 (20.12.2026), Макет X: "Проба-2", S / N: YA-83;';
    const result = anonymize([file(first + " " + next, first)], []).files[0];
    expect(result.sheets[0][0][0]).toBe(copy + ' 09:12 (20.12.2026), ТИП-БПЛА-ТЕСТ-001: "БПЛА-ТЕСТ-002", S / N: SN-TEST-002;');
    expect(result.sheets[0][1][0]).toBe(copy);
    expect(result.counts).toEqual({ aircraftType: 3, aircraft: 3, serial: 3 });
  });

  it("keeps each identity across files, extra spaces, soft hyphens and case", () => {
    const alt = "📝 8:30 (19.12.2026), МАКЕТ  Х-2: „Зра\u00adзок 7“ з камерою, с/н № z90000001.";
    const grid: SourceFile = { kind: "table", name: "Перелік.xlsx", warnings: [],
      sheets: [[["Тип БпЛА", "Назва БпЛА", "s/n"], ["Макет X", "Зразок 7", "Z90000001"], ["Макет X", "Зразок 7", "Z90000002"]]] };
    const [a, b, c] = anonymize([file(first), file(alt), grid], []).files;
    expect(a.sheets[0][0][0]).toBe(copy);
    expect(b.sheets[0][0][0]).toBe("📝 8:30 (19.12.2026), ТИП-БПЛА-ТЕСТ-002: „БПЛА-ТЕСТ-001“ з камерою, с/н № SN-TEST-001.");
    expect(c.sheets[0][1]).toEqual(["ТИП-БПЛА-ТЕСТ-001", "БПЛА-ТЕСТ-001", "SN-TEST-001"]);
    expect(c.sheets[0][2][2]).toBe("SN-TEST-002");
  });

  it("leaves unrelated quoted prose, quantities, and date lists untouched", () => {
    for (const text of ["08:30 (19.12.2026), Примітка: «Відсутні».", "08:30 (19.12.2026), позиція: «Зразок».",
      "3.3. 2 вильоти: 18.12.2026 о 12:30 год, 19.12.2026 о 15:20 год.",
      "Від 08:30 за законом України: «Про оборону України».", "Серійний номер принтера, S/N: QZ1234", "Згідно із Законом України «Про оборону України»"])
      expect(flightMatcher()(text)).toEqual([]);
  });

  it("follows a wrapped camera line and a list of serials, with no spill into unrelated rows", () => {
    const before = first.split("s/n:")[0];
    const [line, , serials, , number, printer] = anonymize([file(
      before + "\ns/n: Z90000001, АВ-56789, 2 шт.;", before, "s/n: ХХ-12345, ХХ-65432 та Z90000001;",
      before + "s/n:", "12345678;", "s/n: QZ1234;",
    )], []).files[0].sheets[0].flat();
    expect(line).toBe(copy.split("s/n:")[0] + "\ns/n: SN-TEST-001, SN-TEST-002, 2 шт.;");
    expect(serials).toBe("s/n: SN-TEST-003, SN-TEST-004 та SN-TEST-001;");
    expect(number).toBe("SN-TEST-005;");
    expect(printer).toBe("s/n: QZ1234;");
  });

  it("distinguishes repeated labels and pairs of full codes in Word and Excel", () => {
    const prefix = first.split("s/n:")[0];
    const table: SourceFile = { kind: "table", name: "Приклад.xlsx", warnings: [],
      sheets: [[["БпЛА", "s/n"], ["Зразок 7", "X8999001 / X8999002"]]] };
    const [word, grid] = anonymize([file(prefix + "s/n: X8999001; s/n: X8999002;",
      prefix + "s/n: X8999001/X8999002;", prefix + "s/n: UA/42;"), table], []).files;
    expect(word.sheets[0][0][0]).toContain("s/n: SN-TEST-001; s/n: SN-TEST-002;");
    expect(word.sheets[0][1][0]).toContain("s/n: SN-TEST-001/SN-TEST-002;");
    expect(word.sheets[0][2][0]).toContain("s/n: SN-TEST-003;");
    expect(grid.sheets[0][1][1]).toBe("SN-TEST-001 / SN-TEST-002");
  });

  it("handles long lists and keeps different numeric serials distinct", () => {
    const rows = Array.from({length: 200}, (_, i) => first.replace("Z90000001", String(12345670 + i)));
    const out = anonymize([file(...rows, rows[0])], []).files[0].sheets[0].flat();
    expect(new Set(out).size).toBe(200);
    expect(out[0]).toEqual(out.at(-1));
    expect(out[199]).toContain("s/n: SN-TEST-200;");
  });
});
