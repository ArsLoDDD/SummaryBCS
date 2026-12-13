import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import PbdStructuredEditor, { PbdMembersEditor, PbdPeriodsEditor, mergePbdCrewReferences, refreshPbdReferenceSelection, linkPbdReferenceSelection } from "./PbdStructuredEditor";
import { createPbdWorkspace, type PbdParticipant } from "./pbdModel";
import { createPbdCrew, createPbdMember, createPbdPeriod, createPbdStrip, emptyPbdStructured } from "./pbdStructured";
import { normalizeEditorData } from "./bcsEditorData";
import { createBlock, emptyPerson, personKey } from "./structure";
import { pbdReferenceCrew, editPbdReferenceData, pbdReferenceRevision } from "./pbdReferences";
import type { SharedEditorBridge } from "./editorShared";

const person: PbdParticipant = { id: "temporary", fullName: "ПРИКЛАД Іван", rank: "солдат", position: "Оператор", callsign: "ТЕСТ", unitName: "Тимчасово прибулі" };
function data() {
  const crew = { ...createBlock("crew"), id: "crew", name: "ПОМІДОР", slots: 2, uavName: "КРИЛО", positionName: "ДЕРЕВО", workSector: "СЕКТОР А" };
  return normalizeEditorData([crew], {
    [personKey(crew.id, 0)]: { ...emptyPerson(crew.id), fullName: "ПРИКЛАД Іван", rank: "солдат" },
    [personKey(crew.id, 1)]: { ...emptyPerson(crew.id), fullName: "ТЕСТОВИЙ Петро", rank: "сержант" },
  }, [
    { id: "position", name: "ДЕРЕВО", bro: "БРО 1", workSector: "СЕКТОР А", mgrs: "ТЕСТОВІ КООРДИНАТИ", locality: "УМОВНИЙ ПУНКТ" },
    { id: "ksp", name: "КСП РОТИ", bro: "", workSector: "СЕКТОР А", isKsp: true },
  ], { crew: "position" });
}
function render() {
  const day = createPbdWorkspace("2026-12-08").days["2026-12-08"];
  day.structured = { ...emptyPbdStructured(), catalogVersion: 1, strips: [{ ...createPbdStrip(), name: "СЕКТОР А", sourceSector: "СЕКТОР А" }] };
  const source = data(); const before = structuredClone(source);
  const markup = renderToStaticMarkup(createElement(PbdStructuredEditor, { day, data: source, participants: [person], disabled: false, onChange: () => undefined, onValue: () => undefined }));
  expect(source).toEqual(before);
  return markup;
}
describe("PBD catalogue constructor UI", () => {
  it("fills missing new BRO facts but never replaces the captured duty or unit identities", () => {
    const current = { ...createPbdCrew("РОТА"), inBro: true, broScope: "broStrip" as const, broUnit: "ІСТОРИЧНИЙ БРО", responsibilityUnit: "", interactionUnit: "ІСТОРИЧНИЙ ПІДРОЗДІЛ", dutyTask: "propertyGuard" as const, task: "Історичне завдання" };
    const canonical = { ...createPbdCrew("РОТА"), inBro: false, broScope: "bro" as const, broUnit: "НОВИЙ БРО", responsibilityUnit: "ДОПОВНЕНА СМУГА", interactionUnit: "НОВИЙ ПІДРОЗДІЛ", dutyTask: "recon" as const, task: "Розвідка" };
    const before = structuredClone(current);
    const merged = mergePbdCrewReferences(current, canonical);
    expect(merged).toMatchObject({ inBro: true, broScope: "broStrip", broUnit: "ІСТОРИЧНИЙ БРО", responsibilityUnit: "ДОПОВНЕНА СМУГА", interactionUnit: "ІСТОРИЧНИЙ ПІДРОЗДІЛ", dutyTask: "propertyGuard", task: "Історичне завдання" });
    expect(current).toEqual(before);
    const legacy = { ...createPbdCrew("РОТА"), inBro: true, task: "Наявне завдання" };
    const kept = mergePbdCrewReferences(legacy, canonical);
    expect(kept).not.toHaveProperty("broScope");
    expect(kept).not.toHaveProperty("broUnit");
    expect(kept).not.toHaveProperty("dutyTask");
  });
  it("chooses known sectors, positions and crews from shared custom dropdowns", () => {
    const markup = render();
    for (const label of ["Додати смугу", "Додати позицію · смуга 1", "Додати екіпаж · смуга 1"]) expect(markup).toContain('aria-label="' + label + '"');
    expect(markup).not.toContain("Редагувати у Даних");
    expect(markup).toContain("Управління боєм");
    expect(markup).toContain("Охорона КСП");
    expect(markup).not.toContain("Екіпаж вручну");
    expect(markup).not.toContain("Джерело тексту");
    expect(markup).not.toContain("Власний текст");
    expect(markup).not.toContain("<textarea");
    expect(markup).not.toContain('aria-label="Назва смуги');
    expect(markup).not.toContain('aria-label="Назва позиції');
    expect(markup).not.toContain("<select");
  });
  it("keeps creation enabled with an empty but loaded canonical catalogue and blocks unreadable data", () => {
    const day = createPbdWorkspace("2026-12-08").days["2026-12-08"];
    const empty = normalizeEditorData([], {});
    const source: SharedEditorBridge = { data: empty, unitName: "РОТА", reportDate: day.date, ready: true, blocked: false, busy: false, commanderByBlock: {}, setUnitName: () => undefined, setReportDate: () => undefined, editPbdReferences: (request) => editPbdReferenceData(empty, undefined, request) };
    const props = { day, data: empty, participants: [], disabled: false, onChange: () => undefined, onValue: () => undefined };
    const markup = renderToStaticMarkup(createElement(PbdStructuredEditor, { ...props, source }));
    const trigger = markup.match(/<button[^>]*aria-label="Додати смугу"[^>]*>/u)?.[0];
    expect(trigger).toBeTruthy(); expect(trigger).not.toContain("disabled");
    const blocked = renderToStaticMarkup(createElement(PbdStructuredEditor, { ...props, source: { ...source, blocked: true } }));
    expect(blocked.match(/<button[^>]*aria-label="Додати смугу"[^>]*>/u)?.[0]).toContain("disabled");
    expect(blocked).toContain("не вдалося відкрити");
  });
  it("refreshes explicitly edited crew references without changing participants, periods, flights or other reports", () => {
    const originalData = data();
    const captured = pbdReferenceCrew(originalData, undefined, "crew", "2026-12-08", "РОТА")!;
    captured.members[0].included = false; captured.members[1].periods[0].startTime = "21:00";
    captured.flightState = "recorded"; captured.flights = [{ id: "actual-flight", date: "2026-12-08", time: "09:00" }]; captured.dutyTask = "propertyGuard";
    const structured = { ...emptyPbdStructured(), strips: [{ ...createPbdStrip(), name: "СЕКТОР А", crews: [captured] }] };
    const oldReport = structuredClone(structured); const before = structuredClone({ originalData, structured, oldReport });
    const position = originalData.positions.find((item) => item.id === "position")!;
    const result = editPbdReferenceData(originalData, undefined, { expected: pbdReferenceRevision(originalData, undefined, "crew", position.id), crewId: "crew", position: { ...position, name: "НОВА ПОЗИЦІЯ", mgrs: "НОВІ КООРДИНАТИ" }, crew: { name: "НОВИЙ ЕКІПАЖ" }, flight: { aircraft: [{ id: "aircraft", name: "НОВИЙ БпАК", serialNumbers: ["000-NEW"] }] } });
    const refreshed = refreshPbdReferenceSelection(structured, { kind: "crew", stripId: structured.strips[0].id, reportCrewId: captured.id, crewId: "crew", positionId: position.id }, result, "2026-12-08", "РОТА");
    const updated = refreshed.strips[0].crews[0];
    expect(updated).toMatchObject({ id: captured.id, crewName: "НОВИЙ ЕКІПАЖ", positionName: "НОВА ПОЗИЦІЯ", mgrs: "НОВІ КООРДИНАТИ", flightState: "recorded", dutyTask: "propertyGuard" });
    expect(updated.members).toBe(captured.members); expect(updated.flights).toBe(captured.flights);
    expect(updated.uavs).toMatchObject([{ name: "НОВИЙ БпАК", serialNumber: "000-NEW" }]);
    expect({ originalData, structured, oldReport }).toEqual(before);
  });
  it("explicitly links old crew snapshots without guessing or overwriting their historical facts", () => {
    const canonical = data();
    const captured = { ...createPbdCrew("ІСТОРИЧНА РОТА"), crewName: "ІСТОРИЧНИЙ ЕКІПАЖ", positionName: "ІСТОРИЧНА ПОЗИЦІЯ", members: [createPbdMember(person, "2026-12-08")], flights: [{ id: "flight", date: "2026-12-08", time: "10:00" }], flightState: "recorded" as const };
    const structured = { ...emptyPbdStructured(), strips: [{ ...createPbdStrip(), name: "СЕКТОР А", crews: [captured] }] };
    const before = structuredClone(structured);
    const linked = linkPbdReferenceSelection(structured, { kind: "crew", stripId: structured.strips[0].id, reportId: captured.id, sourceId: "crew" }, canonical);
    expect(linked.strips[0].crews[0]).toMatchObject({ sourceCrewId: "crew", sourcePositionId: "position", crewName: captured.crewName, positionName: captured.positionName, unitName: captured.unitName });
    expect(linked.strips[0].crews[0].members).toBe(captured.members); expect(linked.strips[0].crews[0].flights).toBe(captured.flights);
    expect(structured).toEqual(before);
    expect(() => linkPbdReferenceSelection(structured, { kind: "crew", stripId: structured.strips[0].id, reportId: captured.id, sourceId: "missing" }, canonical)).toThrow("недоступний");
  });
  it("keeps pre-existing freehand facts read-only with explicit replacement, never clears them on render", () => {
    const day = createPbdWorkspace("2026-12-08").days["2026-12-08"];
    day.values.positions = "ПОПЕРЕДНІЙ ЗБЕРЕЖЕНИЙ ТЕКСТ";
    day.values.guard_duties = "ПОПЕРЕДНЯ ОХОРОНА";
    const before = structuredClone(day);
    const markup = renderToStaticMarkup(createElement(PbdStructuredEditor, { day, data: null, participants: [], disabled: false, onChange: () => undefined, onValue: () => undefined }));
    expect(markup).toContain(day.values.positions);
    expect(markup).toContain(day.values.guard_duties);
    expect(markup).toContain("Замінити конструктором");
    expect(markup).toContain("Довідники недоступні");
    expect(markup).not.toContain("<textarea");
    expect(markup).not.toContain("Джерело тексту");
    expect(day).toEqual(before);
  });
  it("keeps actual members present while excluding only their submission for this report", () => {
    const included = createPbdMember(person, "2026-12-08");
    const excluded = { ...createPbdMember({ ...person, id: "other", fullName: "ТЕСТОВИЙ Петро" }, "2026-12-08"), included: false };
    const members = [included, excluded]; const before = structuredClone(members);
    const markup = renderToStaticMarkup(createElement(PbdMembersEditor, { members, participants: [], date: "2026-12-08", disabled: false, onChange: () => undefined, reportOnly: true }));
    expect(markup).toContain("Фактичний склад · до ПБД 1 із 2");
    expect(markup).toContain("Періоди участі");
    expect(markup).toContain("з 18:01 год 07.12.2026 по 18:00 год 08.12.2026");
    expect(markup).toContain('aria-label="Подавати в ПБД · ПРИКЛАД Іван"');
    expect(markup).toContain('aria-label="Подавати в ПБД · ТЕСТОВИЙ Петро"');
    expect(markup).toContain("is-excluded");
    expect(markup).toContain("Виключення з ПБД не видаляє людину");
    expect(markup).not.toContain("Прибрати учасника");
    expect(markup).not.toContain("Додати учасника");
    expect(members).toEqual(before);
  });
  it("retains the participant picker and roles for independent work events", () => {
    const member = { ...createPbdMember(person, "2026-12-08"), role: "guard" as const };
    const markup = renderToStaticMarkup(createElement(PbdMembersEditor, { members: [member], participants: [], date: "2026-12-08", disabled: false, onChange: () => undefined, roles: true }));
    expect(markup).toContain(person.fullName);
    expect(markup).toContain(person.unitName);
    expect(markup).toContain("ТЕСТ");
    expect(markup).toContain("Охорона та оборона групи");
    expect(markup).toContain("Прибрати учасника ПРИКЛАД Іван");
    expect(markup).toContain("Немає доступних людей");
  });
  it("fills only missing reference facts and never replaces member choices, periods or flight evidence", () => {
    const original = pbdReferenceCrew(data(), undefined, "crew", "2026-12-08", "1 РОТА")!;
    original.members[0].included = false;
    original.flightState = "recorded"; original.flights = [{ id: "flight", date: "2026-12-08", time: "09:20" }];
    original.crewName = "ІСТОРИЧНА НАЗВА"; original.mgrs = ""; original.task = "";
    const canonical = { ...createPbdCrew("ІНША РОТА"), crewName: "ПЕРЕЙМЕНОВАНИЙ", mgrs: "НОВІ КООРДИНАТИ", task: "Розвідка", taskArea: "РАЙОН" };
    const before = structuredClone(original);
    const merged = mergePbdCrewReferences(original, canonical);
    expect(merged.crewName).toBe("ІСТОРИЧНА НАЗВА");
    expect(merged.unitName).toBe("1 РОТА");
    expect(merged.mgrs).toBe("НОВІ КООРДИНАТИ");
    expect(merged.task).toBe("Розвідка");
    expect(merged.taskArea).toBe("РАЙОН");
    expect(merged.members).toBe(original.members);
    expect(merged.flights).toBe(original.flights);
    expect(merged.members[0].included).toBe(false);
    expect(original).toEqual(before);
  });
  it("never attaches a replacement aircraft's serial number to an old named aircraft", () => {
    const original = { ...createPbdCrew(), uavs: [{ id: "old", name: "СТАРИЙ БпАК", serialNumber: "" }] };
    const replacement = { ...createPbdCrew(), uavs: [{ id: "new", name: "ІНШИЙ БпАК", serialNumber: "NEW-SERIAL" }] };
    expect(mergePbdCrewReferences(original, replacement).uavs[0].serialNumber).toBe("");
    expect(mergePbdCrewReferences(original, { ...replacement, uavs: [{ id: "new", name: "СТАРИЙ БпАК", serialNumber: "KNOWN-SERIAL" }] }).uavs[0].serialNumber).toBe("KNOWN-SERIAL");
    expect(mergePbdCrewReferences({ ...original, uavs: [{ id: "draft", name: "", serialNumber: "" }] }, replacement).uavs[0]).toMatchObject({ name: "ІНШИЙ БпАК", serialNumber: "NEW-SERIAL" });
  });
  it("provides actual participation dates and times separately from readonly references", () => {
    const period = createPbdPeriod("2026-12-08");
    const markup = renderToStaticMarkup(createElement(PbdPeriodsEditor, { periods: [period], date: "2026-12-08", disabled: true, label: "ТЕСТ-КСП", onChange: () => undefined }));
    for (const label of ["З дати", "З часу", "До дати", "До часу", "Прибрати період 1", "Період участі"]) expect(markup).toContain(label);
    expect(markup).toContain('value="2026-12-07"');
    expect(markup).toContain('value="18:01"');
    expect(markup).toContain('value="18:00"');
    expect(markup).toContain("disabled");
    expect(markup).not.toContain("<select");
  });
});
