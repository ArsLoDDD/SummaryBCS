import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createPbdReferenceDraft, pbdReferenceEditRequest, PbdReferenceFields } from "./PbdReferenceDialog";
import { normalizeEditorData } from "./bcsEditorData";
import { crewFlightData } from "./flightPlan";
import { createBlock } from "./structure";
import { editPbdReferenceData } from "./pbdReferences";
import type { SharedEditorBridge } from "./editorShared";

function source(): SharedEditorBridge {
  const crew = { ...createBlock("crew"), id: "crew", name: "ПОМІДОР", uavName: "УМОВНИЙ БпАК" };
  const data = normalizeEditorData([crew], {}, [{ id: "position", name: "УМОВНА ПОЗИЦІЯ", workSector: "СМУГА", bro: "БРО", inBro: true, broUnit: "ПІДРОЗДІЛ БРО", interactionUnit: "ВЗАЄМОДІЯ" }], { crew: "position" });
  const flightPlanByBlock = { crew: crewFlightData({ boardNumber: "0001", task: "Розвідка противника та місцевості", areaPoints: ["Умовний район"] }) };
  return { unitName: "РОТА", reportDate: "2026-12-08", data, flightPlanByBlock, ready: true, blocked: false, busy: false, commanderByBlock: {}, setUnitName: () => undefined, setReportDate: () => undefined, editPbdReferences: (request) => editPbdReferenceData(data, flightPlanByBlock, request) };
}

describe("PBD inline reference editor", () => {
  it("provides editable canonical fields and shared custom controls instead of a Data-page jump", () => {
    const current = source(); const draft = createPbdReferenceDraft(current, { crewId: "crew" });
    const before = structuredClone(draft);
    const markup = renderToStaticMarkup(createElement(PbdReferenceFields, { value: draft, crew: true, onChange: () => undefined }));
    for (const label of ["Назва екіпажу в реквізитах ПБД", "Функціональний тип БпЛА в реквізитах ПБД", "Основний БпАК в реквізитах ПБД", "Завдання в реквізитах ПБД", "Координати позиції MGRS", "Підрозділ БРО позиції", "Серійний номер основного БпАК"]) expect(markup).toContain(`aria-label="${label}"`);
    expect(markup).toContain("Додати БпАК"); expect(markup).not.toContain("readonly"); expect(markup).not.toContain("<select"); expect(markup).not.toContain("Редагувати у Даних");
    expect(draft).toEqual(before);
  });

  it("initializes a new position and sector without requiring any catalogue entry", () => {
    const current = { ...source(), data: normalizeEditorData([], {}) };
    const draft = createPbdReferenceDraft(current, { sector: "НОВА СМУГА" });
    expect(draft.position).toMatchObject({ workSector: "НОВА СМУГА", name: "" });
    draft.position.name = "НОВА ПОЗИЦІЯ";
    const request = pbdReferenceEditRequest(current, draft);
    expect(request.createPosition).toBe(true);
    const result = editPbdReferenceData(current.data, current.flightPlanByBlock, request);
    expect(result.data.positions).toMatchObject([{ name: "НОВА ПОЗИЦІЯ", workSector: "НОВА СМУГА" }]);
  });

  it("captures the source baseline rather than accepting external changes while a dialog is open", () => {
    const baseline = source(); const draft = createPbdReferenceDraft(baseline, { crewId: "crew" });
    draft.crew.name = "НАШЕ РЕДАГУВАННЯ";
    const changed = { ...baseline.data, blocks: baseline.data.blocks.map((block) => ({ ...block, name: "ІНШЕ РЕДАГУВАННЯ" })) };
    expect(() => editPbdReferenceData(changed, baseline.flightPlanByBlock, pbdReferenceEditRequest(baseline, draft, "crew"))).toThrow("вже змінилися");
    expect(baseline.data.blocks[0].name).toBe("ПОМІДОР");
  });

  it("keeps literal multi-aircraft names, serials and mutable draft arrays separate from canonical data", () => {
    const current = source(); current.flightPlanByBlock!.crew.aircraft = [{ id: "night", name: "УМОВНИЙ (ніч)", serialNumbers: ["0001", "0002"] }, { id: "day", name: "УМОВНИЙ (день)", serialNumbers: ["0003"] }];
    const before = structuredClone({ data: current.data, flights: current.flightPlanByBlock });
    const draft = createPbdReferenceDraft(current, { crewId: "crew" });
    draft.flight.aircraft![0].serialNumbers.push("0004");
    const request = pbdReferenceEditRequest(current, draft, "crew");
    expect(request.flight!.aircraft).toMatchObject([{ name: "УМОВНИЙ (ніч)", serialNumbers: ["0001", "0002", "0004"] }, { name: "УМОВНИЙ (день)", serialNumbers: ["0003"] }]);
    expect({ data: current.data, flights: current.flightPlanByBlock }).toEqual(before);
  });
});
