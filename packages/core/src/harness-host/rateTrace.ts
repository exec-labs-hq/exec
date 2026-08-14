import { closeSync, openSync, writeSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { performance } from 'node:perf_hooks';

import type { HarnessEvent } from './protocol.js';

export const HARNESS_RATE_TRACE_PATH_ENV = 'EXEC_HARNESS_RATE_TRACE_PATH';

export type HarnessDeliveryClass = 'durable' | 'coalesced' | 'transient';

/**
 * The complete T0 trace schema.
 *
 * Payload-bearing fields are deliberately impossible to represent here.
 */
export interface HarnessRateTraceRecord {
  schemaVersion: 1;
  harnessId: string;
  deliveryClass: HarnessDeliveryClass;
  semanticEventKind: string;
  encodedBytes: number;
  monotonicUs: number;
}

export interface HarnessRateTraceSink {
  record(record: Omit<HarnessRateTraceRecord, 'schemaVersion' | 'monotonicUs'>): void;
}

const FLUSH_RECORDS = 256;

export function deliveryClassForEvent(event: HarnessEvent): HarnessDeliveryClass {
  switch (event.kind) {
    case 'message_delta':
      return 'transient';
    case 'phase_changed':
    case 'commands_changed':
    case 'models_changed':
    case 'usage':
    case 'inventory_changed':
      return 'coalesced';
    case 'message_completed':
    case 'item_upsert':
    case 'activity':
    case 'approval_request':
    case 'question':
    case 'error':
    case 'turn':
      return 'durable';
  }
}

/** Opt-in payload-free T0 trace writer. */
export class HarnessRateTraceWriter implements HarnessRateTraceSink {
  private readonly descriptor: number;
  private readonly pending: string[] = [];
  private failed = false;

  constructor(
    path: string,
    private readonly onFailure: (category: string) => void,
  ) {
    if (!isAbsolute(path) || path.length > 4_096) {
      throw new Error('rate trace path must be a bounded absolute path');
    }
    this.descriptor = openSync(path, 'wx', 0o600);
  }

  record(record: Omit<HarnessRateTraceRecord, 'schemaVersion' | 'monotonicUs'>): void {
    if (this.failed) return;
    const safeRecord: HarnessRateTraceRecord = {
      schemaVersion: 1,
      harnessId: record.harnessId,
      deliveryClass: record.deliveryClass,
      semanticEventKind: record.semanticEventKind,
      encodedBytes: record.encodedBytes,
      monotonicUs: Math.round(performance.now() * 1_000),
    };
    this.pending.push(`${JSON.stringify(safeRecord)}\n`);
    if (this.pending.length >= FLUSH_RECORDS) this.flush();
  }

  close(): void {
    this.flush();
    closeSync(this.descriptor);
  }

  private flush(): void {
    if (this.failed || this.pending.length === 0) return;
    const bytes = Buffer.from(this.pending.join(''), 'utf8');
    this.pending.length = 0;
    try {
      let offset = 0;
      while (offset < bytes.length) {
        offset += writeSync(this.descriptor, bytes, offset, bytes.length - offset);
      }
    } catch {
      this.failed = true;
      this.onFailure('rate trace write failed');
    }
  }
}
