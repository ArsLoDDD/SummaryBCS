interface Preview {
  render: () => Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/** The editor displays one Word preview at a time. Keep at most the current
 * render and the most recent edit, including when switching documents. */
export class WordPreviewQueue {
  private running = false;
  private pending?: Preview;

  enqueue(render: () => Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.pending?.resolve();
      this.pending = { render, resolve, reject };
      if (!this.running) void this.drain();
    });
  }

  private async drain() {
    this.running = true;
    while (this.pending) {
      const current = this.pending;
      this.pending = undefined;
      try {
        await current.render();
        current.resolve();
      } catch (error) {
        current.reject(error);
      }
    }
    this.running = false;
  }
}

export const wordPreviews = new WordPreviewQueue();
