import { version as appVersion } from "../package.json";
import { journalDate } from "./documentDate";
import { DOCUMENT_REQUISITE_FIELDS } from "./documentRequisites";
import { reconcileBlocksForStructure, STRUCTURE_TYPES, type StructureType } from "./structure";
import { rosterConflict, rosterIndex } from "./rosterIdentity";
import { restoreWorkspaceDraft, type WorkspaceDraft } from "./bcsWorkspaceDraft";
import { restorePbdWorkspace, type PbdWorkspaceState } from "./pbdModel";
import { paymentsWorkspaceForStorage, restorePaymentsWorkspace, type PaymentsWorkspaceState } from "./paymentsModel";
import { restoreCrewDocument, type CrewDocument } from "./crewRegister";
import { restoreBrWorkspace, type BrWorkspaceState } from "./brModel";

export type EditorTransferMode = "export" | "import" | "reset";
const LEGACY_EDITOR_DATA_VARIANTS = ["editor", "pbd-editor", "payments-editor", "crew-register-editor"] as const;
export const EDITOR_DATA_VARIANTS = [...LEGACY_EDITOR_DATA_VARIANTS, "br-editor"] as const;
export const EDITOR_DATA_MAX_SECTION_BYTES = 20 * 1024 * 1024;
export const EDITOR_DATA_MAX_BYTES = 104 * 1024 * 1024;
export interface EditorDataBundle {
  format: "summary-bcs-editor-data"; version: 1; createdAt: string; appVersion: string;
  workspaces: { editor: WorkspaceDraft; "pbd-editor": PbdWorkspaceState | null; "payments-editor": PaymentsWorkspaceState | null; "crew-register-editor": CrewDocument | null; "br-editor": BrWorkspaceState | null };
}
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
function fail(detail = ""): never { throw new Error(`Файл даних редактора має невідомий або пошкоджений формат.${detail ? " " + detail : ""} Початкові дані не змінено.`); }
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

/** Guard legacy object readers against hostile keys and excessively deep input. */
function validateJsonTree(value: unknown): void {
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let visited = 0;
  while (stack.length) {
    const next = stack.pop()!;
    if (++visited > 2_000_000 || next.depth > 64) fail("Надто складна структура файла.");
    if (next.value && typeof next.value === "object") {
      for (const [key, child] of Object.entries(next.value)) {
        if (["__proto__", "constructor", "prototype"].includes(key)) fail("Недопустимий ключ даних.");
        stack.push({ value: child, depth: next.depth + 1 });
      }
    }
  }
}

/** Use the exact same representation for backups and the encrypted draft.
 * Expanding every automatic status back to its explanation can exceed the
 * per-section limit even when the draft fits comfortably on disk. */
export function serializeEditorDataBundle(bundle: EditorDataBundle): string {
  const payments = bundle.workspaces["payments-editor"];
  const stored = payments ? { ...bundle.workspaces, "payments-editor": paymentsWorkspaceForStorage(payments) } : bundle.workspaces;
  const payload = JSON.stringify({ ...bundle, workspaces: stored });
  if (bytes(payload) > EDITOR_DATA_MAX_BYTES) fail("Файл перевищує безпечний розмір.");
  return payload;
}

/** Validate every section before any file write; incomplete but valid drafts are allowed. */
export function restoreEditorDataBundle(raw: unknown): EditorDataBundle {
  validateJsonTree(raw);
  if (!object(raw) || raw.format !== "summary-bcs-editor-data" || raw.version !== 1
    || Object.keys(raw).some((key) => !["format", "version", "createdAt", "appVersion", "workspaces"].includes(key))
    || typeof raw.createdAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(raw.createdAt)
    || !Number.isFinite(Date.parse(raw.createdAt)) || new Date(raw.createdAt).toISOString() !== raw.createdAt
    || typeof raw.appVersion !== "string" || !/^[0-9A-Za-z.+-]{1,40}$/u.test(raw.appVersion) || !object(raw.workspaces)) fail();
  const sections = raw.workspaces;
  if (LEGACY_EDITOR_DATA_VARIANTS.some((key) => !Object.hasOwn(sections, key))
    || Object.keys(sections).some((key) => !EDITOR_DATA_VARIANTS.some((known) => known === key))) fail("Не вистачає одного з розділів або є невідомий розділ.");
  for (const key of EDITOR_DATA_VARIANTS) {
    if (key === "br-editor" && !Object.hasOwn(sections, key)) continue;
    if (sections[key] !== null && !object(sections[key])) fail(`Некоректний розділ «${key}».`);
    if (bytes(JSON.stringify(sections[key])) > EDITOR_DATA_MAX_SECTION_BYTES) fail(`Розділ «${key}» перевищує 20 МБ.`);
  }
  const editor = restoreWorkspaceDraft(sections.editor);
  if (!editor) fail("Не вдалося перевірити ОС, структуру, позиції або параметри екіпажів.");
  let pbd: PbdWorkspaceState | null = null;
  let payments: PaymentsWorkspaceState | null = null;
  let legacy: CrewDocument | null = null;
  let br: BrWorkspaceState | null = null;
  try { if (sections["pbd-editor"] !== null) pbd = restorePbdWorkspace(sections["pbd-editor"]); } catch { fail("Пошкоджено розділ ПБД."); }
  try { if (sections["payments-editor"] !== null) payments = restorePaymentsWorkspace(sections["payments-editor"]); } catch { fail("Пошкоджено розділ виплат."); }
  try { if (sections["crew-register-editor"] !== null) legacy = restoreCrewDocument(sections["crew-register-editor"]); } catch { fail("Пошкоджено попередній облік екіпажів."); }
  try { if (sections["br-editor"] !== undefined && sections["br-editor"] !== null) br = restoreBrWorkspace(sections["br-editor"]); } catch { fail("Пошкоджено розділ БР."); }
  const bundle: EditorDataBundle = { format: "summary-bcs-editor-data", version: 1, createdAt: raw.createdAt, appVersion: raw.appVersion,
    workspaces: { editor: editor.draft, "pbd-editor": pbd, "payments-editor": payments, "crew-register-editor": legacy, "br-editor": br } };
  serializeEditorDataBundle(bundle);
  return bundle;
}

