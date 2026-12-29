import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { restoreSummaryBcsSettings } from "./bcsSettings";
import { notifyTransient } from "./notifications";
import { encodePbdSummary, newPbdSummary, restorePbdSummary, type PbdSummaryState } from "./pbdSummaryModel";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";

const variant = "pbd-summary";
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const native = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function readDraft() {
  const json = await invoke<string | null>("load_workspace_draft", { variant });
  if (json !== null) return restorePbdSummary(json);
  const empty = newPbdSummary();
  try {
    const settings = restoreSummaryBcsSettings(await invoke<string | null>("load_workspace_draft", { variant: "summary-settings" }));
    empty.header.shortName = settings.battalionName;
    empty.header.regiment = settings.regimentName ?? "";
  } catch { /* Independent settings must not prevent opening a new report. */ }
  return empty;
}

// Keep the most recent import and all edits together. Never write before a successful read.
export function usePbdSummaryDraft(active: boolean) {
  const [state, setState] = useState(() => newPbdSummary());
  const [loaded, setLoaded] = useState(!native());
  const [status, setStatus] = useState<"loading" | "saved" | "saving" | "failed">("loading");
  const [attempt, setAttempt] = useState(0);
  const data = useRef(state);
  const last = useRef(state);
  const ready = useRef(false);
  const read = useRef<Promise<PbdSummaryState> | null>(null);
  const queue = useMemo(() => new WorkspaceSaveQueue((payload) => invoke<void>("save_workspace_draft", { variant, payload })), []);
  useEffect(() => {
    if (!active || loaded || !native()) return;
    let stopped = false;
    read.current ??= readDraft();
    void read.current.then((value) => {
      if (stopped) return;
      last.current = data.current = value;
      ready.current = true;
      setState(value);
      setStatus("saved");
      setLoaded(true);
    }).catch((err: unknown) => {
      if (stopped) return;
      read.current = null;
      setStatus("failed");
      notifyTransient("error", "Чернетку зведеного ПБД не відкрито. " + errorText(err));
    });
    return () => { stopped = true; };
  }, [active, attempt, loaded]);

  const update = useCallback((next: PbdSummaryState) => {
    data.current = next;
    setState(next);
    if (native()) setStatus("saving");
  }, []);
  const flush = useCallback(async () => {
    const value = data.current;
    if (!ready.current || value === last.current && !queue.hasPending) return;
    try {
      await queue.enqueue(encodePbdSummary(value));
      last.current = value;
      if (value === data.current) setStatus("saved");
    } catch (error) {
      if (value === data.current) setStatus("failed");
      throw error;
    }
  }, [queue]);
  useEffect(() => {
    if (!loaded || !native() || state === last.current && !queue.hasPending) return;
    const timer = window.setTimeout(() => {
      void flush().catch((error) => notifyTransient("error", "Не вдалося зберегти чернетку ПБД. " + errorText(error)));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [state, attempt, flush, loaded, queue]);

  return { state, update, loaded, status, native: native(), flush,
    retry() { setStatus(loaded ? "saving" : "loading"); setAttempt((n) => n + 1); } };
}
