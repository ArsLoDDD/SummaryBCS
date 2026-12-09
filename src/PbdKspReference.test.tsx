import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import PbdKspReference, { snapshotPbdKsp, refreshPbdKspReferences } from "./PbdKspReference";
import { createPbdWorkspace } from "./pbdModel";
import type { SharedEditorBridge } from "./editorShared";
import { editPbdReferenceData } from "./pbdReferences";
import { createPbdDuty, createPbdTypedEvent, emptyPbdStructured } from "./pbdStructured";

const ksp = { id: "ksp", name: "КСП ТЕСТ", bro: "БРО", workSector: "СЕКТОР", mgrs: "00X AA 00000 00000", locality: "УМОВНИЙ НП", outskirts: "центральна частина", isKsp: true };
function source(): SharedEditorBridge {
  return { unitName: "Рота", reportDate: "2026-12-09", data: { blocks: [], peopleBySlot: {}, positions: [ksp], positionByBlock: {} }, ready: true, blocked: false, busy: false, commanderByBlock: {}, setUnitName: () => undefined, setReportDate: () => undefined };
}
describe("canonical KSP metadata", () => {
  it("uses a position selector and read-only known facts, not editable KSP text inputs", () => {
    const initial = createPbdWorkspace("2026-12-09").days["2026-12-09"];
    const day = snapshotPbdKsp(initial, ksp);
    const markup = renderToStaticMarkup(createElement(PbdKspReference, { day, source: source(), disabled: false, onChange: () => undefined, onOpenData: () => undefined }));
    expect(markup).toContain('aria-label="КСП підрозділу з Даних"');
    expect(markup).toContain(ksp.mgrs);
    expect(markup).toContain("В БРО");
    expect(markup).toContain("Редагувати реквізити"); expect(markup).toContain("Додати КСП");
    expect(markup).not.toContain("Відкрити картки"); expect(markup).not.toContain("Редагувати у Даних");
    expect(markup).not.toContain("<input");
    expect(markup).not.toContain("<textarea");
  });
  it("allows creating KSP with a loaded empty catalogue and keeps unreadable data guarded", () => {
    const current = source(); current.data = { ...current.data, positions: [] };
    current.editPbdReferences = (request) => editPbdReferenceData(current.data, undefined, request);
    const day = createPbdWorkspace("2026-12-09").days["2026-12-09"];
    const markup = renderToStaticMarkup(createElement(PbdKspReference, { day, source: current, disabled: false, onChange: () => undefined }));
    expect(markup).toContain('class="crew-button">Додати КСП</button>');
    expect(markup).toContain("Додайте його тут");
    const blocked = renderToStaticMarkup(createElement(PbdKspReference, { day, source: { ...current, blocked: true }, disabled: false, onChange: () => undefined }));
    expect(blocked).toContain('disabled="">Додати КСП</button>'); expect(blocked).toContain("ще недоступні");
  });
  it("refreshes only matching current-day KSP contexts while retaining people, periods and other days", () => {
    const day = createPbdWorkspace("2026-12-09").days["2026-12-09"];
    const duty = createPbdDuty("guard", day.date, {}); duty.sourcePositionId = ksp.id; duty.kspName = "СТАРИЙ КСП";
    const event = createPbdTypedEvent("kspGuard", day.date, {}); event.sourcePositionId = ksp.id; event.positionName = "СТАРИЙ КСП";
    day.structured = { ...emptyPbdStructured(), duties: [duty, { ...duty, id: "other", sourcePositionId: "other-ksp" }], events: [event] };
    const previousDay = structuredClone(day); const before = structuredClone(day);
    const next = refreshPbdKspReferences(day, { ...ksp, name: "НОВИЙ КСП", mgrs: "НОВІ КООРДИНАТИ", inBro: false });
    expect(next.values.ksp_name).toBe("НОВИЙ КСП");
    expect(next.structured!.duties[0]).toMatchObject({ kspName: "НОВИЙ КСП", mgrs: "НОВІ КООРДИНАТИ", inBro: false });
    expect(next.structured!.duties[0].periods).toBe(duty.periods);
    expect(next.structured!.duties[1]).toBe(day.structured.duties[1]);
    expect(next.structured!.events[0]).toMatchObject({ positionName: "НОВИЙ КСП", inBro: false });
    expect(day).toEqual(before); expect(previousDay).toEqual(before);
  });
  it("copies KSP facts into this day only and keeps unavailable old snapshots readable", () => {
    const initial = createPbdWorkspace("2026-12-09").days["2026-12-09"];
    initial.values.ksp_name = "Попередня назва";
    const before = structuredClone(initial);
    const day = snapshotPbdKsp(initial, ksp);
    expect(day.kspPositionId).toBe("ksp");
    expect(day.values.ksp_name).toBe(ksp.name);
    expect(day.values.ksp_mgrs).toBe(ksp.mgrs);
    expect(initial).toEqual(before);
    const markup = renderToStaticMarkup(createElement(PbdKspReference, { day, source: { ...source(), blocked: true }, disabled: false, onChange: () => undefined, onOpenData: () => undefined }));
    expect(markup).toContain(ksp.mgrs);
    expect(markup).not.toContain("<input");
    expect(() => snapshotPbdKsp(initial, { ...ksp, isKsp: false })).toThrow();
  });
});
