import { describe, expect, it } from "vitest";
import { fillDocumentText } from "./documentTextFields";
import { editReportFragments, restoreReportFragments, writeReportFragment } from "./reportFragments";

const limit = 4000;
const memo = (title1 = "Копія", pattern = "Архів «{{Назва 1}}»") => fillDocumentText({ pattern, title1 }, limit);
const part = { ...memo(), label: "Реєстр", offset: 0 };

describe("report fragment storage", () => {
  it("keeps legacy documents without empty metadata", () => {
    expect(restoreReportFragments(undefined, "Текст", limit)).toBeUndefined();
    expect(restoreReportFragments([], "Текст", limit)).toBeUndefined();
    expect(editReportFragments("А", "Б", [])).toBeUndefined();
    expect(editReportFragments("А", "Б")).toBeUndefined();
  });

  it("rebuilds an independent snapshot and verifies the resolved text", () => {
    const restored = restoreReportFragments([part], part.text, limit)!;
    expect(restored).toEqual([part]);
    expect(restored[0].fill).not.toBe(part.fill);
    const stale = { ...part, fill: { ...part.fill, title1: "Лист" } };
    expect(() => restoreReportFragments([stale], part.text, limit)).toThrow();
    expect(() => restoreReportFragments([part], part.text, part.text.length - 1)).toThrow();
    expect(() => restoreReportFragments([part], part.text, part.text.length)).toThrow();
  });

  it("rejects invalid shapes, unsafe labels, empty fragments and stale offsets", () => {
    for (const value of [
      null, {}, 7, [null], new Array(1), [{ ...part, extra: "?" }], [{ ...part, fill: null }],
      ...["", " ", "а\nб", "А".repeat(251), 123, null].map((label) => [{ ...part, label }]),
      ...[undefined, "0", -1, 0.5, 1, NaN].map((offset) => [{ ...part, offset }]),
      ...[undefined, true, "", " ", "Інший текст"].map((text) => [{ ...part, text }]),
    ]) expect(() => restoreReportFragments(value, part.text, limit)).toThrow();
    expect(() => restoreReportFragments([{ label: "А", offset: 0, text: "\t " }], "\t ", limit)).toThrow();
  });

  it("rejects overlapping, duplicate and out-of-order ranges", () => {
    const a = { label: "А", offset: 0, text: "АА" };
    for (const pair of [[a, a], [a, { ...a, offset: 1 }], [{ ...a, offset: 2 }, a]]) {
      expect(() => restoreReportFragments(pair, "АААА", limit)).toThrow();
    }
    expect(restoreReportFragments([a, { ...a, offset: 2 }], "АААА", limit)).toHaveLength(2);
  });

  it("allows an edit at the 100-entry limit but no further append", () => {
    const fragments = Array.from({ length: 100 }, (_, offset) => ({ label: "А".repeat(250), text: "А", offset }));
    const text = "А".repeat(100);
    expect(writeReportFragment(text, fragments, memo(), "Б", 99).fragments).toHaveLength(100);
    expect(() => writeReportFragment(text, fragments, memo(), "Б")).toThrow();
    expect(() => restoreReportFragments([...fragments, { ...fragments[0], offset: 100 }], text + "А", limit)).toThrow();
  });
});

describe("adding and editing report fragments", () => {
  it("adds exactly one separator when needed, preserving whitespace", () => {
    for (const prefix of ["", "Лист", "Лист\n", "Лист\r\n"]) {
      const first = writeReportFragment(prefix, undefined, { text: " А " }, "Запис");
      expect(first.text).toBe((prefix === "Лист" ? "Лист\n" : prefix) + " А ");
      expect(first.fragments).toEqual([{ label: "Запис", offset: first.text.indexOf(" А "), text: " А " }]);
    }
  });

  it("updates the selected copy and shifts only following offsets, preserving surrounding prose", () => {
    const first = writeReportFragment("Заява", undefined, memo(), "Реєстр");
    const second = writeReportFragment(first.text, first.fragments, memo(), "Дубль");
    const third = writeReportFragment(second.text + "\nКоментар", second.fragments, memo(), "Витяг");
    const before = JSON.stringify(third);
    const next = writeReportFragment(third.text, third.fragments, memo("Другий примірник"), "Виправлення", 1);
    expect(next.text).toBe("Заява\nАрхів «Копія»\nАрхів «Другий примірник»\nКоментар\nАрхів «Копія»");
    expect(next.fragments[0]).toEqual(first.fragments[0]);
    expect(next.fragments[2].offset).toBe(next.text.lastIndexOf(part.text));
    expect(restoreReportFragments(next.fragments, next.text, limit)).toEqual(next.fragments);
    expect(writeReportFragment(next.text, next.fragments, memo(), "Дубль", 1)).toEqual(third);
    expect(JSON.stringify(third)).toBe(before);
  });

  it("never overwrites stale or missing ranges", () => {
    for (const index of [-1, 1, 0.25, NaN]) {
      expect(() => writeReportFragment(part.text, [part], memo(), "Опис", index)).toThrow();
    }
    expect(() => writeReportFragment("Інший текст", [part], memo(), "Опис", 0)).toThrow();
    expect(() => writeReportFragment("", undefined, { text: " " }, "Опис")).toThrow();
  });
});

