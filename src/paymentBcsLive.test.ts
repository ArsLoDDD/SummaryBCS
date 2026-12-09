import { describe, expect, it } from "vitest";
import { normalizeEditorData, updateEditorBlock, updateEditorPerson } from "./bcsEditorData";
import { createBlock, emptyPerson } from "./structure";
import { applyPaymentBcsEdit, commitPaymentBcsMetadata, confirmedPaymentBcsBinding, paymentBcsFingerprint, paymentBcsLiveSource, rebindPaymentBcsDate, restoredPaymentBcsBinding, validPaymentBcsFingerprint, type PaymentBcsLiveBinding } from "./paymentBcsLive";
import { bcsPaymentPeople, snapshotBcsPayments } from "./paymentSources";

function source() {
  const block = { ...createBlock("crew"), id: "crew", name: "УМОВНИЙ", slots: 2 };
  return normalizeEditorData([block], { "crew:0": { ...emptyPerson("crew"), fullName: "УМОВНИЙ Приклад", rank: "солдат", location: "ОХ", note: "Джерело" } });
}

describe("committed live BCS payroll binding", () => {
  it("binds a real НАВЧ status to its day without requiring a training subtype or export", () => {
    const initial = source();
    const binding = confirmedPaymentBcsBinding(initial, "2026-12-08");
    const changed = updateEditorPerson(initial, "crew", 0, { location: "НАВЧ", trainingLocation: "unit" });
    const edited = applyPaymentBcsEdit(binding, initial, changed, "2026-12-09", true);
    expect(paymentBcsLiveSource(edited, true, false)).toMatchObject({ date: "2026-12-09", data: { peopleBySlot: { "crew:0": { location: "НАВЧ", trainingLocation: "unit" } } } });
    expect(binding.paymentLiveData?.peopleBySlot["crew:0"].location).toBe("ОХ");
    const external = updateEditorPerson(changed, "crew", 0, { trainingLocation: "external" });
    const next = applyPaymentBcsEdit(edited, changed, external, "2026-12-09", true);
    expect(next.paymentLiveData?.peopleBySlot["crew:0"].trainingLocation).toBe("external");
    expect(next.paymentMetadataPending).toBe(false);
    const anotherDay = applyPaymentBcsEdit(edited, changed, external, "2026-12-10", true);
    expect(anotherDay.paymentDataDate).toBe("2026-12-10");
    expect(anotherDay.paymentLiveData?.peopleBySlot["crew:0"].location).toBe("НАВЧ");
  });

  it("binds committed cards to the selected BCS day without changing the old source", () => {
    const initial = source();
    const binding = confirmedPaymentBcsBinding(initial, "2026-12-08");
    const changed = updateEditorBlock(initial, "crew", { uavName: "ІНШИЙ БпАК", workSector: "СЕКТОР", positionName: "ПОЗИЦІЯ" });
    expect(paymentBcsFingerprint(changed)).toBe(paymentBcsFingerprint(initial));
    expect(applyPaymentBcsEdit(binding, initial, changed, "2026-12-07", true).paymentDataDate).toBe("2026-12-07");
    expect(commitPaymentBcsMetadata(binding, changed, "2026-12-07")).toBe(binding);
    expect(paymentBcsLiveSource(binding, true, false)?.date).toBe("2026-12-08");
    expect(applyPaymentBcsEdit(binding, initial, structuredClone(initial), "2026-12-10", true).paymentDataDate).toBe("2026-12-10");
    expect(binding.paymentDataDate).toBe("2026-12-08");
  });

  it("keeps typed partial names out of payroll until the inline input is committed", () => {
    const initial = source();
    let binding = confirmedPaymentBcsBinding(initial, "2026-12-08");
    let current = initial;
    for (const fullName of ["Н", "НОВИЙ", "НОВИЙ Умовний"]) {
      const next = updateEditorPerson(current, "crew", 0, { fullName });
      binding = applyPaymentBcsEdit(binding, current, next, "2026-12-09", false);
      current = next;
      expect(paymentBcsLiveSource(binding, true, false)?.data.peopleBySlot["crew:0"].fullName).toBe("УМОВНИЙ Приклад");
      expect(binding.paymentDataDate).toBe("2026-12-08");
    }
    const committed = commitPaymentBcsMetadata(binding, current, "2026-12-09");
    expect(committed.paymentLiveData?.peopleBySlot["crew:0"].fullName).toBe("НОВИЙ Умовний");
    expect(committed.paymentDataDate).toBe("2026-12-09");
    expect(committed.paymentMetadataPending).toBe(false);
    const selected = applyPaymentBcsEdit(committed, current, current, "2026-12-09", true, true);
    expect(selected.paymentDataDate).toBe("2026-12-09");
    expect(selected.paymentLiveData?.peopleBySlot["crew:0"].fullName).toBe("НОВИЙ Умовний");
  });

  it("does not create intermediate payroll identities while entering a new person's name", () => {
    const empty = normalizeEditorData(source().blocks, {});
    const unbound: PaymentBcsLiveBinding = { paymentMetadataPending: false };
    const typed = updateEditorPerson(empty, "crew", 0, { fullName: "У", rank: "солдат", location: "ВІДП" });
    const pending = applyPaymentBcsEdit(unbound, empty, typed, "2026-12-09", false);
    expect(paymentBcsLiveSource(pending, true, false)).toBeUndefined();
    const completed = updateEditorPerson(typed, "crew", 0, { fullName: "УМОВНИЙ Новий" });
    const next = applyPaymentBcsEdit(pending, typed, completed, "2026-12-09", false);
    expect(paymentBcsLiveSource(next, true, false)).toBeUndefined();
    const metadata = commitPaymentBcsMetadata(next, completed, "2026-12-09");
    expect(metadata.paymentLiveData?.peopleBySlot["crew:0"].fullName).toBe("УМОВНИЙ Новий");
    expect(metadata.paymentDataDate).toBe("2026-12-09");
    expect(applyPaymentBcsEdit(metadata, completed, completed, "2026-12-09", true, true).paymentLiveData?.peopleBySlot["crew:0"].fullName).toBe("УМОВНИЙ Новий");
  });

  it("publishes the completed visible BCS even when a metadata edit is reverted", () => {
    const initial = source();
    const binding = confirmedPaymentBcsBinding(initial, "2026-12-08");
    const changed = updateEditorPerson(initial, "crew", 0, { note: "Зміна" });
    const pending = applyPaymentBcsEdit(binding, initial, changed, "2026-12-07", false);
    const reverted = applyPaymentBcsEdit(pending, changed, initial, "2026-12-07", false);
    const committed = commitPaymentBcsMetadata(reverted, initial, "2026-12-07");
    expect(committed.paymentDataDate).toBe("2026-12-07");
    expect(committed.paymentLiveData).toEqual(binding.paymentLiveData);
    expect(committed.paymentMetadataPending).toBe(false);
  });

  it("makes a frozen copy and gates publication until ready and unblocked", () => {
    const data = source();
    const binding = confirmedPaymentBcsBinding(data, "2026-12-09");
    data.peopleBySlot["crew:0"].location = "ЛІК";
    expect(binding.paymentLiveData?.peopleBySlot["crew:0"].location).toBe("ОХ");
    expect(paymentBcsLiveSource(binding, false, false)).toBeUndefined();
    expect(paymentBcsLiveSource(binding, true, true)).toBeUndefined();
    expect(paymentBcsLiveSource(binding, true, false)).toBeDefined();
    expect(paymentBcsLiveSource(confirmedPaymentBcsBinding(data, ""), true, false)).toBeUndefined();
  });

  it("allows a future binding as a plan signal but never captures it as a current payroll fact", () => {
    const data = source();
    const future = confirmedPaymentBcsBinding(data, "2026-12-10");
    expect(paymentBcsLiveSource(future, true, false)?.date).toBe("2026-12-10");
    expect(() => snapshotBcsPayments(future.paymentDataDate!, future.paymentLiveData!, "live", new Date("2026-12-09T10:00:00Z"))).toThrow("Майбутній БЧС");
  });

  it("captures a committed live source using the strict archive contract", () => {
    const snapshot = snapshotBcsPayments("2026-12-09", source(), "live", new Date("2026-12-09T10:00:00Z"));
    expect(snapshot.origin).toBe("live");
    expect(snapshot.people).toHaveLength(1);
    expect(snapshot.people[0].sourceKey).toBe("crew:0");
  });

  it("does not publish partially typed identity after a crash or ordinary date navigation", () => {
    const committed = source();
    const fingerprint = paymentBcsFingerprint(committed);
    const partial = updateEditorPerson(committed, "crew", 0, { fullName: "НОВ" });
    const restored = restoredPaymentBcsBinding(partial, "2026-12-08", "2026-12-09", fingerprint);
    expect(restored.paymentMetadataPending).toBe(true);
    expect(paymentBcsLiveSource(restored, true, false)).toBeUndefined();
    expect(commitPaymentBcsMetadata(restored, partial, "2026-12-09")).toBe(restored);
    const savedAgain = restoredPaymentBcsBinding(partial, restored.paymentDataDate, "2026-12-10", restored.paymentDataFingerprint);
    expect(paymentBcsLiveSource(savedAgain, true, false)).toBeUndefined();
    const final = updateEditorPerson(partial, "crew", 0, { fullName: "НОВИЙ Умовний" });
    const edited = applyPaymentBcsEdit(savedAgain, partial, final, "2026-12-09", false);
    const published = commitPaymentBcsMetadata(edited, final, "2026-12-09");
    expect(paymentBcsLiveSource(published, true, false)?.data.peopleBySlot["crew:0"].fullName).toBe("НОВИЙ Умовний");
    expect(published.paymentDataDate).toBe("2026-12-09");
    const selected = applyPaymentBcsEdit(published, final, final, "2026-12-09", true, true);
    expect(paymentBcsLiveSource(selected, true, false)?.data.peopleBySlot["crew:0"].fullName).toBe("НОВИЙ Умовний");
    expect(selected.paymentDataDate).toBe("2026-12-09");
  });

  it("publishes recovered committed text on its selected reporting day after a crash", () => {
    const committed = source();
    const partial = updateEditorPerson(committed, "crew", 0, { fullName: "НОВ" });
    const restored = restoredPaymentBcsBinding(partial, "2026-12-08", "2026-12-09", paymentBcsFingerprint(committed));
    const reverted = applyPaymentBcsEdit(restored, partial, committed, "2026-12-09", false);
    const published = commitPaymentBcsMetadata(reverted, committed, "2026-12-09");
    expect(published.paymentDataDate).toBe("2026-12-09");
    expect(paymentBcsLiveSource(published, true, false)).toBeDefined();
  });

  it("uses a compact deterministic tag without repeating personal fields in the draft", () => {
    const data = source();
    const fingerprint = paymentBcsFingerprint(data);
    expect(fingerprint.length).toBeLessThan(40);
    expect(validPaymentBcsFingerprint(fingerprint)).toBe(true);
    expect(fingerprint).toBe(paymentBcsFingerprint(structuredClone(data)));
    expect(fingerprint).not.toContain("УМОВНИЙ");
    expect(fingerprint).not.toBe(paymentBcsFingerprint(updateEditorPerson(data, "crew", 0, { location: "ПТЗ Новостав" })));
  });

  it("does not apply financial archive limits while editing a valid 20k-place BCS", () => {
    const blocks = Array.from({ length: 10 }, (_, index) => ({ ...createBlock("crew"), id: `block-${index}`, slots: 2_000 }));
    const peopleBySlot = Object.fromEntries(blocks.flatMap((block) => Array.from({ length: block.slots }, (_, index) => [`${block.id}:${index}`, { ...emptyPerson(block.id), fullName: `УМОВНИЙ ${index}`, rank: "солдат", location: "ПУ" }])));
    const data = { blocks, peopleBySlot, positions: [], positionByBlock: {} };
    expect(bcsPaymentPeople(data)).toHaveLength(20_000);
    expect(validPaymentBcsFingerprint(paymentBcsFingerprint(data))).toBe(true);
    expect(() => snapshotBcsPayments("2026-12-09", data, "live", new Date("2026-12-09T10:00:00Z"))).toThrow("Забагато людей");
  });
  it("records a samevalue committed selection on the selected day without a hidden reconfirmation", () => {
    const data = source(); const binding = confirmedPaymentBcsBinding(data, "2026-12-08");
    expect(applyPaymentBcsEdit(binding, data, data, "2026-12-09", true).paymentDataDate).toBe("2026-12-09");
    const selected = applyPaymentBcsEdit(binding, data, data, "2026-12-09", true, true);
    expect(selected.paymentDataDate).toBe("2026-12-09");
    expect(binding.paymentDataDate).toBe("2026-12-08");
  });
  it("publishes completed metadata saves on the current BCS day and keeps their fingerprint consistent", () => {
    const data = source(); const binding = confirmedPaymentBcsBinding(data, "2026-12-08");
    for (const patch of [{ fullName: "УМОВНИЙ Виправлений" }, { rank: "сержант" }, { note: "Примітка" }, { callsign: "Позивний" }]) {
      const updated = updateEditorPerson(data, "crew", 0, patch);
      const elsewhere = applyPaymentBcsEdit(binding, data, updated, "2026-12-09", true);
      expect(elsewhere.paymentDataDate).toBe("2026-12-09");
      expect(elsewhere.paymentDataFingerprint).toBe(paymentBcsFingerprint(updated));
      const reopened = restoredPaymentBcsBinding(updated, elsewhere.paymentDataDate, "2026-12-09", elsewhere.paymentDataFingerprint);
      expect(reopened.paymentMetadataPending).toBe(false);
      expect(reopened.paymentLiveData?.peopleBySlot["crew:0"].location).toBe("ОХ");
      const sameDay = applyPaymentBcsEdit(binding, data, updated, "2026-12-08", true);
      expect(sameDay.paymentDataDate).toBe("2026-12-08");
    }
  });
  it.each([undefined, null, "2026-12-08", "2026-12-10"])("restores selected-day statuses despite legacy paymentDataDate=%s", (oldDate) => {
    const data = updateEditorPerson(source(), "crew", 0, { location: "ВІДП" });
    const binding = restoredPaymentBcsBinding(data, oldDate, "2026-12-09", paymentBcsFingerprint(data));
    expect(binding.paymentMetadataPending).toBe(false);
    expect(paymentBcsLiveSource(binding, true, false)).toMatchObject({ date: "2026-12-09", data: { peopleBySlot: { "crew:0": { location: "ВІДП" } } } });
  });
  it("moves only the committed clone when changing date while text is unfinished", () => {
    const data = source(); const original = confirmedPaymentBcsBinding(data, "2026-12-08");
    const partial = updateEditorPerson(data, "crew", 0, { fullName: "НОВ" });
    const pending = applyPaymentBcsEdit(original, data, partial, "2026-12-08", false);
    const selected = rebindPaymentBcsDate(pending, "2026-12-09");
    expect(selected.paymentMetadataPending).toBe(true);
    expect(selected.paymentMetadataCommitReady).toBe(true);
    expect(selected.paymentDataFingerprint).toBe(original.paymentDataFingerprint);
    expect(paymentBcsLiveSource(selected, true, false)).toMatchObject({ date: "2026-12-09", data: { peopleBySlot: { "crew:0": { fullName: "УМОВНИЙ Приклад" } } } });
    expect(selected.paymentLiveData).toBe(original.paymentLiveData);
    expect(original.paymentDataDate).toBe("2026-12-08");
    expect(rebindPaymentBcsDate(selected, "2026-12-09")).toBe(selected);
    const afterCrash = restoredPaymentBcsBinding(partial, "2026-12-08", "2026-12-09", original.paymentDataFingerprint);
    expect(paymentBcsLiveSource(rebindPaymentBcsDate(afterCrash, "2026-12-10"), true, false)).toBeUndefined();
  });
  it("commits inline metadata on the selected day and reopens without losing all BCS statuses", () => {
    const data = source(); const original = confirmedPaymentBcsBinding(data, "2026-12-08");
    const completed = updateEditorPerson(data, "crew", 0, { note: "Завершена примітка" });
    const pending = applyPaymentBcsEdit(original, data, completed, "2026-12-09", false);
    const committed = commitPaymentBcsMetadata(pending, completed, "2026-12-09");
    expect(committed.paymentDataDate).toBe("2026-12-09");
    expect(committed.paymentDataFingerprint).toBe(paymentBcsFingerprint(completed));
    expect(restoredPaymentBcsBinding(completed, committed.paymentDataDate, "2026-12-09", committed.paymentDataFingerprint).paymentMetadataPending).toBe(false);
    expect(paymentBcsLiveSource(confirmedPaymentBcsBinding(completed, "2026-12-09"), true, false)?.data.peopleBySlot["crew:0"].note).toBe("Завершена примітка");
  });
  it("retains future-day gating after restoring or navigating a future BCS", () => {
    const data = updateEditorPerson(source(), "crew", 0, { location: "ВІДП" });
    for (const binding of [restoredPaymentBcsBinding(data, "2026-12-09", "2026-12-10", paymentBcsFingerprint(data)), rebindPaymentBcsDate(confirmedPaymentBcsBinding(data, "2026-12-09"), "2026-12-10")]) {
      const live = paymentBcsLiveSource(binding, true, false)!;
      expect(live.date).toBe("2026-12-10");
      expect(() => snapshotBcsPayments(live.date, live.data, "live", new Date("2026-12-09T10:00:00Z"))).toThrow("Майбутній БЧС");
    }
  });
});
