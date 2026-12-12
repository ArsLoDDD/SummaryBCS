import { invoke } from "@tauri-apps/api/core";
import { EditorArchiveQueue } from "./editorArchiveQueue";
import { notifyTransient } from "./notifications";

const listeners = new Set<() => void>();
const pending = new Map<string, symbol>();
const failed = new Set<string>();
const labels: Record<string, string> = {
  bcs: "БЧС", plan: "План польотів", br: "БР", pbd: "ПБД", journal: "ЖБД", settings: "Налаштування",
};
const notify = () => { for (const listener of listeners) listener(); };
const reason = (error: unknown) => typeof error === "string" ? error : error instanceof Error ? error.message : "Перевірте доступ до папки.";
export const archiveState = () => failed.size ? "error" : pending.size ? "saving" : "ready";
export function subscribeArchive(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const queue = new EditorArchiveQueue((key, cause) => {
  const label = labels[key.split(":")[0]] ?? "Архів";
  notifyTransient("error", label + ". Архів не оновлено. " + reason(cause));
});
export function enqueueArchive(key: string, write: () => Promise<void>) {
  const token = Symbol();
  pending.set(key, token);
  failed.delete(key);
  notify();
  queue.enqueue(key, async () => {
    try {
      await write();
      if (!pending.has(key) || pending.get(key) === token) failed.delete(key);
    } catch (error) {
      if (!pending.has(key) || pending.get(key) === token) failed.add(key);
      throw error;
    } finally {
      if (pending.get(key) === token) pending.delete(key);
      notify();
    }
  });
}
export function archiveDocument(key: string, item: object | (() => object)) {
  enqueueArchive(key, () => invoke<void>("editor_archive_write", { item: typeof item === "function" ? item() : item }));
}
export const flushArchive = () => queue.flush();
export async function openArchiveFolder() {
  try {
    await flushArchive();
    await invoke<void>("editor_archive_open");
  } catch (error) { notifyTransient("error", reason(error)); }
}
