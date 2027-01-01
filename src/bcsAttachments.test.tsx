import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import BcsDataPanel from "./BcsDataPanel";
import { arrangeLegacyAttachments, attachmentLabel, registeredAttachment, saveAttachment, tidyAttachmentBlocks, transferRosterCard } from "./bcsAttachments";
import { assignEditorPerson, editorPersonnelRows, normalizeEditorData, updateEditorBlock, type BcsEditorData } from "./bcsEditorData";
import { buildBcsSheetSummary } from "./bcsSummary";
import { restoreWorkspaceDraft } from "./bcsWorkspaceDraft";
import { projectSharedCrewDocument } from "./editorShared";
import { bcsPaymentPeople } from "./paymentSources";
import { createPaymentsWorkspace, syncPaymentPeople } from "./paymentsModel";
import { pbdParticipants } from "./pbdModel";
import { createBattalionChild, createBlock, emptyPerson, peopleForExport, type PersonInput } from "./structure";

const crew = { ...createBlock("crew"), id: "c", name: "ТЕСТ" };
const management = { ...createBlock("companyManagement"), id: "m" };
const card: PersonInput = { ...emptyPerson(""), fullName: "ПРИКЛАД Іван", rank: "солдат",
  position: "водій", location: "ПУ", note: "Окрема примітка", attachedFrom: "Рота А", callsign: "Приклад",
  phone: "001", housingLocation: "Будинок", staffSince: "2026-11-02" };
const empty = () => normalizeEditorData([management, crew], {}, [], {}, ["Будинок"]);
const entries = (data: BcsEditorData) => editorPersonnelRows(data).filter(registeredAttachment);
const day = "2027-01-01";
const unitName = "Рота Б";