describe("manual report text changes", () => {
  const first = writeReportFragment("", undefined, memo(), "Перший");
  const second = writeReportFragment(first.text, first.fragments, memo(), "Другий");
  const { text, fragments } = writeReportFragment(second.text, second.fragments, memo(), "Третій");

  it("keeps fields on both sides of insertions and deletions outside their ranges", () => {
    for (const after of [text, "📄 " + text, text + ".", text.replace("\n", ""), text.replace("\n", ".\nОпис\n")]) {
      const kept = editReportFragments(text, after, fragments);
      expect(kept?.map((f) => f.label)).toEqual(["Перший", "Другий", "Третій"]);
      expect(restoreReportFragments(kept, after, limit)).toEqual(kept);
    }
  });

  it("detaches only the edited fragment, even between two identical entries", () => {
    const after = first.text + "\nАрхів «Нова копія»\n" + first.text;
    const kept = editReportFragments(text, after, fragments);
    expect(kept).toEqual([fragments[0], { ...fragments[2], offset: after.lastIndexOf(part.text) }]);
    expect(editReportFragments(text, "", fragments)).toBeUndefined();
    expect(editReportFragments(text, "Змінено" + text.slice(fragments[1].offset + 3), fragments)?.map((f) => f.label))
      .toEqual(["Третій"]);
  });

  it("preserves editable multi-line templates when a textarea normalizes newlines", () => {
    const a = writeReportFragment("Лист\r\n", undefined, memo("Опис", "Документ\r\n{{Назва 1}}"), "Опис");
    const b = writeReportFragment(a.text + "\r\n", a.fragments, memo(), "Архів");
    const after = "📄 " + b.text.replace(/\r\n/gu, "\n");
    const kept = editReportFragments(b.text, after, b.fragments)!;
    expect(kept[0].fill?.pattern).toBe("Документ\n{{Назва 1}}");
    expect(kept[1].offset).toBe(after.indexOf(part.text));
    expect(restoreReportFragments(kept, after, limit)).toEqual(kept);
    expect(editReportFragments(after, b.text, kept)).toEqual(b.fragments);
  });
});

describe("keeping other fields within an edited fragment", () => {
  const form = fillDocumentText({
    pattern: "Заява «{{Назва 1}}»\r\nКопія для {{Назва 2}}.", title1: "Лист", title2: "Архіву",
  }, limit);
  const a = writeReportFragment("Додаток\r\n", undefined, memo(), "Опис");
  const b = writeReportFragment(a.text + "\r\n", a.fragments, form, "Заява");
  const { text, fragments } = writeReportFragment(b.text + "\r\n", b.fragments, memo(), "Кінець");

  it("preserves a second field after editing one substitution, even with CRLF normalization", () => {
    for (const newline of ["\n", "\r\n"]) {
      const after = text.replace("Лист", "Протокол").replace(/\r\n/gu, newline);
      const kept = editReportFragments(text, after, fragments, limit)!;
      expect(kept[1].fill).toEqual({
        pattern: "Заява «Протокол»" + newline + "Копія для {{Назва 2}}.", title2: "Архіву",
      });
      expect(restoreReportFragments(kept, after, limit)).toEqual(kept);
      const changed = fillDocumentText({ ...kept[1].fill!, title2: "Бібліотеки" }, limit);
      const updated = writeReportFragment(after, kept, changed, kept[1].label, 1);
      expect(updated.text).toBe(after.replace("Архіву", "Бібліотеки"));
      expect(updated.fragments[2].offset).toBe(updated.text.lastIndexOf(part.text));
    }
  });

  it("keeps both substitutions after a correction to the surrounding prose", () => {
    const after = text.replace("Копія для", "Примірник для");
    const kept = editReportFragments(text, after, fragments, limit)!;
    expect(kept[1].fill).toEqual({ ...form.fill, pattern: form.fill!.pattern.replace("Копія для", "Примірник для") });
    expect(restoreReportFragments(kept, after, limit)).toEqual(kept);
  });

  it("avoids treating a typed marker as a new field or replacing it with an old value", () => {
    for (const token of ["{{Назва 3}}", "{{Назва 2}}"]) {
      const after = text.replace("Лист", token);
      const kept = editReportFragments(text, after, fragments, limit);
      expect(kept?.map((f) => f.label)).toEqual(["Опис", "Кінець"]);
      expect(restoreReportFragments(kept, after, limit)).toEqual(kept);
    }
  });

  it("keeps literal text if the new pattern would exceed the limit despite its short rendered text", () => {
    const cap = form.fill!.pattern.length;
    const initial = writeReportFragment("", undefined, form, "Заява");
    const after = form.text.replace("Копія", "Копія №1");
    expect(after.length).toBeLessThan(cap);
    expect(editReportFragments(initial.text, after, initial.fragments, cap)).toBeUndefined();
    expect(editReportFragments(initial.text, after, initial.fragments, cap + 3)).toHaveLength(1);
  });
});
