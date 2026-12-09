/**
 * Per-key FIFO async mutex. Serializes read-modify-write operations targeting the same key
 * while allowing operations on distinct keys to run concurrently. A rejected task never
 * poisons subsequent queued tasks.
 */
export class KeyedAsyncMutex {
  private readonly chains = new Map<string, Promise<void>>();

  run<T>(key: string, action: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(key) ?? Promise.resolve();
    const result = previous.then(action, action);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.chains.set(key, tail);
    void tail.finally(() => {
      if (this.chains.get(key) === tail) {
        this.chains.delete(key);
      }
    });
    return result;
  }

  get activeCount(): number {
    return this.chains.size;
  }
}
