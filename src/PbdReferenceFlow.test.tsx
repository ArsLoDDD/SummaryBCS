import { isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A controlled hook scheduler exercises the actual UI callbacks while letting
// source publication precede the parent report commit. No DOM dependency or
// production/browser storage is used by this integration test.
const scheduler = vi.hoisted(() => ({
  active: "", cursor: 0, effectCursor: 0,
  states: new Map<string, unknown[]>(), dependencies: new Map<string, (readonly unknown[] | undefined)[]>(),
  effects: [] as (() => unknown)[],
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState(initial: unknown) {
    const state = scheduler.states.get(scheduler.active) ?? []; scheduler.states.set(scheduler.active, state);
    const index = scheduler.cursor++;
    if (state.length <= index) state[index] = typeof initial === "function" ? initial() : initial;
    return [state[index], (next: unknown) => { state[index] = typeof next === "function" ? next(state[index]) : next; }];
  },
  useMemo: (create: () => unknown) => create(),
  useEffect(effect: () => unknown, dependencies?: readonly unknown[]) {
    const stored = scheduler.dependencies.get(scheduler.active) ?? []; scheduler.dependencies.set(scheduler.active, stored);
    const index = scheduler.effectCursor++; const previous = stored[index];
    if (!previous || !dependencies || previous.length !== dependencies.length || dependencies.some((value, at) => !Object.is(value, previous[at]))) scheduler.effects.push(effect);
    stored[index] = dependencies;
  },
}));

import PbdStructuredEditor from "./PbdStructuredEditor";
import PbdReferenceDialog, { PbdReferenceFields } from "./PbdReferenceDialog";
import { EditorDialog } from "./EditorDialog";
import CustomSelect from "./CustomSelect";
import { normalizeEditorData } from "./bcsEditorData";
import { createBlock, emptyPerson } from "./structure";
import { crewFlightData } from "./flightPlan";
import { completePbdReferenceData, editPbdReferenceData, pbdReferenceCrew, pbdReferencePosition } from "./pbdReferences";
import { createPbdWorkspace, pbdParticipants } from "./pbdModel";
import { createPbdStrip, emptyPbdStructured, type PbdStructured } from "./pbdStructured";
import type { SharedEditorBridge } from "./editorShared";

type Element = ReactElement<Record<string, unknown>>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}
function find(node: ReactNode, predicate: (element: Element) => boolean): Element {
  const result = elements(node).find(predicate);
  if (!result) throw new Error("Expected UI element was not rendered");
  return result;
}
function render<T>(scope: string, create: () => T): T {
  const previous = [scheduler.active, scheduler.cursor, scheduler.effectCursor] as const;
  scheduler.active = scope; scheduler.cursor = 0; scheduler.effectCursor = 0;
  try { return create(); } finally { [scheduler.active, scheduler.cursor, scheduler.effectCursor] = previous; }
}
function flushEffects() { while (scheduler.effects.length) scheduler.effects.shift()!(); }
const event = () => ({ preventDefault() {}, stopPropagation() {} }) as Parameters<ComponentProps<typeof EditorDialog>["onSubmit"]>[0];

beforeEach(() => { scheduler.states.clear(); scheduler.dependencies.clear(); scheduler.effects = []; scheduler.active = ""; });

