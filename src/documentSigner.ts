import type { DocumentRequisites } from "./documentRequisites";
import type { BrAcknowledgement } from "./brFormModel";

export interface SignerFields {
  signer_position: string;
  signer_rank: string;
  signer_given_name: string;
  signer_surname: string;
}

export function primarySigner(settings?: DocumentRequisites): BrAcknowledgement {
  return {
    id: "default",
    position: settings?.signerPosition?.trim() ?? "",
    rank: settings?.signerRank?.trim() ?? "",
    fullName: settings?.signerFullName?.trim() ?? "",
  };
}

export function pbdSignerProfiles(settings?: DocumentRequisites): BrAcknowledgement[] {
  if (!settings) return [];
  const main = primarySigner(settings);
  const names = new Set<string>();
  return [main, ...(settings.acknowledgementSigners ?? []).map((entry) => ({ ...entry, id: "saved:" + entry.id }))]
    .filter(({ fullName, rank, position }) => {
      const key = [fullName, rank, position].map((value) => value.normalize().trim().replace(/\s+/gu, " ").toLocaleLowerCase("uk")).join("\0");
      if (!fullName.trim() || names.has(key)) return false;
      names.add(key);
      return true;
    });
}

/** Accept both Ім’я ПРІЗВИЩЕ and ПРІЗВИЩЕ Ім’я. Keep all words available for correction. */
export function previewPbdSigner(profile: BrAcknowledgement): SignerFields {
  const parts = profile.fullName.trim().split(/\s+/u);
  const upper = (word: string) => /\p{Lu}/u.test(word) && !/\p{Ll}/u.test(word);
  const firstIsSurname = parts.length > 1 && upper(parts[0]) && !upper(parts[parts.length - 1]);
  const surname = parts.length === 1 ? "" : firstIsSurname ? parts.shift()! : parts.pop()!;
  return { signer_position: profile.position.trim(), signer_rank: profile.rank.trim(),
    signer_given_name: parts.join(" "), signer_surname: surname };
}

/** Only new reports inherit settings. A temporary signer belongs to one date. */
export function pbdSignerDefaults(settings?: DocumentRequisites): Partial<SignerFields> {
  const signer = primarySigner(settings);
  return signer.fullName || signer.rank || signer.position ? previewPbdSigner(signer) : {};
}
