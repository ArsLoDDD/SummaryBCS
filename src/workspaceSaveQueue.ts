function completion() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

interface PendingSave {
  payload: string;
  done: ReturnType<typeof completion>;
}

/** One writer, one replaceable pending snapshot and one shared drain promise. */
export class WorkspaceSaveQueue {
  private active: PendingSave | undefined;
  private pending: PendingSave | undefined;
  private draining: ReturnType<typeof completion> | undefined;

  constructor(private readonly save: (payload: string) => Promise<void>) {}

  get hasPending(): boolean {
    return this.active !== undefined || this.pending !== undefined;
  }

  /** Resolves once this snapshot, or a newer snapshot that supersedes it, is saved. */
  enqueue(payload: string): Promise<void> {
    // Apply replacements first. For A → B → A the queued B must not win.
    if (this.pending) {
      this.pending.payload = payload;
      return this.pending.done.promise;
    }
    if (this.active?.payload === payload) return this.active.done.promise;
    const done = completion();
    this.pending = { payload, done };
    this.startNext();
    return done.promise;
  }

  /** Waits until every active or pending save has settled successfully. */
  flush(): Promise<void> {
    if (!this.hasPending) return Promise.resolve();
    this.draining ??= completion();
    return this.draining.promise;
  }

  private startNext(): void {
    if (this.active || !this.pending) return;
    const entry = this.pending;
    this.pending = undefined;
    this.active = entry;
    let operation: Promise<void>;
    try {
      operation = this.save(entry.payload);
    } catch (error) {
      this.finish(entry, { error });
      return;
    }
    void operation.then(
      () => this.finish(entry),
      (error: unknown) => this.finish(entry, { error }),
    );
  }

  private finish(entry: PendingSave, failure?: { error: unknown }): void {
    this.active = undefined;
    if (failure) {
      entry.done.reject(failure.error);
      this.draining?.reject(failure.error);
      this.draining = undefined;
    } else {
      entry.done.resolve();
      if (!this.pending) {
        this.draining?.resolve();
        this.draining = undefined;
      }
    }
    this.startNext();
  }
}
