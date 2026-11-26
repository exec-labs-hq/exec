export class FakeTimeline {
  private readonly callbacks: Array<{ at: number; dur: number; fn: (p: number, t: number) => void }> = [];
  public readonly tweens: Array<{ method: string; target: unknown; vars: Record<string, unknown>; pos: number }> = [];
  private currentTime = 0;

  to(target: Record<string, unknown>, vars: Record<string, unknown>, pos = 0): this {
    const dur = typeof vars.duration === 'number' ? vars.duration : 0;
    const startVal: Record<string, number> = {};
    for (const [k, v] of Object.entries(vars)) {
      if (typeof v === 'number' && typeof target[k] === 'number') startVal[k] = target[k] as number;
    }
    this.tweens.push({ method: 'to', target, vars, pos });
    this.callbacks.push({
      at: pos,
      dur,
      fn: (p) => {
        for (const [k, s] of Object.entries(startVal)) {
          const end = vars[k] as number;
          target[k] = s + (end - s) * p;
        }
        if (typeof vars.onUpdate === 'function') (vars.onUpdate as () => void)();
      },
    });
    return this;
  }

  from(target: unknown, vars: Record<string, unknown>, pos = 0): this {
    this.tweens.push({ method: 'from', target, vars, pos });
    return this;
  }

  fromTo(target: unknown, fromVars: Record<string, unknown>, toVars: Record<string, unknown>, pos = 0): this {
    this.tweens.push({ method: 'fromTo', target, vars: { ...fromVars, ...toVars }, pos });
    return this;
  }

  set(target: Record<string, unknown>, vars: Record<string, unknown>, pos = 0): this {
    this.tweens.push({ method: 'set', target, vars, pos });
    this.callbacks.push({
      at: pos,
      dur: 0,
      fn: () => {
        for (const [k, v] of Object.entries(vars)) {
          if (k !== 'onUpdate') target[k] = v;
        }
        if (typeof vars.onUpdate === 'function') (vars.onUpdate as () => void)();
      },
    });
    return this;
  }

  eventCallback(type: string, fn: () => void): this {
    if (type === 'onUpdate') {
      this.callbacks.push({ at: 0, dur: 999, fn: () => fn() });
    }
    return this;
  }

  time(): number {
    return this.currentTime;
  }

  seek(t: number): void {
    this.currentTime = t;
    for (const item of this.callbacks) {
      if (t < item.at) continue;
      const p = item.dur <= 0 ? 1 : Math.min(1, Math.max(0, (t - item.at) / item.dur));
      item.fn(p, t);
    }
  }
}
