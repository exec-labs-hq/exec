export interface VoxAccessToken {
  token: string;
  expiresAt: number;
  generation: number;
}

type Waiter = {
  min: number;
  resolve: (value: VoxAccessToken) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

/** Short-lived, memory-only Exec bearer gate. Concurrent callers wait for the
 * native authority; the host itself coalesces them into one refresh. */
export class VoxAccessTokenHolder {
  #current: VoxAccessToken | null = null;
  #waiters: Waiter[] = [];

  constructor(
    private readonly request?: (minValiditySeconds: number, observedGeneration: number) => void,
  ) {}

  update(token: string, expiresAt: number, generation: number): void {
    if (this.#current && generation < this.#current.generation) return;
    this.#current = { token, expiresAt, generation };
    const pending = this.#waiters;
    this.#waiters = [];
    for (const waiter of pending) {
      const value = this.get(waiter.min);
      if (value) {
        clearTimeout(waiter.timer);
        waiter.resolve(value);
      } else {
        this.#waiters.push(waiter);
      }
    }
  }

  clear(): void {
    this.#current = null;
    for (const waiter of this.#waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('signed_out'));
    }
    this.#waiters = [];
  }

  get(minValiditySeconds = 120): VoxAccessToken | null {
    const value = this.#current;
    return value && value.expiresAt - Math.floor(Date.now() / 1000) >= minValiditySeconds
      ? { ...value }
      : null;
  }

  generation(): number {
    return this.#current?.generation ?? 0;
  }

  async require(minValiditySeconds = 120, timeoutMs = 10_000): Promise<VoxAccessToken> {
    const cached = this.get(minValiditySeconds);
    if (cached) return cached;

    this.request?.(minValiditySeconds, this.generation());
    return new Promise((resolve, reject) => {
      const waiter = {} as Waiter;
      waiter.min = minValiditySeconds;
      waiter.resolve = resolve;
      waiter.reject = reject;
      waiter.timer = setTimeout(() => {
        this.#waiters = this.#waiters.filter((candidate) => candidate !== waiter);
        reject(new Error('auth_refresh_timeout'));
      }, timeoutMs);
      this.#waiters.push(waiter);
    });
  }
}
