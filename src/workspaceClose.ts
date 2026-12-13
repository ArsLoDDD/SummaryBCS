const flushers = new Set<() => Promise<void>>();

/** Track the complete dialog/write operation; rejection remains visible to close waiters. */
export function trackWorkspaceOperation(pending: { current: Promise<void> | null }, action: () => Promise<void>): Promise<void> {
  if (pending.current) return pending.current;
  const operation = Promise.resolve().then(action);
  pending.current = operation;
  const clear = () => { if (pending.current === operation) pending.current = null; };
  void operation.then(clear, clear);
  return operation;
}

/** All mounted editors finish their own save queue before the window closes. */
export function registerWorkspaceFlush(flush: () => Promise<void>): () => void {
  flushers.add(flush);
  return () => { flushers.delete(flush); };
}

export async function flushWorkspaceSaves(): Promise<void> {
  await Promise.all([...flushers].map((flush) => flush()));
}

/** Capture writers before unmounting. Drain even failed peers completely so
 * no detached writer can finish after an import or a fresh editor generation. */
export function captureWorkspaceSaves(): () => Promise<void> {
  const captured = [...flushers];
  return async () => {
    const results = await Promise.allSettled(captured.map((flush) => Promise.resolve().then(flush)));
    const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failed) throw failed.reason;
  };
}

export type CloseState =
  | { phase: "saving" | "closing" }
  | { phase: "failed"; step: "saving" | "closing"; detail: string }
  | null;

/** A timed-out save is still owned by its writer. Only a current request may
 * proceed to window destruction, even if an older writer settles much later. */
export function createCloseController(
  save: () => Promise<void>, destroy: () => Promise<void>, publish: (state: CloseState) => void,
  acknowledge: () => Promise<void>,
) {
  let state: CloseState = null;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function show(next: CloseState) {
    clearTimeout(timer);
    state = next;
    publish(next);
  }
  function begin(step: "saving" | "closing") {
    const attempt = { phase: step };
    show(attempt);
    const active = () => !disposed && state === attempt;
    function fail(reason: unknown) {
      if (!active()) return;
      const detail = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "";
      show({ phase: "failed", step, detail: detail || "Програма не отримала підтвердження операції." });
    }
    timer = setTimeout(() => fail(step === "saving"
      ? "Збереження триває понад 10 секунд. Перевірте, чи немає відкритого вікна вибору файлу."
      : "Система не підтвердила закриття вікна протягом 10 секунд."), 10_000);
    void Promise.resolve().then(() => {
      if (active()) return step === "saving" ? save() : destroy();
    }).then(() => {
      if (!active()) return;
      clearTimeout(timer);
      if (step === "saving") begin("closing");
    }, fail);
  }
  return {
    request(event: { preventDefault: () => void }) {
      // Tauri auto-destroys if *any* close listener doesn't prevent its own event.
      event.preventDefault();
      // Every click signals a responsive webview, even while a previous
      // request is still draining writers. Never block exit on the signal.
      void acknowledge().catch(() => undefined);
      if (!disposed && !state) begin("saving");
    },
    cancel() {
      if (!disposed && state && state.phase !== "closing") show(null);
    },
    retry() {
      if (!disposed && state?.phase === "failed") begin(state.step);
    },
    discard() {
      if (!disposed && state?.phase === "failed" && state.step === "saving") begin("closing");
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
    },
  };
}
