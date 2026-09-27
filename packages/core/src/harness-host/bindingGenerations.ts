/** Keep recent retired generations for reconnects without retaining every past conversation. */
export const MAX_RETAINED_BINDING_GENERATIONS = 1_024;

export class BoundedBindingGenerations {
  private readonly generations = new Map<string, number>();

  get size(): number {
    return this.generations.size;
  }

  next(sessionId: string, liveSessionIds: ReadonlySet<string>): number {
    const generation = (this.generations.get(sessionId) ?? 0) + 1;
    this.generations.delete(sessionId);
    this.generations.set(sessionId, generation);
    this.prune(liveSessionIds);
    return generation;
  }

  clear(): void {
    this.generations.clear();
  }

  private prune(liveSessionIds: ReadonlySet<string>): void {
    while (this.generations.size > MAX_RETAINED_BINDING_GENERATIONS) {
      const retired = [...this.generations.keys()].find((sessionId) => !liveSessionIds.has(sessionId));
      if (!retired) return;
      this.generations.delete(retired);
    }
  }
}
