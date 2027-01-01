import type { PaymentDayChoice, PaymentParameters } from "./paymentsModel";
import type { PayReportPerson } from "./summaryPayPerson";

export type PayReportHeader = Pick<PaymentParameters, "unitShortName" | "unitFullNameGenitive" | "militaryUnit" |
  "signerPosition" | "signerRank" | "signerFullName" | "basisSecond"> &
  Partial<Record<typeof reportTextKeys[number], string>>;
export const reportTextKeys = ["corpsUnitCode", "areaText", "corpsOrderReference", "unitOrderReference", "basisThird",
  "petition", "tenBasis", "sectionThreeFirst", "sectionThreeSecond", "sectionThreeThird"] as const;
export interface PayApproval { text: string; position: string; rank: string; fullName: string }
export interface PaySigner {
  id: string;
  unit: string;
  kind: "commander" | "acting";
  fullName: string;
  rank: string;
  position: string;
  personId?: string;
}
export interface PayReportSetup {
  /** Monthly signatures are snapshots. A unit without a signer reports via the battalion. */
  command?: Record<string, PaySigner & { replaces?: PaySigner }>;
  /** The dialog edits the shared directory together with the monthly draft. */
  signers?: PaySigner[];
  /** Units with their own signer. */
  independent: string[];
  /** Legacy setups include all remaining units. An explicit [] omits the joint report. */
  combined?: string[];
  headers: Record<string, PayReportHeader>;
  approvals?: PayApproval[];
}

export interface PayBcsPerson {
  fullName: string;
  rank: string;
  position: string;
  unit: string;
  section?: string;
  location: string;
}
export interface PayBcsFile {
  kind: "bcs";
  date: string;
  fileName: string;
  people: PayBcsPerson[];
  warnings: string[];
}
export interface PayPbdFact {
  fullName: string;
  date: string;
  status: "БР" | "БР30" | null;
  reason: string;
}
export interface PayPbdFile {
  kind: "pbd";
  date: string;
  fileName: string;
  facts: PayPbdFact[];
  warnings: string[];
}
export type PayFile = PayBcsFile | PayPbdFile;
export interface PayPeriod { from: string; through?: string }
export interface PayUnitPeriod extends PayPeriod { unit: string }
export interface PayProfile { periods?: PayPeriod[]; units?: PayUnitPeriod[] }
/** A monthly sheet from Editor or Summary. The first name key stays stable across corrections. */
export interface PayEditorRow {
  id: string;
  editorId?: string;
  /** The same person can have a different local Editor ID in each company. */
  otherEditors?: { unit: string; id: string }[];
  /** One unit per day of a shared month. Null means outside the sender's staffing period. */
  calendar?: (string | null)[];
  /** A complete Summary card overrides global periods for this month only. */
  profile?: PayProfile;
  /** Empty in the incoming month despite pre-existing local daily evidence. */
  blankDates?: string[];
  /** Intermediate name keys after multiple successive corrections. */
  aliases?: string[];
  fullName: string;
  rank: string;
  position: string;
  unit: string;
  days: Record<string, PaymentDayChoice>;
}
export interface SummaryPayState {
  version: 1;
  month: string;
  defaultStart: string;
  files: PayFile[];
  editorTables?: Record<string, PayEditorRow[]>;
  /** Analysed alternatives still awaiting a choice. Never used to calculate days. */
  review?: PayFile[];
  profiles: Record<string, PayProfile>;
  reportPeople?: Record<string, PayReportPerson>;
  reportMonths?: Record<string, PayReportSetup>;
  reportSigners?: PaySigner[];
  edits: Record<string, Record<string, PaymentDayChoice>>;
  /** Month -> stable person ID -> units removed from payments only. */
  removedRows?: Record<string, Record<string, string[]>>;
}
export interface PayCell {
  date: string;
  active: boolean;
  outsideTable?: boolean;
  removed?: boolean;
  autoUnit?: string;
  unit: string;
  choice?: PaymentDayChoice;
  automatic?: PaymentDayChoice;
  manual?: PaymentDayChoice;
  imported?: PaymentDayChoice;
  tableBlank?: boolean;
  bcs?: PayBcsPerson;
  pbd: PayPbdFact[];
  issue?: string;
}
export interface PayPlacement {
  order: number;
  section: string;
  sectionOrder: number;
}
export interface PayRow {
  id: string;
  fullName: string;
  rank: string;
  unit: string;
  cells: PayCell[];
  placementByUnit?: Map<string, PayPlacement>;
  servicePeriods?: PayPeriod[];
  unitPeriods?: PayUnitPeriod[];
  sanction?: { order: string; unit: string; from?: string; through?: string };
  firstSeen: string;
  lastSeen: string;
}
