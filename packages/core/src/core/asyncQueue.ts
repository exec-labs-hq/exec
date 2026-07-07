/**
 * Tiny async queue: producers `put`, consumers `await get`. Used to bridge
 * callback/thread producers (subprocess reader, audio threads) into async
 * iterators, mirroring asyncio.Queue from the Python original.
 */

export class AsyncQueue<T> {
  private items: T[] = [];
  private waiters: Array<(v: T) => void> = [];

  put(item: T): void {
    const w = this.waiters.shift();
    if (w) w(item);
    else this.items.push(item);
  }

  get(): Promise<T> {
    const item = this.items.shift();
    if (item !== undefined) return Promise.resolve(item);
    return new Promise<T>((resolve) => this.waiters.push(resolve));
  }

  /** Async iterator that ends when `sentinel` (default null) is received. */
  async *drain(sentinel: T): AsyncIterator<T> {
    while (true) {
      const item = await this.get();
      if (item === sentinel) return;
      yield item;
    }
  }
}
