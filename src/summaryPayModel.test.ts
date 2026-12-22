import { describe, expect, it } from "vitest";
import {
  changePayDays, indexPaySources, newSummaryPay, payChoiceLabel, payDefaultStart, payMonthRows, setPayProfile,
} from "./summaryPayModel";
import { buildPayPeriods } from "./summaryPayPeriods";
import { payPersonId, restoreSummaryPay, serializeSummaryPay } from "./summaryPayStorage";
import type { PayBcsFile, PayBcsPerson, PayFile, PayPbdFact, PayPbdFile, SummaryPayState } from "./summaryPayTypes";

const month = "2026-11";
const day = (n: number) => month + "-" + String(n).padStart(2, "0");
const dates = Array.from({ length: 30 }, (_, i) => i + 1);
const first = "1 РУБАК";
const second = "2 РУБАК";
const name = (i = 0) => "ОСОБА-" + i + " Ім’я По-Батькові";
const identity = payPersonId(name());
const person = (i = 0, location = "ШТАБ", unit = first): PayBcsPerson =>
  ({ fullName: name(i), rank: "солдат", position: "Посада", unit, location });
const people = (count: number) => Array.from({ length: count }, (_, i) => person(i, "ШТАБ", i < count / 2 ? first : second));
const bcs = (n: number, people: PayBcsPerson[]): PayBcsFile =>
  ({ kind: "bcs", date: day(n), fileName: day(n) + ".xlsx", warnings: [], people });
const fact = (i: number, n: number, status: PayPbdFact["status"]): PayPbdFact =>
  ({ fullName: name(i), date: day(n), status, reason: "Підстава " + (status ?? "непевна") });
const pbd = (n: number, ...facts: PayPbdFact[]): PayPbdFile =>
  ({ kind: "pbd", date: day(n), fileName: day(n) + ".docx", warnings: [], facts });
const initial = (...files: PayFile[]): SummaryPayState => ({ ...newSummaryPay(), month, files });
const rows = (state: SummaryPayState, today = day(30)) => payMonthRows(state, indexPaySources(state.files), today);
const saved = (state: SummaryPayState) => restoreSummaryPay(JSON.parse(serializeSummaryPay(state)));

