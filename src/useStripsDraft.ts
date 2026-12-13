import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { registerWorkspaceFlush } from "./workspaceClose";
import { WorkspaceSaveQueue } from "./workspaceSaveQueue";

type Status = "saved" | "saving" | "error";

/** Superseded snapshots lose their timer, not the write already in progress.
 * A window close bypasses the delay and shares any in-flight operation. */
export function scheduleDraft(queue: WorkspaceSaveQueue, encode: () => string, status: (next: Status) => void) {
  let disposed = false;
  let submitted: Promise<void> | undefined;
  function submit() {
    clearTimeout(timer);
    if (!submitted) {
      submitted = Promise.resolve().then(() => queue.enqueue(encode())).then(() => {
        if (!disposed) status("saved");
      }, (error) => {
        submitted = undefined;
        if (!disposed) status("error");
        throw error;
      });
    }
    return submitted;
  }
  status("saving");
  const timer = setTimeout(() => { void submit().catch(() => {}); }, 250);
  const unregister = registerWorkspaceFlush(async () => {
    await submit();
    await queue.flush();
  });
  return () => { disposed = true; clearTimeout(timer); unregister(); };
}

export function useStripsDraft<T>(
  variant: "strips" | "strips-registry", value: T, setValue: (next: T) => void,
  restore: (payload: string | null) => T | null | undefined, busy: boolean, editing: boolean,
) {
  const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const [ready, setReady] = useState(!native);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>("saved");
  const queue = useMemo(() => new WorkspaceSaveQueue((payload) =>
    invoke<void>("save_workspace_draft", { variant, payload })), [variant]);
  useEffect(() => {
    if (!native) return;
    let disposed = false;
    void invoke<string | null>("load_workspace_draft", { variant }).then((payload) => {
      if (disposed) return;
      // Only a missing file starts a new draft. Corrupt or locked files must
      // never be replaced by a freshly mounted empty editor.
      const restored = restore(payload);
      if (restored === null) { setStatus("error"); return; }
      if (restored !== undefined) setValue(restored);
      setReady(true);
    }).catch(() => { if (!disposed) setStatus("error"); });
    return () => { disposed = true; };
  }, [attempt, native, restore, setValue, variant]);
  useEffect(() => {
    if (native && ready) return scheduleDraft(queue, () => JSON.stringify(value), setStatus);
  }, [native, queue, ready, value]);
  useEffect(() => {
    if (!native || (!busy && !editing)) return;
    return registerWorkspaceFlush(async () => {
      if (busy) throw new Error("Триває робота з файлом. Дочекайтеся її завершення.");
      throw new Error("Збережіть або скасуйте зміни у відкритій картці.");
    });
  }, [native, busy, editing]);
  return { ready, status, native, retry() { setStatus("saved"); setAttempt((previous) => previous + 1); } };
}
