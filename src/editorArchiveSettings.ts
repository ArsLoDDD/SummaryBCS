import { validBattalionHeading } from "./bcsSettings";
import type { WorkspaceDraft } from "./bcsWorkspaceDraft";
import { BR_ACKNOWLEDGEMENTS_LIMIT, restoreBrAcknowledgements, type BrAcknowledgement } from "./brFormModel";
import { DOCUMENT_REQUISITE_FIELDS, isConfiguredBattalionHeading, restoreDocumentRequisites, validDocumentRequisites, type DocumentRequisites } from "./documentRequisites";

export type EditorArchiveSettings = Pick<WorkspaceDraft,
  "unitName" | "battalionHeading" | "battalionHeadingConfigured" | "documentRequisites">;

type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields => value !== null && typeof value === "object" && !Array.isArray(value);
const keys = DOCUMENT_REQUISITE_FIELDS.map(({ key }) => key);
const snake = (key: string) => key.replace(/[A-Z]/gu, (letter) => "_" + letter.toLowerCase());
const validLine = (value: unknown): value is string => typeof value === "string" && !/[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(value);

function parse(payload: string | null): Fields {
  if (payload === null) return {};
  try {
    const value: unknown = JSON.parse(payload.replace(/^\uFEFF/u, ""));
    if (record(value)) return value;
  } catch { /* Reject the whole malformed file before attempting to update it. */ }
  throw new Error("Не вдалося прочитати «Налаштування.json». Перевірте формат JSON. Файл залишено без змін.");
}

function requisites(raw: Fields): Fields {
  if (record(raw.documentRequisites)) return raw.documentRequisites;
  return record(raw.document_requisites) ? raw.document_requisites : {};
}

function signers(raw: unknown): BrAcknowledgement[] | undefined {
  if (!Array.isArray(raw) || raw.length > BR_ACKNOWLEDGEMENTS_LIMIT) return undefined;
  const result: BrAcknowledgement[] = [];
  for (const item of raw) {
    if (!record(item)) continue;
    try {
      const signer = restoreBrAcknowledgements([{
        id: item.id, position: item.position ?? "", rank: item.rank ?? "", fullName: item.fullName ?? item.full_name ?? "",
      }])?.[0];
      if (signer && !result.some(({ id }) => signer.id === id)) result.push(signer);
    } catch { /* One obsolete row must not invalidate other settings. */ }
  }
  return !raw.length || result.length ? result : undefined;
}

/** Project only settings. Never spread an incoming workspace into the plaintext mirror. */
function known(raw: Fields): Partial<EditorArchiveSettings> {
  const unitName = [raw.unitName, raw.unitShortName, raw.unit_short_name, raw.unit_name].find(validLine);
  const battalionHeading = [raw.battalionHeading, raw.battalion_heading].find((value): value is string =>
    validLine(value) && validBattalionHeading(value));
  const configured = [raw.battalionHeadingConfigured, raw.battalion_heading_configured].find((value) => typeof value === "boolean");
  const fields = requisites(raw);
  const documentRequisites: DocumentRequisites = {};
  for (const key of keys) {
    const text = [fields[key], fields[snake(key)], raw[key], raw[snake(key)]].find((value): value is string =>
      typeof value === "string" && validDocumentRequisites({ [key]: value }));
    if (text !== undefined) documentRequisites[key] = text;
  }
  const rows = signers(fields.acknowledgementSigners ?? fields.acknowledgement_signers ?? raw.acknowledgementSigners ?? raw.acknowledgement_signers);
  if (rows) documentRequisites.acknowledgementSigners = rows;
  return {
    ...(unitName === undefined ? {} : { unitName }),
    ...(battalionHeading === undefined ? {} : {
      battalionHeading, battalionHeadingConfigured: isConfiguredBattalionHeading(battalionHeading, configured),
    }),
    documentRequisites,
  };
}

function merged(raw: Fields, current: EditorArchiveSettings, preferExisting: boolean): EditorArchiveSettings {
  const local = known(current);
  const archived = known(raw);
  const [fallback, preferred] = preferExisting ? [archived, local] : [local, archived];
  return { unitName: "", ...fallback, ...preferred,
    documentRequisites: { ...fallback.documentRequisites, ...preferred.documentRequisites } };
}

/** Keep explicit blanks and empty arrays. Only absent or incompatible values use the other source. */
export function readArchiveSettings(payload: string | null, current: EditorArchiveSettings, preferExisting: boolean): EditorArchiveSettings {
  return merged(parse(payload), current, preferExisting);
}

const nonSettings = new Set([
  "__proto__", "constructor", "prototype", "blocks", "peopleBySlot", "commanderByBlock", "positions", "positionByBlock",
  "flightPlanByBlock", "reportDate", "structureType", "authorizedStrength", "paymentDataDate", "paymentDataFingerprint",
  "paymentAccounting", "importWarnings", "documents", "journal", "journalSheets", "days", "workspaces", "catalog",
]);
const fieldNames = [...keys, "acknowledgementSigners"];
const topNames = [...fieldNames, "unitName", "unitShortName", "battalionHeading", "battalionHeadingConfigured", "documentRequisites", "version"];
function extensions(raw: Fields, names: string[]): Fields {
  const used = new Set([...names, ...names.map(snake)]);
  return Object.fromEntries(Object.entries(raw).filter(([key]) => !used.has(key) && !nonSettings.has(key)));
}

/** Preserve extensions from the existing settings file without sending them into strict draft validation. */
export function writeArchiveSettings(current: EditorArchiveSettings, previousPayload: string | null): string {
  const previous = parse(previousPayload);
  const saved = requisites(previous);
  const { documentRequisites, ...core } = merged(previous, current, true);
  const fields: Fields = { ...extensions(saved, fieldNames), ...restoreDocumentRequisites(documentRequisites) };
  const rows = saved.acknowledgementSigners ?? saved.acknowledgement_signers;
  if (documentRequisites?.acknowledgementSigners && Array.isArray(rows)) {
    const byId = new Map(rows.filter(record).map((item) => [item.id, item]));
    fields.acknowledgementSigners = documentRequisites.acknowledgementSigners.map((signer) => ({
      ...extensions(byId.get(signer.id) ?? {}, ["id", "position", "rank", "fullName"]), ...signer,
    }));
  }
  const version = typeof previous.version === "number" && Number.isSafeInteger(previous.version) && previous.version > 1
    ? previous.version : 1;
  return JSON.stringify({ version, ...extensions(previous, topNames), ...core, documentRequisites: fields }, null, 2) + "\n";
}