describe("Місячна матриця Summary", () => {
  it("takes the union of 120 and 160 personnel without filling unsupplied days or counting a transfer twice", () => {
    const base = initial(bcs(10, people(120)), bcs(14, people(160)));
    const ordered = rows(base);
    expect(ordered).toHaveLength(160);
    expect(ordered.filter((r) => r.unit === first)).toHaveLength(80);
    expect(ordered.filter((r) => r.unit === second)).toHaveLength(80);
    expect(ordered.flatMap((r) => r.cells).filter((c) => c.choice)).toHaveLength(280);
    expect(ordered.filter((r) => r.firstSeen === day(14))).toHaveLength(40);
    expect(ordered.find((r) => r.fullName === name(159))?.cells[9].choice).toBeUndefined();
    const moved = ordered.find((r) => r.fullName === name(70))!;
    expect(moved.cells[9].unit).toBe(second);
    expect(moved.cells[13].unit).toBe(first);
    expect(moved.cells[10].unit).toBe("");
    expect(rows(initial(...base.files.slice().reverse()))).toEqual(ordered);
    const afterExclusion = rows(initial(...base.files, bcs(16, people(120))));
    expect(afterExclusion).toHaveLength(160);
    expect(afterExclusion.find((r) => r.fullName === name(159))?.lastSeen).toBe(day(14));
  });

  it("imports the 10th alone, then applies 30 reports only to the named people and the actual days", () => {
    const base = initial(bcs(10, people(160)));
    const partial = rows(base);
    expect(partial.every((r) => r.cells[9].choice === "30" && r.cells.filter((c) => c.choice).length === 1)).toBe(true);
    const reports = dates.map((n) => pbd(n, fact(0, n, n % 2 ? "БР" : "БР30"), fact(999, n, "БР")));
    const combined = initial(...base.files, ...reports);
    const result = rows(saved(combined));
    expect(result).toHaveLength(160);
    expect(result.find((r) => r.id === identity)?.cells.map((c) => c.choice)).toEqual(dates.map((n) => n % 2 ? "БР" : "БР30"));
    expect(result.flatMap((r) => r.cells).filter((c) => c.choice)).toHaveLength(159 + 30);
    expect(indexPaySources(combined.files).unmatched).toEqual([{ name: name(999), dates: dates.map(day) }]);
    expect(rows(initial(...reports))).toEqual([]);
    expect(rows(initial(...reports, ...base.files))).toEqual(result);
    expect(payChoiceLabel("БР")).toBe("100");
    expect(payChoiceLabel("БР30")).toContain("30");
  });

  it("resolves only unique normalized names and rejects repeated BCS or PBD dates of the same kind", () => {
    const a = person(0);
    const b = { ...a, fullName: "  особа—0  Ім'я   По‑Батькові " };
    const files = [bcs(10, [a]), bcs(11, [b]), pbd(10, { ...fact(0, 10, "БР"), fullName: b.fullName })];
    expect(rows(initial(...files))).toHaveLength(1);
    expect(rows(initial(...files))[0].cells[9].choice).toBe("БР");
    expect(() => indexPaySources([bcs(10, [a, b])])).toThrow(/ПІБ/);
    expect(() => indexPaySources([...files, bcs(11, [person(2)])])).toThrow();
    expect(() => indexPaySources([...files, pbd(10)])).toThrow();
  });

  it("keeps attendance, missing records, uncertain evidence and conflicts visibly distinct", () => {
    const checks = ["ВІДП", "ВІДР", "ЛІК", "НАВЧ", "ПТЗ Новостав", "СЗЧ", "АЛКО", "", "невідомо", "На позиції", "ШТАБ"];
    const base = initial(bcs(9, [person(11)]), bcs(10, checks.map((s, i) => person(i, s))),
      pbd(10, fact(0, 10, "БР"), fact(10, 10, "БР30"), fact(10, 10, "БР"), fact(11, 10, "БР")),
      pbd(11, fact(1, 11, null)));
    const byName = new Map(rows(saved(base)).map((r) => [r.fullName, r.cells]));
    const lookup = (i: number, d = 10) => byName.get(name(i))![d - 1];
    expect([0, 1, 2, 3, 4].map((i) => lookup(i).choice)).toEqual(["ВІДП", "ВІДР", "ЛІК", "НАВЧ", "ПТЗ"]);
    expect(lookup(0).issue).toBeTruthy();
    expect(lookup(0).pbd[0].status).toBe("БР");
    for (const i of [5, 6, 7, 8]) {
      expect(lookup(i).issue).toBeTruthy();
      expect(lookup(i).choice).toBeUndefined();
    }
    expect(lookup(9).choice).toBe("БР30");
    expect(lookup(10).choice).toBe("БР");
    expect(lookup(11).issue).toBeTruthy();
    expect(lookup(1, 11).issue).toBeTruthy();
    expect(lookup(1, 11).choice).toBeUndefined();
    expect(lookup(1, 12).issue).toBeUndefined();
  });

  it("uses the actual prior calendar day across a month boundary, with no future automatic award", () => {
    const report = { ...pbd(1, fact(0, 30, "БР")), date: "2026-12-01" };
    const state = saved(initial(bcs(12, [person()]), report));
    expect(rows(state, day(29))[0].cells[29].choice).toBeUndefined();
    expect(rows(state)[0].cells[29].choice).toBe("БР");
    expect(rows({ ...state, month: "2026-12" }, "2026-12-31")[0].cells.every((c) => !c.choice)).toBe(true);
  });
});