export function parseEditorDataBundle(payload: string): EditorDataBundle {
  if (typeof payload !== "string" || bytes(payload) > EDITOR_DATA_MAX_BYTES) fail("Файл завеликий.");
  let raw: unknown;
  try { raw = JSON.parse(payload); } catch { return fail("Не вдалося прочитати JSON."); }
  return restoreEditorDataBundle(raw);
}
/** Backups of legacy drafts remain possible even when a fresh import would be unsafe. */
export function parseEditorDataImport(payload: string) {
  const bundle = parseEditorDataBundle(payload);
  const editor = bundle.workspaces.editor;
  const index = rosterIndex(editor);
  if (index.duplicates.size) throw new Error(`Файл не імпортовано. ${rosterConflict(editor, index)}`);
  return bundle;
}

export function editorDataBundleSummary(bundle: EditorDataBundle) {
  return {
    unitName: bundle.workspaces.editor.unitName,
    people: Object.values(bundle.workspaces.editor.peopleBySlot).filter((person) => person.fullName.trim()).length,
    blocks: bundle.workspaces.editor.blocks.length, positions: bundle.workspaces.editor.positions?.length ?? 0,
    pbdDays: bundle.workspaces["pbd-editor"] ? Object.keys(bundle.workspaces["pbd-editor"].days).length : null,
    paymentMonths: bundle.workspaces["payments-editor"] ? Object.keys(bundle.workspaces["payments-editor"].months).length : null,
    legacyCrews: bundle.workspaces["crew-register-editor"]?.rows.length ?? null,
    journalEntries: bundle.workspaces["br-editor"]?.journal?.length ?? 0,
    brDocuments: bundle.workspaces["br-editor"]?.documents.length ?? null,
  };
}

/** An absent editor draft triggers automatic recovery of the last archived XLSX.
 * Persist an explicit clean roster and blanks for all settings mirrored in JSON. */
export function createEditorResetBundle(type: StructureType, now = new Date()): EditorDataBundle {
  if (!STRUCTURE_TYPES.some(({ value }) => value === type)) throw new Error("Оберіть тип нової структури.");
  const editor: WorkspaceDraft = {
    version: 1, structureType: type, reportDate: journalDate(now), followToday: true,
    unitName: "", battalionHeading: "", battalionHeadingConfigured: false,
    documentRequisites: {
      ...Object.fromEntries(DOCUMENT_REQUISITE_FIELDS.map(({ key }) => [key, ""])),
      acknowledgementSigners: [],
    },
    ...(type === "battalion" ? { battalionTotal: true, authorizedStrength: 0 } : { authorizedStrength: 1 }),
    blocks: reconcileBlocksForStructure(type, []), peopleBySlot: {}, positions: [], positionByBlock: {},
    commanderByBlock: {}, flightPlanByBlock: {}, paymentDataDate: null,
  };
  // Validate with the same readers as a restart before replacing any workspace.
  return restoreEditorDataBundle({
    format: "summary-bcs-editor-data", version: 1, createdAt: now.toISOString(), appVersion,
    workspaces: { editor, "pbd-editor": null, "payments-editor": null, "crew-register-editor": null, "br-editor": null },
  });
}

/** Parent owns cleanup of an unsuccessful freeze/drain. Remount only after it detached. */
export async function runEditorDataBarrier<T>(mode: EditorTransferMode, before: (mode: EditorTransferMode) => Promise<void>, after: (mode: EditorTransferMode, changed: boolean) => Promise<void> | void, action: () => Promise<T>): Promise<T> {
  await before(mode);
  let changed = false;
  try {
    const result = await action();
    changed = mode === "import" || mode === "reset";
    return result;
  } finally { await after(mode, changed); }
}
