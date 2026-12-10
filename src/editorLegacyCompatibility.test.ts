import { describe, expect, it } from "vitest";
import editorConfig from "../src-tauri/tauri.editor.conf.json";
import summaryConfig from "../src-tauri/tauri.conf.json";
import { restoreWorkspaceDraft, type RestoredWorkspace } from "./bcsWorkspaceDraft";
import { editorPersonnelRows } from "./bcsEditorData";
import { parseEditorDataBundle, restoreEditorDataBundle } from "./editorDataTransfer";
import { flightAircraftText, flightAreaText, flightRouteText } from "./flightPlan";

// Persisted shape from 7812987 (the first editor, package 0.1.0), not a
// fixture built by today's factories. New optional fields did not exist yet.
function originalEditorDraft() {
  return {
    version: 1, unitName: "УМОВНА РОТА", reportDate: "2026-10-10",
    structureType: "company", authorizedStrength: 20,
    blocks: [
      { id: "old-management", kind: "companyManagement", name: "Управління роти",
        positionName: "", slots: 1, status: "", uavType: "", bro: "", workSector: "", uavName: "", crewActual: 0 },
      { id: "old-crew", kind: "crew", name: "УМОВНИЙ ДРІЗД", positionName: "УМОВНА ПОЗИЦІЯ",
        slots: 2, status: "Працюючий", uavType: "Літаковий Розвідувальний",
        bro: "УМОВНЕ БРО", workSector: "УМОВНИЙ СЕКТОР", uavName: "УМОВНИЙ БпАК", crewActual: 2 },
    ],
    peopleBySlot: {
      "old-management:0": { blockId: "old-management", position: "Командир роти", rank: "капітан",
        fullName: "УМОВНИЙ Андрій Тестович", duties: "Управління", location: "ПУ", note: "Стара примітка\nДругий рядок" },
      "old-crew:0": { blockId: "old-crew", position: "Командир екіпажу", rank: "сержант",
        fullName: "УМОВНИЙ Богдан Тестович", duties: "Оператор", location: "БЗ", note: "" },
      "old-crew:1": { blockId: "old-crew", position: "Оператор", rank: "матрос",
        fullName: "УМОВНИЙ Віктор Тестович", duties: "Забезпечення", location: "ВІДП", note: "Історичне звання поза списком" },
    },
  };
}

function requireRestored(raw: unknown): RestoredWorkspace {
  const restored = restoreWorkspaceDraft(JSON.parse(JSON.stringify(raw)));
  expect(restored).not.toBeNull();
  return restored!;
}

describe("installed editor legacy data compatibility", () => {
  it("keeps the original profile identity when the visible application name or version changes", () => {
    // Tauri resolves app_data_dir from identifier, not productName, installer
    // directory or version. The original 7812987 config used these same values.
    expect(editorConfig.identifier).toBe("ua.summarybcs.editor");
    expect(editorConfig.mainBinaryName).toBe("BCSEditor");
    expect(summaryConfig.identifier).not.toBe(editorConfig.identifier);
    expect(editorConfig.build.beforeBuildCommand).toBe("npm run build:editor");
    const restored = requireRestored(originalEditorDraft());
    expect(requireRestored(restored.draft)).toEqual(restored);
  });

  it("opens the original table-only draft and retains people, old ranks and migrated position links after save/reopen", () => {
    const original = originalEditorDraft();
    const restored = requireRestored(original);
    expect(editorPersonnelRows(restored.data).map(({ key }) => key).sort()).toEqual(Object.keys(original.peopleBySlot).sort());
    expect(restored.data.peopleBySlot).toEqual(original.peopleBySlot);
    expect(restored.data.peopleBySlot["old-crew:1"].rank).toBe("матрос");
    const positionId = restored.data.positionByBlock["old-crew"];
    expect(positionId).toBeTruthy();
    expect(restored.data.positions.find(({ id }) => id === positionId)).toMatchObject({
      name: "УМОВНА ПОЗИЦІЯ", bro: "УМОВНЕ БРО", workSector: "УМОВНИЙ СЕКТОР",
    });
    expect(restored.draft.commanderByBlock).toEqual({});
    expect(restored.draft.flightPlanByBlock).toEqual({});
    expect(requireRestored(restored.draft)).toEqual(restored);
    // Old versions never collected callsigns: restore must not invent one.
    expect(restored.data.peopleBySlot["old-crew:0"].callsign).toBeUndefined();
  });

  it("retains the 0.1.4 single-aircraft fields, callsigns, selected commander and explicit position IDs", () => {
    // Schema from 742f11b. aircraft[], BRO flags and payroll metadata were not
    // required; old single-aircraft values must survive their introduction.
    const raw = {
      ...originalEditorDraft(),
      positions: [
        { id: "saved-position", name: "УМОВНА ПОЗИЦІЯ", bro: "УМОВНЕ БРО", workSector: "УМОВНИЙ СЕКТОР" },
        { id: "unused-reserve", name: "УМОВНИЙ РЕЗЕРВ", bro: "", workSector: "" },
      ],
      positionByBlock: { "old-crew": "saved-position" },
      commanderByBlock: { "old-crew": "old-crew:0" },
      flightPlanByBlock: { "old-crew": {
        included: true, boardNumber: "TEST-001", responsibility: "УМОВНИЙ СЕКТОР",
        weather: "Історичний погодний текст", route: "УМОВНА А; УМОВНА Б", altitudeFrom: "100", altitudeTo: "200",
        area: "УМОВНА В", task: "Розвідка противника та місцевості", support: "УМОВНА ТЕХНІКА",
        startTime: "06:00", endTime: "18:00",
      } },
    };
    const contacts = { ...raw.peopleBySlot["old-crew:0"], callsign: "УМОВНИЙ", phone: "+380000000000" };
    raw.peopleBySlot["old-crew:0"] = contacts;
    const restored = requireRestored(raw);
    expect(restored.data.peopleBySlot["old-crew:0"]).toEqual(contacts);
    expect(restored.data.positions).toEqual(raw.positions);
    expect(restored.data.positionByBlock).toEqual(raw.positionByBlock);
    expect(restored.draft.commanderByBlock).toEqual(raw.commanderByBlock);
    const flight = restored.draft.flightPlanByBlock!["old-crew"];
    expect(flight).toMatchObject(raw.flightPlanByBlock["old-crew"]);
    expect(flight.aircraft).toBeUndefined();
    expect(flightAircraftText(flight, "УМОВНИЙ БПАК")).toBe("УМОВНИЙ БПАК TEST-001");
    expect(flightRouteText(flight)).toBe("УМОВНА А, УМОВНА Б");
    expect(flightAreaText(flight)).toBe("УМОВНА В");
    expect(requireRestored(restored.draft)).toEqual(restored);
  });

  it("does not require the current application version or newly added optional sections in an old portable package", () => {
    const imported = restoreEditorDataBundle({
      format: "summary-bcs-editor-data", version: 1, appVersion: "0.1.12", createdAt: "2026-12-09T08:00:00.000Z",
      workspaces: { editor: originalEditorDraft(), "pbd-editor": null, "payments-editor": null, "crew-register-editor": null },
    });
    expect(imported.appVersion).toBe("0.1.12");
    expect(imported.workspaces.editor.peopleBySlot).toEqual(originalEditorDraft().peopleBySlot);
    expect(parseEditorDataBundle(JSON.stringify(imported))).toEqual(imported);
  });
});
