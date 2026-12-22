import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { registerWorkspaceFlush, trackWorkspaceOperation } from "./workspaceClose";
import { notifyTransient } from "./notifications";
import { decodeActs, emptyActs, encodeActs, type LaunchState } from "./launchActs";
import { errorText } from "./usePbdSummaryDraft";

const variant = "launch-acts";
type Commit = (next: LaunchState) => Promise<void>;
const native = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

// Persist the whole transaction before reflecting a retirement in either
// list. A failed write, blocked draft or canceled export must leave both intact.
export function useLaunchActs(active: boolean) {
  const [state, setState] = useState(emptyActs);
  const [ready, setReady] = useState(!native());
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (!active || ready || !native()) return;
    let cancelled = false;
    void invoke<string | null>("load_workspace_draft", { variant }).then((raw) => {
      if (cancelled) return;
      setState(decodeActs(raw));
      setReady(true);
      setError("");
    }).catch((e) => { if (!cancelled) setError(errorText(e)); });
    return () => { cancelled = true; };
  }, [ready, active, retry]);
  useEffect(() => registerWorkspaceFlush(async () => { await pending.current; }), []);
  const run = useCallback((action: (commit: Commit) => Promise<void>) => {
    if (!ready || pending.current) return;
    setBusy(true);
    void trackWorkspaceOperation(pending, () => action(async (next) => {
      const payload = encodeActs(next);
      if (native()) await invoke("save_workspace_draft", { variant, payload });
      setState(next);
    })).catch((e) => notifyTransient("error", errorText(e))).finally(() => setBusy(false));
  }, [ready]);
  return { ready, state, busy, run, error, retry: () => { setRetry((v) => v + 1); setError(""); } };
}
