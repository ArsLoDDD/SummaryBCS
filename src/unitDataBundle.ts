import { BATTALION_UNITS } from "./battalion";
import { createEditorResetBundle, parseEditorDataImport, serializeEditorDataBundle, type EditorDataBundle } from "./editorDataTransfer";
import { createPbdWorkspace, type PbdParticipant, type PbdWorkspaceState } from "./pbdModel";
import { derivePbdCatalogueComposition, type PbdMember } from "./pbdStructured";
import { unitPayments, unitPersonFilter } from "./unitPayments";
import type { WorkspaceDraft } from "./bcsWorkspaceDraft";

function unitReports(bundle: EditorDataBundle, editor: WorkspaceDraft): PbdWorkspaceState | null {
  const source = bundle.workspaces["pbd-editor"];
  if (!source) return null;
  const filter = unitPersonFilter(bundle, editor.peopleBySlot);
  const belongs = (person: PbdParticipant) => filter([{ sourceKey: person.id.split("|")[0], fullName: person.fullName }]).length === 1;
  const crews = new Set(editor.blocks.filter(b => b.kind === "crew").map(b => b.id));
  const positions = new Set(editor.positions?.map(p => p.id));
  const linked = (row: { sourceCrewId?: string; members: PbdMember[] }) =>
    (row.sourceCrewId ? crews.has(row.sourceCrewId) : row.members.length > 0) && row.members.every(m => belongs(m.person));
  const days: PbdWorkspaceState["days"] = {};
  for (const [date, day] of Object.entries(source.days)) {
    // Never copy battalion totals, free-standing paragraphs or mixed rosters.
    const events = day.events.filter(e => e.participants.length && e.participants.every(belongs));
    const s = day.structured;
    const structured = s && { ...s, composition: [], events: s.events.filter(linked),
      duties: s.duties.filter(d => d.person && belongs(d.person)),
      strips: s.strips.map(strip => ({ ...strip, crews: strip.crews.filter(linked),
        positions: strip.positions.filter(p => p.sourcePositionId && positions.has(p.sourcePositionId)),
      })).filter(strip => strip.crews.length || strip.positions.length) };
    if (!events.length && !structured?.events.length && !structured?.duties.length && !structured?.strips.length) continue;
    const clean = createPbdWorkspace(date, editor.unitName, editor.documentRequisites).days[date];
    days[date] = { ...clean, events, structured: structured && { ...structured, composition: derivePbdCatalogueComposition(structured) } };
  }
  const selectedDate = days[source.selectedDate] ? source.selectedDate : Object.keys(days).sort().at(-1);
  return selectedDate ? { version: 1, days, selectedDate, zeroNewCounts: source.zeroNewCounts } : null;
}

/** Project the flushed snapshot, never the visible page or enabled-only XLSX rows. */
export function unitDataBundle(bundle: EditorDataBundle, unitId: string): EditorDataBundle {
  const unit = BATTALION_UNITS.find(u => u.id === unitId);
  const source = bundle.workspaces.editor;
  const children = source.blocks.filter(b => b.battalionUnit === unitId);
  if (!unit || source.structureType !== "battalion" || !children.length) throw new Error("Оберіть підрозділ батальйону для експорту.");
  const blocks = children.map(block => {
    const copy = { ...block };
    delete copy.battalionUnit; delete copy.battalionDisabled; delete copy.battalionStrength;
    return copy;
  });
  const ids = new Set(blocks.map(b => b.id));
  const byBlock = <T>(map?: Record<string, T>) => Object.fromEntries(Object.entries(map ?? {}).filter(([id]) => ids.has(id)));
  const peopleBySlot = Object.fromEntries(Object.entries(source.peopleBySlot).filter(([, person]) => ids.has(person.blockId)));
  const locations = new Set(Object.values(peopleBySlot).map(person => person.housingLocation));
  const positionByBlock = byBlock(source.positionByBlock);
  const positions = new Set(Object.values(positionByBlock));
  const { payments, paymentAccounting } = unitPayments(bundle, peopleBySlot, unit.name);
  const type = unitId.startsWith("company") || blocks.some(b => b.kind === "companyManagement") ? "company" : "platoon";
  const editor: WorkspaceDraft = {
    version: 1, structureType: type, unitName: unit.name, reportDate: source.reportDate, followToday: source.followToday,
    documentRequisites: createEditorResetBundle(type).workspaces.editor.documentRequisites,
    battalionHeading: source.battalionHeading, battalionHeadingConfigured: source.battalionHeadingConfigured,
    authorizedStrength: children[0].battalionStrength || blocks.reduce((n, b) => n + b.slots, 0),
    blocks, peopleBySlot, positionByBlock, positions: source.positions?.filter(p => positions.has(p.id)),
    housingLocations: source.housingLocations?.filter(name => locations.has(name)),
    commanderByBlock: byBlock(source.commanderByBlock), flightPlanByBlock: byBlock(source.flightPlanByBlock),
    // The normal reader prunes notes and rotations against the remaining crew IDs.
    crewBcsDays: source.crewBcsDays, paymentDataDate: source.paymentDataDate, paymentAccounting,
  };
  const legacy = bundle.workspaces["crew-register-editor"];
  const rows = legacy?.rows.filter(row => row.unit.trim() === unit.name || row.unit.trim() === unit.legacyName);
  const scoped: EditorDataBundle = { ...bundle, workspaces: { editor, "payments-editor": payments,
    "pbd-editor": unitReports(bundle, editor), "br-editor": null,
    "crew-register-editor": legacy && rows?.length ? { ...legacy, unitName: unit.name, rows } : null } };
  return parseEditorDataImport(serializeEditorDataBundle(scoped));
}
