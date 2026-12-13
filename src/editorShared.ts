import { editorPersonnelRows, type BcsEditorData, type EditorPersonnelRow } from "./bcsEditorData";
import type { CrewDocument } from "./crewRegister";
import type { PersonInput } from "./structure";
import type { CrewFlightData, FlightPlanByBlock } from "./flightPlan";
import type { PbdReferenceCompletion, PbdReferenceState, PbdReferenceEdit, PbdReferenceEditResult } from "./pbdReferences";
import type { BcsPaymentSnapshot } from "./paymentSources";
import type { PaymentBcsLiveSource } from "./paymentBcsLive";
import type { PaymentBcsAccounting } from "./paymentBcsAccounting";
import type { DocumentRequisites } from "./documentRequisites";

export interface SharedEditorBridge {
  unitName: string;
  battalionHeading?: string;
  battalionHeadingConfigured?: boolean;
  documentRequisites?: DocumentRequisites;
  reportDate: string;
  data: BcsEditorData;
  commanderByBlock: Record<string, string>;
  flightPlanByBlock?: FlightPlanByBlock;
  setCrewFlightData?: (blockId: string, patch: Partial<CrewFlightData>) => void;
  completePbdReferences?: (request: PbdReferenceCompletion) => PbdReferenceState;
  editPbdReferences?: (request: PbdReferenceEdit) => PbdReferenceEditResult;
  paymentSnapshot?: BcsPaymentSnapshot;
  paymentLiveSource?: PaymentBcsLiveSource;
  /** Committed current roster only; never a dated attendance source. */
  paymentRosterData?: BcsEditorData;
  paymentAccounting?: PaymentBcsAccounting;
  capturePaymentSnapshot?: () => BcsPaymentSnapshot;
  ready: boolean;
  blocked: boolean;
  busy: boolean;
  setUnitName: (value: string) => void;
  setReportDate: (value: string) => void;
}

function identity(person: PersonInput): string {
  return person.fullName && person.fullName.replace(/[\s\u0085]+/gu, " ").trim().toLocaleUpperCase("uk-UA");
}

function label(person: PersonInput): string {
  return [person.rank.trim(), person.fullName.trim()].filter(Boolean).join(" ");
}

/** A fresh index per snapshot. Retain slot order and let each table apply its own blank-row rules. */
export function personnelByBlock(data: BcsEditorData) {
  const groups = new Map<string, EditorPersonnelRow[]>();
  for (const row of editorPersonnelRows(data)) {
    const group = groups.get(row.block.id);
    if (group) group.push(row);
    else groups.set(row.block.id, [row]);
  }
  return groups;
}

/** Administrative report only; the canonical roster remains the sole editable source. */
export function projectSharedCrewDocument(source: Pick<SharedEditorBridge, "unitName" | "reportDate" | "data" | "commanderByBlock">): CrewDocument {
  const groups = personnelByBlock(source.data);
  return {
    version: 1, reportDate: source.reportDate, unitName: source.unitName,
    rows: source.data.blocks.filter((block) => block.kind === "crew").map((block) => {
      const members = (groups.get(block.id) ?? []).filter((row) => identity(row.person));
      const commander = members.find((row) => row.key === source.commanderByBlock[block.id]);
      return {
        id: block.id, unit: source.unitName, crew: block.name,
        aircraft: [block.uavType.trim(), block.uavName.trim()].filter(Boolean).join(" · "),
        commander: commander ? label(commander.person) : "",
        members: members.map((row) => label(row.person)).join("\n"),
      };
    }),
  };
}

function indexRoster(data: BcsEditorData) {
  const rows: EditorPersonnelRow[] = [];
  const slots = new Map<string, EditorPersonnelRow>();
  const unique = new Map<string, EditorPersonnelRow | null>();
  for (const row of editorPersonnelRows(data)) {
    const name = identity(row.person);
    if (!name) continue;
    rows.push(row);
    slots.set(row.key, row);
    // Names must be unique across the entire roster, including non-crew rows.
    unique.set(name, unique.has(name) ? null : row);
  }
  return { rows, slots, unique };
}

function sameRow(a: EditorPersonnelRow, b: EditorPersonnelRow) {
  return a.key === b.key && (a.person === b.person || JSON.stringify(a.person) === JSON.stringify(b.person));
}

/** Null means all rows are unchanged. Otherwise only the two keys at the
 * first difference could make the ordered lists equal when omitted. */
function possibleSingleEdits(before: EditorPersonnelRow[], after: EditorPersonnelRow[]) {
  if (before.length !== after.length) return new Set<string>();
  const first = before.findIndex((row, index) => !sameRow(row, after[index]));
  if (first < 0) return null;
  const candidates = new Set([before[first].key, after[first].key]);
  for (const key of candidates) {
    const left = before.filter((row) => row.key !== key);
    const right = after.filter((row) => row.key !== key);
    if (left.length !== right.length || !left.every((row, index) => sameRow(row, right[index]))) candidates.delete(key);
  }
  return candidates;
}

/** Slot addresses can shift on removal. Never assign the person who slid into a vacated slot. */
export function reconcileCrewCommanders(before: BcsEditorData, after: BcsEditorData, selected: Record<string, string>): Record<string, string> {
  const selections = Object.entries(selected);
  if (!selections.length) return {};
  const oldRows = indexRoster(before);
  const newRows = before === after ? oldRows : indexRoster(after);
  const crewIds = new Set(after.blocks.filter((block) => block.kind === "crew").map((block) => block.id));
  const singleEdits = before === after ? null : possibleSingleEdits(oldRows.rows, newRows.rows);
  const result: Record<string, string> = {};
  for (const [blockId, key] of selections) {
    const previous = oldRows.slots.get(key);
    if (!crewIds.has(blockId) || previous?.block.id !== blockId) continue;
    if (newRows.slots.get(key)?.block.id === blockId && (!singleEdits || singleEdits.has(key))) {
      result[blockId] = key;
      continue;
    }
    const name = identity(previous.person);
    const next = newRows.unique.get(name);
    if (oldRows.unique.get(name) && next?.block.id === blockId) result[blockId] = next.key;
  }
  return result;
}
