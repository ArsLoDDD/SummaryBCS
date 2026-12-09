import { describe, expect, it } from "vitest";
import { normalizeEditorData } from "./bcsEditorData";
import { createBlock, emptyPerson } from "./structure";
import { createPaymentsWorkspace, openPaymentsMonth, repairPaymentPeople, restorePaymentsWorkspace, syncPaymentPeople, type PaymentPerson } from "./paymentsModel";
import { mergeLivePaymentBcsSource, refreshPaymentWorkspace } from "./paymentsWorkspaceState";
import { paymentCellLabel } from "./PaymentsWorkspace";

const date = "2026-12-09";
function fixture() {
  const block = { ...createBlock("companyManagement"), id: "management", slots: 1 };
  const data = normalizeEditorData([block], { "management:0": { ...emptyPerson(block.id), fullName: "УМОВНИЙ Іван", rank: "солдат", position: "Оператор", location: "ВІДП" } });
  const state = createPaymentsWorkspace("2026-12", "УМОВНА РОТА", data);
  const month = state.months["2026-12"];
  return { data, state, month, person: month.people[0] };
}

describe("legacy payment identity normalization without losing decisions", () => {
  it("does not manufacture a duplicate when a saved source name differs only by case or whitespace", () => {
    const { data, month, person } = fixture();
    person.sourceName = "  умовний    Іван  ";
    person.days[date] = "БР";
    const result = syncPaymentPeople(month, data);
    expect(result.people).toHaveLength(1);
    expect(result.people[0]).toMatchObject({ id: person.id, sourceName: "УМОВНИЙ ІВАН", days: { [date]: "БР" } });
    expect(month.people[0].sourceName).toBe("  умовний    Іван  ");
  });
  it("preserves a moved unique person with a lexical legacy identity", () => {
    const { data, month, person } = fixture();
    person.sourceName = "Умовний Іван"; person.sourceKey = "old-slot:0";
    person.dayMarkers = { [date]: "ЛІК" };
    const result = syncPaymentPeople(month, data);
    expect(result.people).toHaveLength(1);
    expect(result.people[0]).toMatchObject({ id: person.id, sourceKey: "management:0", dayMarkers: { [date]: "ЛІК" } });
  });
  it("carries report metadata across months without carrying payment decisions", () => {
    const { data, state, person } = fixture();
    person.sourceName = "Умовний   Іван"; person.taxId = "0000000001"; person.includedInReport = false;
    person.days[date] = "БР"; person.dayMarkers = { "2026-12-08": "НАВЧ" }; person.discipline = "СЗЧ";
    const next = openPaymentsMonth(state, "2027-01", "УМОВНА РОТА", data);
    expect(next.months["2027-01"].people[0]).toMatchObject({ taxId: "0000000001", includedInReport: false, days: {}, discipline: "" });
    expect(next.months["2027-01"].people[0].dayMarkers).toBeUndefined();
    expect(next.months["2026-12"]).toBe(state.months["2026-12"]);
  });
  it("repairs only an empty exact duplicate and keeps the meaningful row's ID, proof and union of baseline windows", () => {
    const { state, month, person } = fixture();
    person.sourceName = "Умовний Іван"; person.days[date] = "БР";
    person.taxId = "0000000001";
    person.automaticDays = { [date]: { status: "БР", source: "pbd", details: "Фактичний виліт", sourceIds: ["pbd:2026-12-09:flight"] } };
    person.baseline30Windows = [{ from: date, through: date }]; person.baseline30Active = true;
    const empty = { ...person, id: "empty-duplicate", sourceName: "УМОВНИЙ ІВАН", days: {}, taxId: "", automaticDays: {}, baseline30Windows: [{ from: "2026-12-08", through: "2026-12-08" }], baseline30Active: false };
    month.people = [empty, person];
    const before = structuredClone(state);
    const repaired = restorePaymentsWorkspace(JSON.parse(JSON.stringify(state)));
    expect(repaired.months["2026-12"].people).toHaveLength(1);
    const kept = repaired.months["2026-12"].people[0];
    expect(kept).toMatchObject({ id: person.id, days: person.days, taxId: person.taxId, automaticDays: person.automaticDays, baseline30Windows: [{ from: "2026-12-08", through: date }], baseline30Active: false });
    expect(state).toEqual(before);
    expect(repairPaymentPeople(repaired.months["2026-12"])).toBe(repaired.months["2026-12"]);
  });
  it.each([
    { days: { [date]: "30" } },
    { dayMarkers: { [date]: "ЛІК" } },
    { discipline: "СЗЧ" },
    { taxId: "0000000002" },
    { automaticDays: { [date]: { status: "30", source: "bcs", details: "БЧС", sourceIds: ["bcs:2026-12-09:slot"] } } },
    { includedInReport: false },
    { position: "Інша посада" },
    { category: "attached" },
  ] as Partial<PaymentPerson>[])("does not silently merge a duplicate with decisions, proof or different report metadata: %j", (patch) => {
    const { month, person } = fixture(); person.days[date] = "БР";
    const duplicate = { ...person, id: "do-not-merge", days: {}, ...patch };
    month.people = [person, duplicate];
    expect(repairPaymentPeople(month)).toBe(month);
    expect(month.people.map((row) => row.id)).toEqual([person.id, "do-not-merge"]);
  });
  it("never merges namesakes in distinct source slots or different people in the same slot", () => {
    const { month, person } = fixture();
    month.people.push({ ...person, id: "namesake", sourceKey: "different:0" }, { ...person, id: "replacement", sourceName: "ІНШИЙ ПЕТРО", fullName: "ІНШИЙ Петро" });
    expect(repairPaymentPeople(month)).toBe(month);
    expect(month.people).toHaveLength(3);
  });
  it("does not collapse incomplete identities whose shared blank values do not prove a person", () => {
    for (const patch of [{ sourceKey: "" }, { fullName: "" }, { sourceName: "" }]) {
      const { month, person } = fixture();
      month.people = [{ ...person, ...patch }, { ...person, id: "incomplete-copy", ...patch }];
      expect(repairPaymentPeople(month)).toBe(month);
      expect(month.people).toHaveLength(2);
    }
  });
  it("allows a current BCS absence to reach the existing legacy person instead of creating ambiguous duplicate rows", () => {
    const { data, state, person } = fixture(); person.sourceName = "Умовний   Іван";
    const restored = restorePaymentsWorkspace(JSON.parse(JSON.stringify(state)));
    const captured = mergeLivePaymentBcsSource(restored, { date, data }, new Date(`${date}T12:00:00Z`));
    const result = refreshPaymentWorkspace(captured, null, date, data).state.months["2026-12"];
    expect(result.people).toHaveLength(1);
    expect(result.people[0].id).toBe(person.id);
    expect(paymentCellLabel(result.people[0], date)).toBe("ВІДП");
  });
});