describe("Редагування дат і відповідальності підрозділів", () => {
  it("locks every day before admission, between service periods and after exclusion, inclusively at the endpoints", () => {
    const state = { ...initial(bcs(2, people(2)), pbd(12, fact(0, 12, "БР"))), defaultStart: day(5) };
    const adjusted = setPayProfile(state, identity, { periods: [
      { from: day(10), through: day(11) }, { from: day(20), through: day(20) },
    ] });
    const edited = changePayDays(adjusted, identity, day(1), day(30), "ВІДР");
    const after = rows(saved(edited));
    const own = after.find((r) => r.id === identity)!;
    expect(own.cells.filter((c) => c.active).map((c) => c.date)).toEqual([10, 11, 20].map(day));
    expect(own.cells.filter((c) => c.choice).map((c) => c.date)).toEqual([10, 11, 20].map(day));
    expect(own.cells[1].issue).toBeTruthy();
    expect(own.cells[11].issue).toBeTruthy();
    expect(after.find((r) => r.id !== identity)?.cells.filter((c) => c.active)).toHaveLength(26);
    expect(() => changePayDays(edited, identity, day(12), day(19), "30")).toThrow();
    expect(() => changePayDays(edited, identity, "2026-10-31", day(2), "30")).toThrow();
    expect(() => changePayDays(edited, identity, day(15), day(10), undefined)).toThrow();
    expect(() => changePayDays(edited, payPersonId(name(3)), day(1), day(2), "ЛІК")).toThrow();
    expect(Object.keys(adjusted.edits)).toHaveLength(0);
    expect(payDefaultStart(state, indexPaySources(state.files))).toBe(day(5));
    expect(setPayProfile(edited, identity, {}).profiles).toEqual({});
  });

  it("splits responsibility inside a month and confines a bulk edit to the selected company", () => {
    const state = initial(bcs(4, [person()]), bcs(10, [person(0, "ШТАБ", second)]), pbd(7, fact(0, 7, "БР")));
    const [unknown] = rows(state);
    expect(unknown.cells[6].unit).toBe("");
    expect(unknown.cells[6].issue).toBeTruthy();
    const assigned = setPayProfile(state, identity, {
      periods: [{ from: day(4), through: day(10) }],
      units: [{ from: day(4), through: day(6), unit: first }, { from: day(7), through: day(10), unit: second }],
    });
    const a = changePayDays(assigned, identity, day(1), day(30), "30", first);
    const b = changePayDays(a, identity, day(1), day(30), "30", second);
    expect(Object.keys(a.edits[identity])).toEqual([4, 5, 6].map(day));
    const [row] = rows(saved(b));
    expect(buildPayPeriods(row.cells.flatMap(({ date, choice, unit }) => choice ? [{ date, choice, unit }] : []))).toEqual([
      { from: day(4), through: day(6), unit: first, choice: "30" },
      { from: day(7), through: day(10), unit: second, choice: "30" },
    ]);
    const restored = changePayDays(b, identity, day(1), day(30), undefined, second);
    expect(restored.edits).toEqual(a.edits);
    expect(rows(restored)[0].cells[6].choice).toBe("БР");
    expect(rows(restored)[0].cells[6].issue).toBeUndefined();
  });

  it("preserves a manual zero during a correction and clears it back to the updated source", () => {
    const state = initial(bcs(10, [person()]));
    const edited = changePayDays(state, identity, day(10), day(10), "ПУСТО");
    const replaced = saved({ ...edited, files: [bcs(10, [person(0, "ЛІК")])] });
    expect(rows(replaced)[0].cells[9]).toMatchObject({ manual: "ПУСТО", choice: "ПУСТО", automatic: "ЛІК" });
    const disabled = setPayProfile(replaced, identity, { periods: [{ from: day(11) }] });
    expect(rows(disabled)[0].cells[9].choice).toBeUndefined();
    expect(rows(disabled)[0].cells[9].issue).toBeTruthy();
    const cleared = changePayDays(replaced, identity, day(10), day(10), undefined);
    expect(rows(cleared)[0].cells[9].choice).toBe("ЛІК");
    expect(cleared.edits).toEqual({});
    expect(state.files[0]).toEqual(bcs(10, [person()]));
  });
});

