import { EVENT_SCHEMAS } from './event-schemas.js';
import { count, id, object, text } from './schema.js';
import { CORE_EVENT_MANIFEST } from '../../../../packages/core/src/exec-protocol/event-manifest.generated.js';
import { EVENTS } from '../../ui/platform/tauri/event-contract.js';

export const CORE_EVENT_NAMES: ReadonlySet<string> = new Set(
  CORE_EVENT_MANIFEST.map((entry) => entry.event),
);

export const SHELL_EVENT_NAMES: ReadonlySet<string> = new Set([
  ...Object.values(EVENTS),
  'voice:transcript',
  'voice:narration',
  'voice:tool_call',
  'dictation:pill',
  'studio://file-operation',
  'studio://drop',
  'studio://sync',
  'studio://history',
  'studio://conflict',
  'studio://saved',
  'studio://catalog-changed',
  'studio://save-failed',
  'studio://project-state',
  'studio://host',
  'studio://generation',
  'studio://run-activity',
  'studio://run',
  'studio://derived',
  'artifact://agent-opened',
  'artifact://updated',
  'artifact://renamed',
  'artifact://open-link',
  'artifact://download',
  'exec://notification-activation',
  'exec://ssh-hosts-changed',
  'browser://agent-tab-opened',
  'browser://agent-tab-closed',
  'browser://agent-tab-released',
  'browser://close-retry',
  'browser://profiles',
  'browser://detached',
  'browser://reattach',
  'computer://open-request',
  'computer://action',
  'computer://taken-over',
  'companion://state',
  'companion://action',
  'companion://choose',
  'tauri://resize',
  'oss:providers_changed',
  'oss:open_settings',
]);

const DYNAMIC_EVENT_PATTERNS: readonly RegExp[] = [
  /^pty-data-[A-Za-z0-9_:-]+$/,
  /^pty-exit-[A-Za-z0-9_:-]+$/,
  /^browser:\/\/[A-Za-z0-9_:-]+\/state$/,
  /^browser:\/\/[A-Za-z0-9_:-]+\/password-offer$/,
];

export function isKnownEventName(event: string): boolean {
  if (CORE_EVENT_NAMES.has(event) || SHELL_EVENT_NAMES.has(event)) {
    return true;
  }
  return DYNAMIC_EVENT_PATTERNS.some((pattern) => pattern.test(event));
}

export function validateEventPayload(event: string, payload: unknown): void {
  if (!isKnownEventName(event)) throw new Error(`Unknown IPC event name "${event}"`);
  const validator = EVENT_SCHEMAS[event];
  if (validator) validator(payload, event);
  else if (event === 'pty-data' || event.startsWith('pty-data-')) text(payload, event);
  else if (event === 'pty-exit' || event.startsWith('pty-exit-')) {
    object({ id, reason: text })(payload, event);
  }
  else if (event === 'exec://ssh-hosts-changed') {
    object({}, { revision: count, hostId: id })(payload, event);
  }
}
