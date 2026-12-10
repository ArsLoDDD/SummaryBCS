import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeEditorData } from "./bcsEditorData";
import { createBlock, emptyPerson } from "./structure";
import { paymentAccountingPolicies, recordPaymentBcsAccounting } from "./paymentBcsAccounting";
import { createPaymentsWorkspace, effectivePaymentStatus, setPaymentDays } from "./paymentsModel";
import { refreshPaymentWorkspace } from "./paymentsWorkspaceState";

const today = "2026-01-25";
function roster(names: Array<string | null>) {
  const block = { ...createBlock("crew"), id: "crew", name: "УМОВНИЙ ЕКІПАЖ", slots: Math.max(1, names.length) };
  return normalizeEditorData([block], Object.fromEntries(names.flatMap((fullName, index) => fullName ? [[`crew:${index}`, {
    ...emptyPerson("crew"), fullName, rank: "рядовий", position: "Оператор", location: "ОХ",
  }]] : [])));
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(today + "T12:00:00Z")); });
afterEach(() => vi.useRealTimers());

describe("independent first-BCS accounting boundary audit", () => {
  it("keeps later same-state confirmation when an earlier BCS is corrected", () => {
    const first = roster(["УМОВНИЙ Андрій", "УМОВНИЙ Богдан"]);
    let accounting = recordPaymentBcsAccounting(undefined, first, "2026-01-10");
    const later = structuredClone(first);
    later.peopleBySlot["crew:1"].location = "ВІДП";
    // A genuine edit on the 20th also confirms that Andrii was still included.
    accounting = recordPaymentBcsAccounting(accounting, later, "2026-01-20", first);
    const earlier = roster([null, "УМОВНИЙ Богдан"]);
    accounting = recordPaymentBcsAccounting(accounting, earlier, "2026-01-15", later);
    const person = paymentAccountingPolicies(accounting, today).find((item) => item.fullName === "УМОВНИЙ Андрій");
    expect(person?.windows).toEqual([
      { from: "2026-01-10", through: "2026-01-14" },
      { from: "2026-01-20", through: today },
    ]);
    expect(person?.active).toBe(true);
  });

  it("does not move a later arrival earlier because another person's status was edited in the past", () => {
    const original = roster(["УМОВНИЙ Андрій"]);
    let accounting = recordPaymentBcsAccounting(undefined, original, "2026-01-10");
    const withArrival = roster(["УМОВНИЙ Андрій", "НОВИЙ Богдан"]);
    accounting = recordPaymentBcsAccounting(accounting, withArrival, "2026-01-20", original);
    const corrected = structuredClone(withArrival);
    corrected.peopleBySlot["crew:0"].location = "ЛІК";
    accounting = recordPaymentBcsAccounting(accounting, corrected, "2026-01-15", withArrival);
    const arrival = paymentAccountingPolicies(accounting, today).find((item) => item.fullName === "НОВИЙ Богдан");
    expect(arrival?.windows).toEqual([{ from: "2026-01-20", through: today }]);
    const result = refreshPaymentWorkspace(createPaymentsWorkspace("2026-01", "УМОВНА РОТА", withArrival), null, today, corrected, accounting).state;
    const person = result.months["2026-01"].people.find((item) => item.fullName === "НОВИЙ Богдан")!;
    expect(effectivePaymentStatus(person, "2026-01-19")).toBeUndefined();
    expect(effectivePaymentStatus(person, "2026-01-20")).toBe("30");
  });

  it("recovers earned historical days even if the payroll workspace was first created after the person left", () => {
    const included = roster(["АРХІВНИЙ Андрій"]);
    let accounting = recordPaymentBcsAccounting(undefined, included, "2026-01-10");
    const removed = roster([]);
    accounting = recordPaymentBcsAccounting(accounting, removed, "2026-01-20", included);
    const state = createPaymentsWorkspace("2026-01", "УМОВНА РОТА", removed);
    const result = refreshPaymentWorkspace(state, null, today, removed, accounting).state;
    const person = result.months["2026-01"].people.find((item) => item.fullName === "АРХІВНИЙ Андрій");
    expect(person).toBeDefined();
    expect(person).toMatchObject({ rank: "рядовий", position: "Оператор", category: "regular" });
    expect(effectivePaymentStatus(person!, "2026-01-09")).toBeUndefined();
    expect(effectivePaymentStatus(person!, "2026-01-10")).toBe("30");
    expect(effectivePaymentStatus(person!, "2026-01-19")).toBe("30");
    expect(effectivePaymentStatus(person!, "2026-01-20")).toBeUndefined();
  });

  it("does not transfer a homonym's manual choice or historical window to a new occupant of the same slot", () => {
    const first = roster(["ОДНОФАМІЛЕЦЬ Іван", "ОДНОФАМІЛЕЦЬ Іван"]);
    let accounting = recordPaymentBcsAccounting(undefined, first, "2026-01-10");
    let state = createPaymentsWorkspace("2026-01", "УМОВНА РОТА", first);
    const originalFirstId = state.months["2026-01"].people.find((person) => person.sourceKey === "crew:0")!.id;
    const originalSecondId = state.months["2026-01"].people.find((person) => person.sourceKey === "crew:1")!.id;
    state.months["2026-01"] = setPaymentDays(state.months["2026-01"], originalFirstId, ["2026-01-12"], "БР");
    state.months["2026-01"] = setPaymentDays(state.months["2026-01"], originalSecondId, ["2026-01-12"], "ПУСТО");
    const removed = roster([null, "ОДНОФАМІЛЕЦЬ Іван"]);
    accounting = recordPaymentBcsAccounting(accounting, removed, "2026-01-15", first);
    const replaced = roster(["ЗАМІНА Петро", "ОДНОФАМІЛЕЦЬ Іван"]);
    accounting = recordPaymentBcsAccounting(accounting, replaced, "2026-01-20", removed);
    state = refreshPaymentWorkspace(state, null, today, replaced, accounting).state;
    const people = state.months["2026-01"].people;
    expect(people).toHaveLength(3);
    const originalFirst = people.find((person) => person.id === originalFirstId)!;
    const originalSecond = people.find((person) => person.id === originalSecondId)!;
    const replacement = people.find((person) => person.fullName === "ЗАМІНА Петро")!;
    expect(effectivePaymentStatus(originalFirst, "2026-01-12")).toBe("БР");
    expect(effectivePaymentStatus(originalSecond, "2026-01-12")).toBe("ПУСТО");
    expect(effectivePaymentStatus(originalFirst, "2026-01-14")).toBe("30");
    expect(effectivePaymentStatus(originalFirst, "2026-01-15")).toBeUndefined();
    expect(effectivePaymentStatus(originalSecond, "2026-01-15")).toBe("30");
    expect(effectivePaymentStatus(replacement, "2026-01-12")).toBeUndefined();
    expect(effectivePaymentStatus(replacement, "2026-01-19")).toBeUndefined();
    expect(effectivePaymentStatus(replacement, "2026-01-20")).toBe("30");
    expect(replacement.days).toEqual({});
  });
});
