import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ImportPreview } from "./model";
import { housingBoard, readHousingDraft, type HousingDraft } from "./summaryHousing";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";
import { registerWorkspaceFlush } from "./workspaceClose";

const variant = "summary-locations";

export function useSummaryHousing(preview: ImportPreview | null, native: boolean) {
  const [draft, setDraft] = useState(() => readHousingDraft(null));
  const [ready, setReady] = useState(!native);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const reading = useRef<Promise<HousingDraft> | null>(null);
  const unsaved = useRef<HousingDraft | null>(null);
  const queue = useMemo(() => new WorkspaceSaveQueue((payload) =>
    invoke<void>("save_workspace_draft", { variant, payload })), []);

  useEffect(() => {
    if (!native) return;
    let disposed = false;
    reading.current ??= invoke<string | null>("load_workspace_draft", { variant }).then(readHousingDraft);
    void reading.current.then((loaded) => {
      if (!disposed) { setDraft(loaded); setReady(true); }
    }).catch(() => {
      if (!disposed) setError("Не вдалося прочитати правки локацій. Збережені дані залишено без змін. Перезапустіть Зведення.");
    });
    return () => { disposed = true; };
  }, [native]);

  const persist = useCallback(async (next: HousingDraft) => {
    if (!native) return;
    unsaved.current = next;
    setSaving(true);
    setError("");
    try {
      await queue.enqueue(JSON.stringify(next));
      if (unsaved.current === next) unsaved.current = null;
    } catch (cause) {
      if (unsaved.current === next) setError("Не вдалося зберегти правки локацій на комп’ютері. " + String(cause));
      throw cause;
    } finally {
      if (!unsaved.current || unsaved.current === next) setSaving(false);
    }
  }, [native, queue]);

  // Queue immediately on a user action, including when the window is closed
  // before the next React effect. Retry a failed final write on close.
  useEffect(() => registerWorkspaceFlush(async () => {
    if (!queue.hasPending && unsaved.current) await persist(unsaved.current);
    await queue.flush();
  }), [persist, queue]);

  const board = useMemo(() => preview && ready ? housingBoard(preview, draft) : null, [preview, ready, draft]);
  function update(next: HousingDraft) {
    if (!ready) return;
    setDraft(next);
    void persist(next).catch(() => { /* Kept on screen with a retry action. */ });
  }
  return { board, draft, update, ready, saving, error };
}
