import type { ForwardedEvent } from './transport.js';

/**
 * What crosses to native: an event id plus a closed set of typed fields. Native
 * owns the persisted message text, so free-form renderer text never reaches disk.
 */
export interface NativeLogEvent {
  readonly level: 'warn' | 'error';
  readonly component: string;
  readonly event: string;
  readonly fields?: Readonly<Record<string, string | number | boolean>>;
}

/** Renderer message to native event id. An unlisted message becomes `unspecified`. */
const EVENT_IDS: Readonly<Record<string, string>> = {
  'Clerk session synchronization failed': 'auth_session_sync_failed',
  'VITE_CLERK_PUBLISHABLE_KEY is not configured': 'auth_publishable_key_missing',
  'Ignored an unexpected native OAuth callback': 'auth_oauth_callback_unexpected',
  'Could not restore the pending OAuth callback': 'auth_oauth_restore_failed',
  'Could not start provider sign-in': 'auth_signin_start_failed',
  'Remote sign-out could not be completed': 'auth_signout_incomplete',
  'Could not derive the Clerk Frontend API host': 'auth_fapi_host_failed',
  'finite command exceeded its deadline': 'ipc_deadline_exceeded',
  'host-unresponsive health could not be published': 'ipc_health_publish_failed',
  'command failed': 'ipc_command_failed',
  'pane fault': 'pane_fault',
  'uncaught error': 'uncaught_error',
  'unhandled rejection': 'unhandled_rejection',
  'canvas close step failed': 'canvas_close_step_failed',
  'native reload cleanup retries exhausted; reload remains available.': 'browser_reload_cleanup_exhausted',
  'native close retries exhausted': 'browser_close_retries_exhausted',
  'Mermaid diagram failed to render': 'mermaid_render_failed',
  'lazy surface crashed': 'lazy_surface_crashed',
  'onboarding crashed': 'onboarding_crashed',
  'onboarding agent check failed': 'onboarding_agent_check_failed',
  'onboarding could not release the voice keys': 'onboarding_keys_not_released',
  'onboarding completion could not be saved': 'onboarding_not_saved',
  'personal bot could not be created': 'personal_bot_create_failed',
  'voice lock could not be updated': 'voice_lock_update_failed',
};

const TOKEN = /^[A-Za-z0-9._-]{1,48}$/;
const TOKEN_FIELDS = ['scope', 'step', 'command', 'code'] as const;
const NUMBER_FIELDS = ['timeoutMs', 'retained', 'line', 'column'] as const;

function token(value: unknown): string | undefined {
  return typeof value === 'string' && TOKEN.test(value) ? value : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff ? value : undefined;
}

function parse(json: string | undefined): Record<string, unknown> {
  if (!json) return {};
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function toNativeEvent(event: ForwardedEvent): NativeLogEvent {
  const source = parse(event.fields);
  const fields: Record<string, string | number | boolean> = {};
  for (const key of TOKEN_FIELDS) {
    const value = token(source[key]);
    if (value) fields[key] = value;
  }
  for (const key of NUMBER_FIELDS) {
    const value = count(source[key]);
    if (value !== undefined) fields[key] = value;
  }
  if (typeof source.retryable === 'boolean') fields.retryable = source.retryable;
  const failure = [source.error, source.reason].find((v) => v && typeof v === 'object') as
    | Record<string, unknown>
    | undefined;
  const errorName = token(failure?.name);
  const errorCode = token(failure?.code);
  if (errorName) fields.errorName = errorName;
  if (errorCode) fields.errorCode = errorCode;
  return {
    level: event.level,
    component: event.component,
    event: Object.hasOwn(EVENT_IDS, event.message) ? EVENT_IDS[event.message]! : 'unspecified',
    ...(Object.keys(fields).length > 0 ? { fields } : {}),
  };
}
