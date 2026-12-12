/** Form slots for manually entered text and administrative acknowledgements. */
export const BR_ACKNOWLEDGEMENTS_MARKER = "{{Ознайомлені}}";
export const BR_FORM_SECTION_MARKERS = [
  "{{Розділ 1}}", "{{Розділ 2}}", "{{Розділ 3}}", "{{Розділ 4}}", "{{Розділ 5}}",
] as const;
export const BR_FORM_MARKERS: ReadonlySet<string> = new Set([
  "{{Кому адресована БР}}", "КОРОТКА_НАЗВА_ПІДРОЗДІЛУ", "{{Чия БР}}",
  "{{Старший підрозділ}}", "{{Повна назва підрозділу}}", "{{Номер БР}}",
  "{{Назва КСП}}", "{{Населений пункт КСП}}", "{{Дата документа}}", "{{Час документа}}",
  "{{Посада підписанта}}", "{{Звання підписанта}}", "{{Підписант}}",
  BR_ACKNOWLEDGEMENTS_MARKER, ...BR_FORM_SECTION_MARKERS,
]);
export const BR_FORM_DEFAULTS: Readonly<Record<string, string>> = {
  "{{Розділ 1}}": "Згідно щоденного розвідувального зведення.",
  "{{Розділ 2}}": "По запиту.",
  "{{Розділ 4}}": "Без змін.",
  "{{Розділ 5}}": "З отриманням даного бойового розпорядження.",
};
export const BR_ACKNOWLEDGEMENTS_LIMIT = 30;
export interface BrAcknowledgement { id: string; position: string; rank: string; fullName: string }

type Signer = Omit<BrAcknowledgement, "id">;
export const normalizedSignerValue = (value: string) => value.normalize().trim().replace(/\s+/gu, " ").toLocaleLowerCase("uk");
export const sameSignerProfile = (a: Signer, b: Signer) =>
  (["position", "rank", "fullName"] as const).every((key) => normalizedSignerValue(a[key]) === normalizedSignerValue(b[key]));

/** Only the explicit full slot contract opts a template into the form. */
export function isBrFormTemplate(paragraphs: readonly { text: string }[]): boolean {
  const required = new Set<string>(["{{Кому адресована БР}}", "{{Чия БР}}", BR_ACKNOWLEDGEMENTS_MARKER, ...BR_FORM_SECTION_MARKERS]);
  for (const { text } of paragraphs) {
    for (const marker of text.matchAll(/\{\{[^{}\r\n]+\}\}/gu)) required.delete(marker[0]);
    if (required.size === 0) return true;
  }
  return false;
}

export function restoreBrAcknowledgements(value: unknown): BrAcknowledgement[] | undefined {
  if (value === undefined) return undefined;
  const fail = () => new Error("Некоректні підписанти в блоці «Ознайомлений». Попередні дані не змінено.");
  if (!Array.isArray(value) || value.length > BR_ACKNOWLEDGEMENTS_LIMIT) throw fail();
  const ids = new Set<string>();
  const valid = (input: unknown, maxLength: number): input is string => typeof input === "string"
    && input.length <= maxLength && Array.from(input).every((character) => {
      const code = character.codePointAt(0)!;
      return code >= 32 && !(code >= 0x7f && code <= 0x9f)
        && !(code >= 0xd800 && code <= 0xdfff) && code !== 0xfffe && code !== 0xffff;
    });
  return Array.from(value, (record) => {
    if (!record || typeof record !== "object" || Array.isArray(record)
      || !valid(record.id, 128) || !record.id.trim() || ids.has(record.id)
      || !valid(record.position, 500) || !valid(record.rank, 100) || !valid(record.fullName, 500)) throw fail();
    ids.add(record.id);
    return { id: record.id, position: record.position, rank: record.rank, fullName: record.fullName };
  });
}

export function formatBrAcknowledgements(entries: readonly BrAcknowledgement[]): string {
  return entries.map(({ position, rank, fullName }) => {
    const name = fullName.trim();
    const nameLine = rank.trim() + (name ? "\t" + name : "");
    return [position.trim(), nameLine].filter(Boolean).join("\n");
  }).filter(Boolean).join("\n\n");
}
