import type { BrDocument } from "./brModel";

// Reserve space for .docx on file systems with a 255-byte component limit.
const MAX_TITLE_BYTES = 240;
const cleanPart = (value = "") => value.replace(/[\p{Cc}<>:"/\\|?*]/gu, " ").replace(/\s+/gu, " ").trim();

/** Only explicit document requisites and the optional human-written description enter the file name. */
export function suggestedBrTitle(document: BrDocument): string {
  const fields = document.fieldValues;
  const number = cleanPart(fields["{{Номер БР}}"]).replace(/^[№#\s]+/u, "");
  const date = cleanPart(fields["{{Дата документа}}"]);
  const time = cleanPart(fields["{{Час документа}}"]?.replace(/:/gu, "."));
  const description = cleanPart(document.shortDescription).replace(/(?:\.docx)+$/iu, "").trim();
  const title = ["БР КР", number && `№${number}`, date && `від ${date}`, time, description].filter(Boolean).join(" ");
  const { read } = new TextEncoder().encodeInto(title, new Uint8Array(MAX_TITLE_BYTES));
  return title.slice(0, read).replace(/[. ]+$/u, "");
}
