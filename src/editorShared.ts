import { editorPersonnelRows, type BcsEditorData } from "./bcsEditorData";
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
  return person.fullName.replace(/[\s\u0085]+/gu, " ").trim().toLocaleUpperCase("uk-UA");
}

function label(person: PersonInput): string {
  return [person.rank.trim(), person.fullName.trim()].filter(Boolean).join(" ");
}

/** Administrative report only; the canonical roster remains the sole editable source. */
export function projectSharedCrewDocument(source: Pick<SharedEditorBridge, "unitName" | "reportDate" | "data" | "commanderByBlock">): CrewDocument {
  const rows = editorPersonnelRows(source.data);
  return {
    version: 1, reportDate: source.reportDate, unitName: source.unitName,
    rows: source.data.blocks.filter((block) => block.kind === "crew").map((block) => {
      const members = rows.filter((row) => row.block.id === block.id && identity(row.person));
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

/** Slot addresses can shift on removal. Never assign the person who slid into a vacated slot. */
export function reconcileCrewCommanders(before: BcsEditorData, after: BcsEditorData, selected: Record<string, string>): Record<string, string> {
  const oldRows = editorPersonnelRows(before).filter((row) => identity(row.person));
  const newRows = editorPersonnelRows(after).filter((row) => identity(row.person));
  const result: Record<string, string> = {};
  for (const [blockId, key] of Object.entries(selected)) {
    if (!after.blocks.some((block) => block.id === blockId && block.kind === "crew")) continue;
    const previous = oldRows.find((row) => row.block.id === blockId && row.key === key);
    if (!previous) continue;
    const sameSlot = newRows.find((row) => row.block.id === blockId && row.key === key);
    // An in-place person edit may change the name/rank. All other occupied slots must be unchanged.
    const otherOld = oldRows.filter((row) => row.key !== key);
    const otherNew = newRows.filter((row) => row.key !== key);
    const onlySelectedChanged = otherOld.length === otherNew.length && otherOld.every((row, index) =>
      row.key === otherNew[index].key && JSON.stringify(row.person) === JSON.stringify(otherNew[index].person));
    if (sameSlot && onlySelectedChanged) {
      result[blockId] = key;
      continue;
    }
    const name = identity(previous.person);
    const oldMatches = oldRows.filter((row) => identity(row.person) === name);
    const newMatches = newRows.filter((row) => identity(row.person) === name);
    if (oldMatches.length === 1 && newMatches.length === 1 && newMatches[0].block.id === blockId) {
      result[blockId] = newMatches[0].key;
    }
  }
  return result;
}
