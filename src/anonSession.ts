import type { AnonResult, DocKind, Rule, Source, SourceFile } from "./anonTypes";

const titles: Record<DocKind, string> = { word: "Документ", br: "БР", pbd: "ПБД", journal: "ЖБД", act: "Акт_пусків", table: "Таблиця" };
export function copyName(kind: DocKind, index: number, format?: Source["format"], title?: SourceFile["copyTitle"]) {
  const stem = (title?.label ?? titles[kind]) + "_ТЕСТ_" + String(index + 1).padStart(3, "0");
  return stem + (title?.date ? "_" + title.date : "") + "." + (format ?? (kind === "table" ? "xlsx" : "docx"));
}

export function checkSize(files: Pick<SourceFile, "sheets">[]) {
  let cells = 0, units = 0;
  for (const file of files) for (const sheet of file.sheets) for (const row of sheet) {
    cells += Math.max(1, row.length);
    for (const text of row) units += text.length;
    if (cells > 1_000_000 || units > 20_000_000) throw new Error("Завеликий обсяг даних. Розділіть пакет на кілька менших частин.");
  }
  if (files.length > 100) throw new Error("Додайте до 100 файлів за раз.");
}

export function replaceTextDoc(files: SourceFile[], index: number, replacement: SourceFile) {
  if (files[index]?.source?.docMode !== "text" || replacement.source?.format !== "docx"
    || replacement.source.docMode === "text" || !/\.docx$/iu.test(replacement.name)) {
    throw new Error("Виберіть документ Word у форматі DOCX з оформленням.");
  }
  // Retained ranges describe the old document's exact row and character
  // positions. Only the package-wide rules can be applied to the new one.
  const next = files.slice();
  next[index] = { ...replacement };
  delete next[index].retained;
  checkSize(next);
  return next;
}

export function exportPayload(result: AnonResult, reviewed: Set<number>, directory: string, originals: SourceFile[]) {
  if (!result.files.length || !result.files.every((_, i) => reviewed.has(i)))
    throw new Error("Спочатку перевірте кожну копію.");
  checkSize(result.files);
  // Only the local reader gets the source reference. No user rules, original
  // values or paths are embedded into the copies.
  const files = result.files.map(({ kind, sheets, edits }, i) => {
    const source = originals[i]?.source;
    if (!source || originals[i].kind !== kind) throw new Error("Додайте оригінал повторно.");
    if (source.docMode === "text") {
      if (source.format !== "txt") throw new Error("Додайте оригінал повторно.");
      // For a fallback DOC the review checkbox explicitly accepts TXT.
      return { kind, sheets, edits, source, textOnlyAccepted: true as const };
    }
    return { kind, sheets, edits, source };
  });
  return { directory, reviewed: true, reveal: true, files };
}

export type Progress = (done: number) => void;
export function processLocally(files: SourceFile[], rules: Rule[], report: Progress, signal: AbortSignal) {
  return new Promise<AnonResult>((resolve, reject) => {
    if (signal.aborted) { reject(new Error("Обробку скасовано.")); return; }
    let worker: Worker | undefined;
    let stopped = false;
    function close() {
      worker?.terminate();
      signal.removeEventListener("abort", cancel);
      stopped = true;
    }
    function cancel() {
      close();
      reject(new Error("Обробку скасовано."));
    }
    function finish(result?: AnonResult) {
      if (stopped) return;
      close();
      if (!result) reject(new Error("Не вдалося завершити обробку. Спробуйте додати менше файлів."));
      else resolve(result);
    }
    // Some older desktop WebViews cannot start a module worker from an app URL.
    // The fallback uses the exact same local transform, never a remote service.
    async function fallback() {
      worker?.terminate();
      if (stopped) return;
      try {
        const { anonymize } = await import("./anonEngine");
        if (!stopped) finish(anonymize(files, rules, report));
      } catch { finish(); }
    }
    signal.addEventListener("abort", cancel, { once: true });
    try {
      worker = new Worker(new URL("./anonWorker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }) => {
        if (typeof data.done === "number") report(data.done);
        else finish(data.result);
      };
      worker.onerror = (event) => { event.preventDefault(); void fallback(); };
      worker.onmessageerror = () => finish();
      worker.postMessage({ files, rules });
    } catch { void fallback(); }
  });
}
