type Write = () => Promise<void>;
interface Job { action: Write; retry?: boolean }

/** One archive writer across all dates. Each document gets its own debounce window. */
export class EditorArchiveQueue {
  private readonly delayed = new Map<string, { action: Write; timer: ReturnType<typeof setTimeout> }>();
  private readonly ready = new Map<string, Job>();
  private readonly failed = new Map<string, Write>();
  private readonly waiters: (() => void)[] = [];
  private running = false;

  constructor(private readonly onError: (key: string, error: unknown) => void, private readonly delayMs = 1100) {}

  enqueue(key: string, action: Write): void {
    const previous = this.delayed.get(key);
    if (previous) {
      clearTimeout(previous.timer);
      this.delayed.delete(key);
    }
    this.ready.delete(key);
    this.failed.delete(key);
    if (this.waiters.length) {
      // An edit arriving during a flush must finish before the window closes.
      this.ready.set(key, { action });
      return;
    }
    const timer = setTimeout(() => {
      this.delayed.delete(key);
      this.ready.set(key, { action });
      void this.drain();
    }, this.delayMs);
    this.delayed.set(key, { action, timer });
  }

  /** Drain all keys, including in-flight work. Archive failures never reject a draft flush. */
  flush(): Promise<void> {
    if (!this.waiters.length) {
      for (const [key, action] of this.failed) this.ready.set(key, { action, retry: true });
      this.failed.clear();
      for (const [key, { action, timer }] of this.delayed) {
        clearTimeout(timer);
        this.ready.set(key, { action });
      }
      this.delayed.clear();
    }
    const completion = new Promise<void>((resolve) => this.waiters.push(resolve));
    void this.drain();
    return completion;
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    for (const [key, { action, retry }] of this.ready) {
      this.ready.delete(key);
      try {
        await action();
      } catch (error) {
        // A newer snapshot invalidates the failed write even while its timer is still running.
        if (!retry && !this.ready.has(key) && !this.delayed.has(key)) this.failed.set(key, action);
        try { await this.onError(key, error); } catch { /* Notifications cannot block the next write. */ }
      }
    }
    this.running = false;
    for (const resolve of this.waiters.splice(0)) resolve();
  }
}
