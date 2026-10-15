import { performance } from "node:perf_hooks";

export interface Measurement {
  calls: number;
  wallMs: number;
  cpuUs: number;
}
export interface OpenObservation {
  spans: Record<string, Measurement>;
  work: Record<string, number>;
  recoveryAccepted: boolean;
}

/** Diagnostic-only nested spans overlap; they must never be added together. */
export class OpenMeter {
  active?: OpenObservation;
  bindingDepth = 0;
  codecKind?: "encode" | "decode";

  start(): OpenObservation {
    return (this.active = { spans: {}, work: {}, recoveryAccepted: false });
  }

  count(key: string): void {
    if (this.active) this.active.work[key] = (this.active.work[key] ?? 0) + 1;
  }

  begin(key: string): () => void {
    const row = this.active;
    if (!row) return () => {};
    const start = performance.now();
    const cpu = process.cpuUsage();
    return () => {
      const elapsed = performance.now() - start;
      const used = process.cpuUsage(cpu);
      const value = (row.spans[key] ??= { calls: 0, wallMs: 0, cpuUs: 0 });
      value.calls++;
      value.wallMs += elapsed;
      value.cpuUs += used.user + used.system;
    };
  }

  sync<T>(key: string, fn: () => T): T {
    const finish = this.begin(key);
    try {
      return fn();
    } finally {
      finish();
    }
  }

  async async<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const finish = this.begin(key);
    try {
      return await fn();
    } finally {
      finish();
    }
  }

  codec<T>(kind: "encode" | "decode", fn: () => T): T {
    const previous = this.codecKind;
    this.codecKind = kind;
    if (kind === "decode") {
      this.count(this.bindingDepth ? "bindingDecode" : "projectionDecode");
    }
    try {
      return this.sync(`codec${kind === "encode" ? "Encode" : "Decode"}`, fn);
    } finally {
      this.codecKind = previous;
    }
  }
}
