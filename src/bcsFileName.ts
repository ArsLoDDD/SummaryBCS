// The longest prefix and date together take 40 UTF-8 bytes. Leave room on
// filesystems with a 255-byte component limit without splitting a character.
export function safeFilePart(value: string, fallback = "Підрозділ"): string {
  const part = value.replace(/[\\/:*?"<>|\p{Cc}]+/gu, "-").replace(/[\s\u0085]+/gu, " ").trim();
  const { read } = new TextEncoder().encodeInto(part, new Uint8Array(215));
  return part.slice(0, read).replace(/[. ]+$/u, "") || fallback;
}

export function bcsFileName(kind: "editor" | "summary", shortName: string, reportDate: string): string {
  const date = reportDate.replace(/^(\d{4})-(\d{2})-(\d{2})$/u, "$3.$2.$1");
  const prefix = kind === "summary" ? "Зведений БЧС" : "БЧС";
  const name = safeFilePart(shortName, kind === "summary" ? "" : "Підрозділ");
  return [prefix, name, date].filter(Boolean).join(" ") + ".xlsx";
}
