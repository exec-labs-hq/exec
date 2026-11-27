/**
 * Observability for a vendor frame this Exec release does not map.
 *
 * A managed harness emits many routine control-plane notifications we do not
 * translate (session config, compaction, world-state, and so on). These are
 * normal, not failures. Surfacing each one as a transcript fault - as an earlier
 * "total handling" pass did - makes an ordinary turn look broken and settles
 * nothing useful for the user.
 *
 * So an unmapped frame is handled the way t3code's `handleUnknownServerNotification`
 * handles it: kept observable in diagnostics, never rendered into the user's
 * transcript. It is not a silent drop - it is a quiet, logged one. A frame that
 * genuinely needs product behavior earns an explicit per-adapter mapping instead.
 */

import type { HarnessRuntimeRawSource } from './runtimeEvent.js';
import { processLogger } from '../logging/index.js';
import { metrics } from '../metrics/index.js';
import { harnessLabel } from './sessionMetrics.js';

type UnknownVendorSource = Extract<HarnessRuntimeRawSource, 'vendor_notification' | 'vendor_request'>;

const SAFE_VENDOR_METHOD = /^[A-Za-z0-9._:/-]{1,160}$/u;

/**
 * Record an unmapped vendor frame for diagnostics without touching the transcript.
 *
 * Method names are vendor protocol identifiers, not user content, and are still
 * constrained to the runtime raw redactor's grammar before they are logged.
 */
export function noteUnknownVendorEvent(
  harnessId: string,
  source: UnknownVendorSource,
  method: unknown,
): void {
  const safeMethod = typeof method === 'string' && SAFE_VENDOR_METHOD.test(method)
    ? method
    : undefined;
  const kind = source === 'vendor_request' ? 'request' : 'notification';
  processLogger().child({ component: harnessId }).warn('unmapped vendor event', { kind, method: safeMethod });
  metrics.inc('exec_agent_unknown_vendor_events_total', { harness: harnessLabel(harnessId) });
}
