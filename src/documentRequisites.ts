import { LEGACY_BATTALION_HEADING } from "./bcsSettings";
import { restoreBrAcknowledgements, type BrAcknowledgement } from "./brFormModel";

/** Administrative defaults only. Documents keep their own historical copies. */
export interface DocumentRequisites {
  unitFullName?: string;
  unitFullNameGenitive?: string;
  militaryUnit?: string;
  seniorUnitShortName?: string;
  battalionShortName?: string;
  regimentShortName?: string;
  brIssuer?: string;
  brKspName?: string;
  brKspLocality?: string;
  signerPosition?: string;
  signerRank?: string;
  signerFullName?: string;
  acknowledgementSigners?: BrAcknowledgement[];
}

export const DOCUMENT_REQUISITE_FIELDS = [
  { key: "unitFullName", label: "Повна назва підрозділу", maxLength: 500 },
  { key: "unitFullNameGenitive", label: "Повна назва підрозділу в родовому відмінку", maxLength: 500 },
  { key: "militaryUnit", label: "Номер військової частини", maxLength: 100 },
  { key: "seniorUnitShortName", label: "Коротка назва старшого підрозділу", maxLength: 250 },
  { key: "battalionShortName", label: "Коротка назва батальйону", maxLength: 250 },
  { key: "regimentShortName", label: "Коротка назва полку", maxLength: 250 },
  { key: "brIssuer", label: "Чия БР", maxLength: 500 },
  { key: "brKspName", label: "Назва КСП для БР", maxLength: 250 },
  { key: "brKspLocality", label: "Населений пункт КСП для БР", maxLength: 250 },
  { key: "signerPosition", label: "Посада підписанта", maxLength: 1000, multiline: true },
  { key: "signerRank", label: "Звання підписанта", maxLength: 100 },
  { key: "signerFullName", label: "Ім’я та прізвище підписанта", maxLength: 500 },
] as const satisfies ReadonlyArray<{ key: keyof DocumentRequisites; label: string; maxLength: number; multiline?: boolean }>;

export function validDocumentRequisites(value: unknown): value is DocumentRequisites {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const raw = value as Record<string, unknown>;
  const keys = new Set<string>(DOCUMENT_REQUISITE_FIELDS.map(({ key }) => key));
  keys.add("acknowledgementSigners");
  if (Object.keys(raw).some((key) => !keys.has(key))) return false;
  try { restoreBrAcknowledgements(raw.acknowledgementSigners); } catch { return false; }
  return DOCUMENT_REQUISITE_FIELDS.every((field) => {
    const text = raw[field.key];
    if (text === undefined) return true;
    if (typeof text !== "string" || text.length > field.maxLength) return false;
    return !Array.from(text).some((character) => {
      const code = character.codePointAt(0)!;
      if (field.key === "signerPosition" && [9, 10, 13].includes(code)) return false;
      return code < 32 || code >= 127 && code <= 159
        || code >= 0xd800 && code <= 0xdfff || code === 0xfffe || code === 0xffff;
    });
  });
}

/** Missing optional data is valid for every previous version-1 draft. */
export function restoreDocumentRequisites(value: unknown): DocumentRequisites {
  if (value === undefined) return {};
  if (!validDocumentRequisites(value)) throw new Error("Спільні реквізити документів пошкоджено. Початкові дані не змінено.");
  const fields = Object.fromEntries(DOCUMENT_REQUISITE_FIELDS.flatMap(({ key }) => value[key] === undefined ? [] : [[key, value[key]]]));
  return value.acknowledgementSigners === undefined ? fields : { ...fields, acknowledgementSigners: restoreBrAcknowledgements(value.acknowledgementSigners) };
}

/** Never promote the old sample heading to a configured real unit by default. */
export function isConfiguredBattalionHeading(value: string | undefined, explicit?: boolean): boolean {
  if (!value?.trim()) return false;
  return explicit ?? value.trim() !== LEGACY_BATTALION_HEADING;
}
