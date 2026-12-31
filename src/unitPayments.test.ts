import { describe, expect, it } from "vitest";
import { normalizeEditorData } from "./bcsEditorData";
import { createEditorResetBundle } from "./editorDataTransfer";
import { recordPaymentBcsAccounting } from "./paymentBcsAccounting";
import { snapshotBcsPayments } from "./paymentSources";
import { createPaymentsWorkspace, openPaymentsMonth, restorePaymentsWorkspace, serializePaymentsWorkspace } from "./paymentsModel";
import { createBattalionChild, emptyPerson } from "./structure";
import { unitPayments, unitPersonFilter } from "./unitPayments";

const date = "2026-11-01";
const name = "ТЕСТОВИЙ Іван";
function fixture() {
  const bundle = createEditorResetBundle("battalion");
  const editor = bundle.workspaces.editor;
  const first = { ...createBattalionChild("company1"), id: "one:crew" };
  const second = { ...createBattalionChild("company2"), id: "two" };
  const card = (blockId: string, fullName: string) => ({ ...emptyPerson(blockId), fullName, location: "ЛІК" });
  // Payments and snapshots may predate the conversion to a battalion.
  const data = normalizeEditorData([{ ...first, battalionUnit: undefined }, { ...second, battalionUnit: undefined }],
    { "one:crew:0": card(first.id, name), "two:0": card(second.id, "СТОРОННІЙ Петро") });
  editor.blocks = [first, second];
  editor.peopleBySlot = data.peopleBySlot;
  editor.paymentAccounting = recordPaymentBcsAccounting(undefined, data, date);
  const state = openPaymentsMonth(createPaymentsWorkspace("2026-11", "СТОРОННІЙ", data), "2026-12", "СТОРОННІЙ", data);
  state.bcsSnapshots = { [date]: snapshotBcsPayments(date, data, "confirmed", new Date("2026-11-02T12:00:00Z")) };
  bundle.workspaces["payments-editor"] = state;
  const retained = { "one:crew:0": editor.peopleBySlot["one:crew:0"] };
  return { bundle, editor, state, retained };
}

describe("payments in a single-unit export", () => {
  it("keeps all decisions, dates, snapshots and accounting of just the selected cards without altering the battalion", () => {
    const { bundle, state, retained } = fixture();
    const row = state.months["2026-11"].people[0];
    row.days[date] = "БР";
    row.dayMarkers = { "2026-11-02": "ЛІК" };
    row.discipline = "АЛКО";
    row.taxId = "0000000001";
    row.includedInReport = false;
    state.months["2026-11"].parameters.signerFullName = "СТОРОННІЙ підписант";
    state.months["2026-12"].people[0].sourceKey = "previous:0";
    const original = structuredClone(bundle);
    const result = unitPayments(bundle, retained, "Рота");
    expect(bundle).toEqual(original);
    expect(JSON.stringify(result)).not.toContain("СТОРОННІЙ");
    expect(result.paymentAccounting?.people).toEqual([original.workspaces.editor.paymentAccounting!.people[0]]);
    const reopened = restorePaymentsWorkspace(JSON.parse(serializePaymentsWorkspace(result.payments!)));
    expect(reopened.months["2026-11"].people).toEqual([row]);
    expect(reopened.months["2026-12"].people.map((person) => person.fullName)).toEqual([name]);
    expect(reopened.months["2026-11"].parameters.unitShortName).toBe("Рота");
    expect(reopened.bcsSnapshots?.[date].people).toEqual([state.bcsSnapshots![date].people[0]]);
  });

  it("never matches reused slots or ambiguous names alone, but follows explicit corrections", () => {
    const { bundle, editor, retained } = fixture();
    const alias = { sourceKey: "before:0", fullName: "Попередній Іван" };
    retained["one:crew:0"].paymentAliases = [alias];
    editor.peopleBySlot["two:0"].fullName = name;
    const selected = { sourceKey: "one:crew:0", fullName: "тестовий   іван" };
    const filter = unitPersonFilter(bundle, retained);
    expect(filter([alias, selected, { sourceKey: "one:crew:0", fullName: "ІНШИЙ А" },
      { sourceKey: "two:0", fullName: name }, { sourceKey: "old:0", fullName: name }])).toEqual([alias, selected]);
    expect(filter([{ sourceKey: "old:0", fullName: name }])).toEqual([]);
    expect(filter([{ sourceKey: "old:0", fullName: alias.fullName }, { sourceKey: "old:1", fullName: alias.fullName }])).toEqual([]);
  });

  it("keeps a readable month when the selected month has no unit members, or only snapshots remain", () => {
    const { bundle, state, retained } = fixture();
    state.months["2026-12"].people.shift();
    expect(unitPayments(bundle, retained).payments?.selectedMonth).toBe("2026-11");
    state.months["2026-11"].people.shift();
    const result = restorePaymentsWorkspace(unitPayments(bundle, retained).payments);
    expect(result.months[result.selectedMonth].people).toEqual([]);
    expect(result.bcsSnapshots?.[date].people).toHaveLength(1);
    expect(unitPayments(bundle, {})).toEqual({ payments: null, paymentAccounting: { version: 1, people: [] } });
    bundle.workspaces["payments-editor"] = null;
    expect(unitPayments(bundle, retained).paymentAccounting?.people).toHaveLength(1);
  });
});
