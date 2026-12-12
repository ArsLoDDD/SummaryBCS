import { validCrewDate } from "./crewRegister";
import { isBrFormTemplate } from "./brFormModel";
import { brDocumentMarkers, type BrDocument } from "./brModel";

const numberOf = (doc: BrDocument) => (doc.fieldValues["{{Номер БР}}"] ?? "").replace(/^[№#\s]+/u, "").trim().toLocaleLowerCase("uk");
const dateOf = (doc: BrDocument) => (doc.fieldValues["{{Дата документа}}"] ?? "").trim();
const missing = [
  ["{{Кому адресована БР}}", "адресат"],
  ["{{Посада підписанта}}", "посада підписанта"],
  ["{{Звання підписанта}}", "звання підписанта"],
  ["{{Підписант}}", "ім’я та прізвище підписанта"],
];

/** Informational only. Older, partial drafts can still be opened and exported. */
export function brReview(doc: BrDocument, documents: readonly BrDocument[]): string[] {
  if (!isBrFormTemplate(doc.template.paragraphs)) return [];
  const markers = new Set(brDocumentMarkers(doc));
  const warnings: string[] = [];
  const number = numberOf(doc);
  const date = dateOf(doc);
  const time = doc.fieldValues["{{Час документа}}"]?.trim() ?? "";
  if (markers.has("{{Номер БР}}")) {
    if (!number) warnings.push("Не вказано номер БР.");
    else if (date && documents.some((other) => other.id !== doc.id && numberOf(other) === number && dateOf(other) === date)) {
      warnings.push("Є інша чернетка з цим номером і датою.");
    }
  }
  if (markers.has("{{Дата документа}}") && (!/^\d{2}\.\d{2}\.\d{4}$/u.test(date) || !validCrewDate(date.split(".").reverse().join("-")))) {
    warnings.push("Перевірте дату документа (ДД.ММ.РРРР).");
  }
  if (markers.has("{{Час документа}}") && !/^(?:[01]\d|2[0-3])[:.][0-5]\d$/u.test(time)) warnings.push("Перевірте час документа (ГГ:ХХ).");
  const blank = missing.filter(([key]) => markers.has(key) && !doc.fieldValues[key]?.trim()).map(([, label]) => label);
  if (blank.length) warnings.push("Незаповнені поля — " + blank.join(", ") + ".");
  if (doc.acknowledgements?.some((entry) => !entry.fullName.trim())) warnings.push("У списку ознайомлених є рядок без ПІБ.");
  if (doc.sectionThreeBlocks?.some((block) => !block.text.trim() || block.items.some((item) => !item.text.trim()))) {
    warnings.push("У розділі 3 є блок без назви або порожній пункт.");
  }
  return warnings;
}