describe("attachment registry", () => {
  it("keeps a single card across registration, official crew, return and regular service", () => {
    const added = saveAttachment(empty(), null, card, undefined);
    const [first] = entries(added);
    expect(first.block.kind).toBe("attached");
    expect(added.blocks.filter((b) => b.kind === "attached")).toHaveLength(1);
    const payments = createPaymentsWorkspace("2027-01", unitName, added).months["2027-01"];
    const next = tidyAttachmentBlocks(transferRosterCard(added, first, crew.id));
    expect(next.blocks.some((b) => b.kind === "attached")).toBe(false);
    expect(entries(next)).toHaveLength(1);
    const person = next.peopleBySlot["c:0"];
    expect(person).toEqual({ ...card, blockId: crew.id });
    expect(attachmentLabel(person)).toBe("Прикомандирований з Рота А");
    expect(peopleForExport(next.blocks, next.peopleBySlot).filter((p) => p.fullName)).toMatchObject([
      { blockId: crew.id, note: card.note, attachedFrom: card.attachedFrom },
    ]);
    const summary = buildBcsSheetSummary(5, next.blocks, next.peopleBySlot);
    expect(Object.fromEntries(summary.main)).toMatchObject({ "По списку": 0, "В наявності": 0, "Прикомандировані": 1 });
    expect(Object.fromEntries(summary.functional)["Екіпажів (ос-загально)"]).toBe(1);
    expect(Object.fromEntries(summary.locations)).toMatchObject({ "Загалом": 1, "ПУ": 1 });
    expect(projectSharedCrewDocument({ data: next, unitName, reportDate: day, commanderByBlock: {} }).rows[0].members).toContain(card.fullName);
    expect(pbdParticipants(next)).toMatchObject([{ category: "attached", unitName: crew.name }]);
    expect(bcsPaymentPeople(next)).toMatchObject([{ category: "attached", unitName: crew.name }]);
    expect(syncPaymentPeople(payments, next).people).toMatchObject([{ id: payments.people[0].id, category: "attached" }]);
    const restored = restoreWorkspaceDraft(JSON.parse(JSON.stringify({
      ...next, version: 1, unitName, reportDate: day, structureType: "company", authorizedStrength: 5,
    })))!;
    expect(entries(restored.data)[0].person).toEqual(person);
    const back = transferRosterCard(restored.data, entries(restored.data)[0], null);
    expect(entries(back)).toHaveLength(1);
    expect(entries(back)[0].block.kind).toBe("attached");
    expect(back.peopleBySlot["c:0"]).toBeUndefined();
    const row = entries(back)[0];
    const regular = tidyAttachmentBlocks(assignEditorPerson(back, { blockId: row.block.id, index: 0 }, "m",
      { ...row.person, attachedFrom: undefined }));
    expect(entries(regular)).toEqual([]);
    expect(regular.peopleBySlot["m:0"]).toEqual({ ...card, blockId: "m", attachedFrom: undefined });
    expect(attachmentLabel(regular.peopleBySlot["m:0"])).toBe("");
  });

  it("uses the receiving parent, fills vacancies and refuses duplicate names and mismatched crews", () => {
    const other = { ...createBattalionChild("company1", "attached"), id: "one" };
    const group = { ...createBattalionChild("company2", "attached"), id: "two", slots: 2 };
    const localCrew = { ...crew, battalionUnit: "company1" };
    const data = normalizeEditorData([other, group, localCrew], {});
    const first = saveAttachment(data, null, card, "company2");
    expect(first.peopleBySlot["two:0"].attachedFrom).toBe(card.attachedFrom);
    expect(() => saveAttachment(first, null, card, "company1")).toThrow(/уже є/);
    expect(() => saveAttachment(first, null, card, "company2", "c")).toThrow(/екіпаж/);
    expect(() => saveAttachment(first, null, { ...card, attachedFrom: " " }, "company1")).toThrow(/підрозділу/);
    const second = saveAttachment(first, null, { ...card, fullName: "ІНШИЙ Іван" }, "company2");
    expect(second.blocks).toEqual(data.blocks);
    expect(second.peopleBySlot["two:1"].fullName).toBe("ІНШИЙ Іван");
    const changed = saveAttachment(second, { blockId: "two", index: 0 }, card, "company1", "c");
    expect(entries(changed).map((row) => row.block.battalionUnit)).toEqual(["company1", "company2"]);
    expect(() => updateEditorBlock(changed, "c", { kind: "department" })).toThrow(/прикомандированих/);
    expect(() => transferRosterCard(changed, entries(changed)[0], "unknown")).toThrow();
    expect(second.peopleBySlot["two:0"].fullName).toBe(card.fullName);
  });

  it("migrates legacy origins without shifting other cards or recreating an assigned crew", () => {
    const data = normalizeEditorData([{ ...management, slots: 2 }, crew], {
      "m:0": { ...card, blockId: "m" }, "m:1": { ...emptyPerson("m"), fullName: "ІНШИЙ Іван" },
      "c:0": { ...card, blockId: "c", fullName: "ТЕСТ Петро" },
    });
    const next = arrangeLegacyAttachments(data);
    expect(next.peopleBySlot["m:0"]).toBeUndefined();
    expect(next.peopleBySlot["m:1"]).toBe(data.peopleBySlot["m:1"]);
    expect(next.peopleBySlot["c:0"]).toBe(data.peopleBySlot["c:0"]);
    expect(entries(next).map((row) => row.block.kind)).toEqual(["crew", "attached"]);
    expect(arrangeLegacyAttachments(next)).toBe(next);
    expect(data.peopleBySlot["m:0"].fullName).toBe(card.fullName);
  });

  it("lists existing attachments without an origin for correction and shows crew members exactly once", () => {
    const group = { ...createBlock("attached"), id: "a", slots: 3 };
    const data = normalizeEditorData([management, group, crew], {
      "a:1": { ...emptyPerson("a"), fullName: "ЗРАЗОК Ганна" },
      "c:0": { ...card, blockId: "c" },
    });
    const markup = renderToStaticMarkup(<BcsDataPanel activeTab="attachments" data={data} unitName={unitName}
      structureType="company" commanderByBlock={{}} summary={{ main: [], functional: [], locations: [] }}
      onChange={() => undefined} onAddBlock={() => undefined} onCommanderChange={() => undefined} onError={() => undefined} />);
    expect(markup).toContain("Не вказано звідки · 1");
    expect(markup).toContain("Усі · 2");
    expect(markup).toContain("Екіпаж «ТЕСТ»");
    expect(markup).toContain("Рота А");
    expect(markup).toContain("Рота Б");
    expect(markup.match(/class="bcs-attachment-name"/g)).toHaveLength(2);
  });
});