describe("PBD reference save UI flow", () => {
  it.each([true, false])("updates the report and its position when the source bridge publishes before the parent commit (initially linked: %s)", (initiallyLinked) => {
    const block = { ...createBlock("crew"), id: "crew", name: "ПАЛЯНИЦЯ", uavName: "ТЕСТ AIR", slots: 1 };
    const position = { id: "position", name: "ТЕСТ ПОЗИЦІЯ", bro: "БРО", workSector: "ТЕСТ СМУГА", mgrs: "36U TEST", locality: "СТАРИЙ РАЙОН" };
    let canonical = { data: normalizeEditorData([block], { "crew:0": { ...emptyPerson("crew"), fullName: "ПРИКЛАД Іван", rank: "солдат" } }, [position], initiallyLinked ? { crew: position.id } : {}), flightPlanByBlock: { crew: crewFlightData({ boardNumber: "OLD-001", task: "Розвідка противника та місцевості", area: "РАЙОН ЗАВДАННЯ" }) } };
    let day = createPbdWorkspace("2026-12-09", "РОТА").days["2026-12-09"];
    const captured = pbdReferenceCrew(canonical.data, canonical.flightPlanByBlock, "crew", day.date, "РОТА")!;
    captured.flightState = "recorded"; captured.flights = [{ id: "flight", date: day.date, time: "09:00" }]; captured.members[0].included = false;
    captured.members[0].periods[0].startTime = "20:00";
    day.structured = { ...emptyPbdStructured(), strips: [{ ...createPbdStrip(), name: position.workSector, positions: [pbdReferencePosition(canonical.data, position.id)!], crews: [captured] }] };
    const historicalDay = structuredClone(day); const historicalBefore = structuredClone(historicalDay);
    const pending: PbdStructured[] = []; let tree: ReactNode; let publishDuringSave = false;
    const bridge = (): SharedEditorBridge => ({ ...canonical, unitName: "РОТА", reportDate: day.date, ready: true, blocked: false, busy: false, commanderByBlock: {}, setUnitName() {}, setReportDate() {},
      completePbdReferences(request) { canonical = completePbdReferenceData(canonical.data, canonical.flightPlanByBlock, request) as typeof canonical; return canonical; },
      editPbdReferences(request) { const next = editPbdReferenceData(canonical.data, canonical.flightPlanByBlock, request); canonical = next as typeof canonical; if (publishDuringSave) parent(); return next; },
    });
    function parent() { tree = render("parent", () => PbdStructuredEditor({ day, data: canonical.data, source: bridge(), participants: pbdParticipants(canonical.data), disabled: false, onChange: (next) => pending.push(next), onValue() {} })); return tree; }
    function commit() { while (pending.length) day = { ...day, structured: pending.shift()! }; }
    parent(); flushEffects(); parent();
    (find(tree, (item) => item.type === "button" && item.props.className === "pbd-crew-open").props.onClick as () => void)();
    parent(); flushEffects(); parent();
    if (!initiallyLinked) {
      const picker = find(tree, (item) => item.type === CustomSelect && item.props.ariaLabel === "Закріпити позицію екіпажу з Даних");
      (picker.props.onChange as (id: string) => void)(position.id); commit(); parent(); flushEffects(); commit(); parent();
    }
    // Keep a legitimate older partial field unresolved to expose any stale
    // passive merge that might replay the old locality and serial after saving.
    day = { ...day, structured: { ...day.structured!, strips: day.structured!.strips.map((strip) => ({ ...strip, crews: strip.crews.map((crew) => ({ ...crew, taskArea: "" })) })) } };
    parent();
    const crewDialog = find(tree, (item) => item.type === EditorDialog && String(item.props.title).startsWith("Екіпаж ПБД"));
    (find(crewDialog.props.children as ReactNode, (item) => item.type === "button" && item.props.children === "Редагувати реквізити").props.onClick as () => void)();
    parent();
    const editorProps = find(tree, (item) => item.type === PbdReferenceDialog).props as unknown as ComponentProps<typeof PbdReferenceDialog>;
    let modal = render("reference", () => PbdReferenceDialog(editorProps));
    const fields = find(modal, (item) => item.type === PbdReferenceFields).props as unknown as ComponentProps<typeof PbdReferenceFields>;
    fields.onChange({ ...fields.value, position: { ...fields.value.position, locality: "НОВИЙ РАЙОН" }, flight: { ...fields.value.flight, boardNumber: "NEW-003" } });
    modal = render("reference", () => PbdReferenceDialog(editorProps));
    publishDuringSave = true;
    (find(modal, (item) => item.type === EditorDialog).props as unknown as ComponentProps<typeof EditorDialog>).onSubmit(event());
    flushEffects(); commit(); parent(); flushEffects(); commit(); parent();
    const saved = day.structured!.strips.flatMap((strip) => strip.crews)[0];
    expect(canonical.data.positions[0].locality).toBe("НОВИЙ РАЙОН");
    expect(saved.locality).toBe("НОВИЙ РАЙОН"); expect(saved.uavs[0].serialNumber).toBe("NEW-003");
    expect(day.structured!.strips[0].positions[0].locality).toBe("НОВИЙ РАЙОН");
    expect(saved.members[0].included).toBe(false); expect(saved.members[0].periods[0].startTime).toBe("20:00");
    expect(saved.flights).toEqual(captured.flights); expect(saved.flightState).toBe("recorded");
    const currentDialog = find(tree, (item) => item.type === EditorDialog && String(item.props.title).startsWith("Екіпаж ПБД"));
    (currentDialog.props as unknown as ComponentProps<typeof EditorDialog>).onClose(); parent();
    (find(tree, (item) => item.type === "button" && item.props.className === "pbd-crew-open").props.onClick as () => void)(); parent(); flushEffects(); commit(); parent();
    expect(day.structured!.strips[0].crews[0].locality).toBe("НОВИЙ РАЙОН");
    expect(historicalDay).toEqual(historicalBefore);
  });
});
