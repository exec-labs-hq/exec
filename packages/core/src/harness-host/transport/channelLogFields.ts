/**
 * Closed classification of the fields a harness channel may persist.
 *
 * Vendor error names, error codes and free-form strings can be arbitrary text,
 * so only fixed-shape values survive; everything else is dropped.
 */
import type { LogFields } from '../../logging/index.js';
import { constants } from 'node:os';

const CODES = new Set([
  'child_output', 'child_stderr', 'non_json_line', 'notify_failed', 'reply_failed',
  'server_request_failed', 'spawn_failed', 'unknown_reply', 'write_failed',
]);
const COUNTERS = new Set(['lines', 'bytes', 'exit_code', 'packs']);

export function classifiedChannelFields(fields: LogFields | undefined): LogFields | undefined {
  if (!fields) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (COUNTERS.has(key) && typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (key === 'code' && typeof value === 'string' && CODES.has(value)) out[key] = value;
    else if (key === 'source' && (value === 'stdout' || value === 'stderr')) out[key] = value;
    else if (key === 'signal' && typeof value === 'string' && Object.hasOwn(constants.signals, value)) out[key] = value;
    else if (key === 'error' && value !== undefined) out.error_class = 'error';
  }
  return out;
}
