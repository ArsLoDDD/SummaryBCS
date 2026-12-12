import { primarySigner } from "./documentSigner";
import { isConfiguredBattalionHeading, type DocumentRequisites } from "./documentRequisites";
import { brDocumentMarkers, createBrDocument, refreshBrTitle, type BrDocument, type ImportedManualDocument } from "./brModel";
import { BR_FORM_DEFAULTS, isBrFormTemplate } from "./brFormModel";

export interface BrAdministrativeSource {
  unitName?: string;
  documentRequisites?: DocumentRequisites;
  battalionHeading?: string;
  battalionHeadingConfigured?: boolean;
}

/** Issuing metadata only, never a BCS/PBD date or an operational event period. */
export function brAdministrativeDefaults(source: BrAdministrativeSource | null, now = new Date()): Record<string, string> {
  if (!Number.isFinite(now.getTime())) throw new Error("Не вдалося визначити дату документа.");
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  const requisites = source?.documentRequisites;
  const signer = primarySigner(requisites);
  const fullSeniorUnit = isConfiguredBattalionHeading(source?.battalionHeading, source?.battalionHeadingConfigured) ? source?.battalionHeading?.trim() : "";
  const seniorUnit = requisites?.seniorUnitShortName?.trim() || fullSeniorUnit;
  const values: Record<string, string | undefined> = {
    "КОРОТКА_НАЗВА_ПІДРОЗДІЛУ": source?.unitName,
    "ПОВНА НАЗВА ПІДРОЗДІЛУ": requisites?.unitFullName,
    "{{Повна назва підрозділу}}": requisites?.unitFullName,
    "{{Повна назва підрозділу в родовому відмінку}}": requisites?.unitFullNameGenitive,
    "{{Номер військової частини}}": requisites?.militaryUnit,
    "{{Старший підрозділ}}": seniorUnit,
    "{{Повна назва старшого підрозділу}}": fullSeniorUnit,
    "{{Чия БР}}": requisites?.brIssuer,
    "{{Назва КСП}}": requisites?.brKspName,
    "{{Населений пункт КСП}}": requisites?.brKspLocality,
    "{{Посада підписанта}}": signer.position,
    "{{Звання підписанта}}": signer.rank,
    "{{Підписант}}": signer.fullName,
    "{{Дата документа}}": `${part("day")}.${part("month")}.${part("year")}`,
    "{{Час документа}}": `${part("hour")}:${part("minute")}`,
    "АКТУАЛЬНИЙРІК": part("year"),
  };
  return Object.fromEntries(Object.entries(values).flatMap(([key, value]) => value?.trim() ? [[key, value.trim()]] : []));
}

/** Apply once to a newly created document. Even explicit empty manual values win. */
export function applyBrAdministrativeDefaults(document: BrDocument, defaults: Readonly<Record<string, string>>): BrDocument {
  const available = new Set(brDocumentMarkers(document));
  const initial = isBrFormTemplate(document.template.paragraphs) ? {
    ...BR_FORM_DEFAULTS, ...defaults,
    "{{Старший підрозділ}}": defaults["{{Повна назва старшого підрозділу}}"] || defaults["{{Старший підрозділ}}"] || "",
  } : defaults;
  const additions = Object.fromEntries(Object.entries(initial).filter(([key, value]) => available.has(key) && value.trim() && !Object.hasOwn(document.fieldValues, key)));
  return Object.keys(additions).length ? { ...document, fieldValues: { ...document.fieldValues, ...additions } } : document;
}

/** Called only after «Новий БР». Never apply the example addressee to saved or imported documents. */
export async function createNewBrDraft(
  source: BrAdministrativeSource | null, load: () => Promise<ImportedManualDocument>, now = new Date(),
): Promise<BrDocument> {
  // Capture settings before asynchronous native loading; subsequent changes
  // cannot alter this document's historical administrative copy.
  const defaults = brAdministrativeDefaults(source, now);
  const imported = await load();
  const document = applyBrAdministrativeDefaults(createBrDocument(imported, now), isBrFormTemplate(imported.paragraphs)
    ? { "{{Кому адресована БР}}": "Командирам 1 та 2 взводу", ...defaults } : defaults);
  return refreshBrTitle({ ...document, title: "БР", sectionThreeBlocks: [], ...(isBrFormTemplate(document.template.paragraphs) ? { autoTitle: true } : {}) });
}
