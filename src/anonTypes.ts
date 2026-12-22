export const kindLabels = {
  person: "ПІБ і підписи",
  unit: "Підрозділи",
  place: "Населені пункти",
  position: "Позиції",
  crew: "Екіпажі",
  aircraftType: "Типи БпЛА",
  aircraft: "Назви БпЛА",
  supply: "Засоби та вироби",
  coordinates: "Координати",
  order: "Номери розпоряджень і донесень",
  arm: "АРМ",
  serial: "Серійні номери БпЛА",
  contact: "Контакти й коди",
  call: "Позивні й назви",
  other: "Інші дані",
} as const;
export type AnonKind = keyof typeof kindLabels;
export type Hit = {
  start: number;
  end: number;
  kind: AnonKind;
  key?: string;
  fullName?: string;
  priority?: number;
  form?: "full" | "signature" | "surname" | "initials" | "given" | "patronymic";
};
export type DocKind = "pbd" | "br" | "journal" | "word" | "table";
export type Sheets = string[][][];
export type Source = {
  path: string;
  digest: string;
  format: "docx" | "xlsx" | "txt" | "csv" | "tsv";
  docMode?: "writer" | "mac" | "text";
};
export type Retained = Omit<Change, "text">;
export type SourceFile = { name: string; copyTitle?: { label: string; date?: string }; retained?: Retained[]; source?: Source; kind: DocKind; sheets: Sheets; warnings: string[] };
export type Rule = { text: string; kind: AnonKind };
export type Change = { s: number; r: number; c: number; start: number; end: number; text: string };
export type MaskedFile = { kind: DocKind; edits: Change[]; sheets: Sheets; counts: Partial<Record<AnonKind | "issues", number>> };
export type AnonResult = { files: MaskedFile[]; changes: number; rulesMatched: number[] };
