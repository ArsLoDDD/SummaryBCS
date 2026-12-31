import { expect, it } from "vitest";
import { createEditorResetBundle, parseEditorDataImport, serializeEditorDataBundle } from "./editorDataTransfer";
import { createBattalionChild, emptyPerson } from "./structure";
import { createPbdEvent, createPbdWorkspace } from "./pbdModel";
import { crewFlightData } from "./flightPlan";
import { unitDataBundle } from "./unitDataBundle";

it("reopens a disabled company as a standalone roster without sibling records or mixed events", () => {
  const bundle = createEditorResetBundle("battalion");
  const editor = bundle.workspaces.editor;
  const date = editor.reportDate;
  const pbd = createPbdWorkspace(date, "OUTSIDE");
  bundle.workspaces["pbd-editor"] = pbd;
  editor.blocks = [];
  for (const [unit, id] of [["company1", "own"], ["company2", "OUTSIDE"]]) {
    editor.blocks.push({ ...createBattalionChild(unit, "crew"), id, slots: 2, battalionDisabled: true });
    editor.peopleBySlot[`${id}:0`] = { ...emptyPerson(id), fullName: id, callsign: id, phone: "123", housingLocation: id };
    editor.positions!.push({ id, name: id, workSector: id, bro: id });
    editor.positionByBlock![id] = id;
    editor.commanderByBlock![id] = `${id}:0`;
    editor.flightPlanByBlock![id] = crewFlightData({ vehiclePlate: id });
    pbd.days[date].events.push({ ...createPbdEvent(date), text: id, participants: [{ id: `${id}:0|${id}`, fullName: id, position: "", rank: "", callsign: "", unitName: id }] });
  }
  editor.housingLocations = ["own", "OUTSIDE"];
  editor.crewBcsDays = { [date]: { notes: { own: "keep", OUTSIDE: "OUTSIDE" }, rotations: [{ first: "own", second: "OUTSIDE", time: "12:00" }] } };
  pbd.days[date].events.push({ ...createPbdEvent(date), text: "OUTSIDE", participants: pbd.days[date].events.flatMap(e => e.participants) });
  const raw = parseEditorDataImport(serializeEditorDataBundle(bundle));
  const original = structuredClone(raw);
  const payload = serializeEditorDataBundle(unitDataBundle(raw, "company1"));
  expect(raw).toEqual(original);
  expect(payload).not.toContain("OUTSIDE");
  const saved = parseEditorDataImport(payload).workspaces;
  expect(saved.editor).toMatchObject({ structureType: "company", unitName: "1 РУБАК", commanderByBlock: { own: "own:0" },
    peopleBySlot: { "own:0": { phone: "123", callsign: "own" } }, positions: [{ id: "own" }], housingLocations: ["own"],
    flightPlanByBlock: { own: { vehiclePlate: "own" } }, crewBcsDays: { [date]: { notes: { own: "keep" }, rotations: [] } } });
  expect(saved["pbd-editor"]?.days[date].events.map(e => e.text)).toEqual(["own"]);
  expect(() => unitDataBundle(raw, "unknown")).toThrow();
  expect(() => unitDataBundle({ ...raw, workspaces: saved }, "company1")).toThrow();
});