describe("Збереження матриці", () => {
  it("round-trips child headings and the original row order without requiring extra fields from older drafts", () => {
    const state = initial(bcs(7, [{ ...person(8), section: "Другий" }, { ...person(0), section: "Перший" }]));
    const payload = serializeSummaryPay(state);
    const restored = restoreSummaryPay(JSON.parse(payload));
    expect(restored).toEqual(state);
    expect(serializeSummaryPay(restored)).toEqual(payload);
    const raw = JSON.parse(payload);
    raw.files[0].sections.pop();
    expect(() => restoreSummaryPay(raw)).toThrow();
    delete raw.files[0].sections;
    const legacy = restoreSummaryPay(raw);
    expect(rows(legacy).map((row) => row.fullName)).toEqual([name(8), name(0)]);
    expect(rows(legacy)[0].placementByUnit?.get(first)?.section).toBe("");
  });
  it("round-trips 30 BCS and 30 PBD files with 4,800 named observations and 4,800 named daily facts", () => {
    const files = dates.flatMap((n) => [
      bcs(n, people(160)), pbd(n, ...Array.from({ length: 160 }, (_, i) => fact(i, n, (n + i) % 2 ? "БР30" : "БР"))),
    ]);
    const base = initial(...files);
    const payload = serializeSummaryPay(base);
    const encoded = (s: string) => new TextEncoder().encode(s).byteLength;
    expect(encoded(payload)).toBeLessThan(encoded(JSON.stringify(base)) / 3);
    expect(encoded(payload)).toBeLessThan(1024 * 1024);
    const restored = restoreSummaryPay(JSON.parse(payload));
    expect(serializeSummaryPay(restored)).toBe(payload);
    const matrix = rows(restored);
    expect(matrix).toHaveLength(160);
    const all = matrix.flatMap((r) => r.cells);
    expect(all.filter((c) => c.choice === "БР")).toHaveLength(2400);
    expect(all.filter((c) => c.choice === "БР30")).toHaveLength(2400);
  });

  it("rejects corrupted dictionaries, dates, duplicate people, period overlaps, unknown manual codes and malformed rows", () => {
    const raw = () => JSON.parse(serializeSummaryPay(initial(bcs(10, [person()]), pbd(12, fact(0, 12, "БР")))));
    const duplicate = raw();
    duplicate.files[0].rows.push(...duplicate.files[0].rows);
    const missing = raw();
    missing.files[0].rows[0] = missing.dictionary.length;
    const malformed = raw();
    malformed.files[1].rows.pop();
    const wrongDay = raw();
    wrongDay.files[1].date = day(14);
    const status = raw();
    status.files[1].rows[2] = status.files[0].rows[0];
    const edits = { ...raw(), edits: { [identity]: { [day(1)]: "100" } } };
    const periods = [{ from: day(5), through: day(10) }, { from: day(10), through: day(15) }];
    for (const input of [duplicate, missing, malformed, wrongDay, status, edits,
      { ...raw(), profiles: { [identity]: { periods } } }, { ...raw(), defaultStart: "2026-02-29" },
      { ...raw(), version: 2 }, { ...raw(), files: [raw().files[0], raw().files[0]] }]) {
      expect(() => restoreSummaryPay(input)).toThrow();
    }
  });
});

describe("Ієрархія підрозділів та порядок БЧС у виплатах", () => {
  const entry = (id: number, unit: string, section: string) => ({ ...person(id, "ПУ", unit), section });
  it("honors the latest month layout, with older rows, child blocks and units reinserted beside their neighbours", () => {
    const previous = bcs(6, [
      entry(8, "Штаб", "Я"), entry(7, "Штаб", "Я"), entry(2, "Штаб", "Я"),
      entry(14, "Штаб", "З"), entry(10, "Штаб", "А"), entry(5, second, "Б"), entry(0, first, "Б"),
    ]);
    const latest = bcs(10, [
      entry(8, "Штаб", "Я"), entry(2, "Штаб", "Я"), entry(1, "Штаб", "Я"),
      entry(10, "Штаб", "А"), entry(0, first, "Б"),
    ]);
    const future = { ...bcs(10, [entry(0, first, "Б"), entry(5, second, "Б"), entry(8, "Штаб", "А")]), date: "2026-12-10" };
    const files = [latest, future, previous];
    const sorted = rows(initial(...files));
    expect(sorted.map((row) => row.fullName)).toEqual([8, 7, 2, 1, 14, 10, 5, 0].map(name));
    expect(sorted[0].placementByUnit?.get("Штаб")?.section).toBe("Я");
    expect(indexPaySources(files, month).units).toEqual(["Штаб", second, first]);
    expect(indexPaySources(files, "2026-12").units).toEqual([first, second, "Штаб"]);
    expect(rows(initial(...files.reverse()))).toEqual(sorted);
    expect(rows({ ...initial(...files), month: "2026-12" }).slice(0, 2).map((row) => row.fullName)).toEqual([name(0), name(5)]);
  });

  it("keeps the last placement per reporting unit, even when a name moves between blocks or a label repeats", () => {
    const state = initial(
      bcs(3, [entry(1, first, "А"), entry(2, first, "Б"), entry(3, first, "А"), entry(4, first, "Б")]),
      bcs(5, [entry(4, first, "А"), entry(3, first, "Б"), entry(1, first, "А"), entry(2, second, "Штаб")]),
    );
    const result = rows(state);
    expect(result.map((row) => row.fullName)).toEqual([4, 3, 1, 2].map(name));
    const moved = result.at(-1)!;
    expect(moved.placementByUnit?.get(first)?.section).toBe("Б");
    expect(moved.placementByUnit?.get(second)?.section).toBe("Штаб");
    expect(result[0].placementByUnit?.get(first)?.sectionOrder).not.toBe(result[2].placementByUnit?.get(first)?.sectionOrder);
  });
});
