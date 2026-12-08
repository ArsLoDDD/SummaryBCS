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
