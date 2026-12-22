import type { PaymentDayChoice } from "./paymentsModel";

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
export interface SummaryPayState {
  version: 1;
  month: string;
  defaultStart: string;
  files: PayFile[];
  /** Analysed alternatives still awaiting a choice. Never used to calculate days. */
  review?: PayFile[];
  profiles: Record<string, PayProfile>;
  edits: Record<string, Record<string, PaymentDayChoice>>;
}
export interface PayCell {
  date: string;
  active: boolean;
  autoUnit?: string;
  unit: string;
  choice?: PaymentDayChoice;
  automatic?: PaymentDayChoice;
  manual?: PaymentDayChoice;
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
  firstSeen: string;
  lastSeen: string;
}
