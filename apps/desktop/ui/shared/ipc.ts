/**
 * Typed helpers over the Tauri bridge — the only place windows touch @tauri-apps/api.
 * Why: keeps `any` out of the protocol seam; every listener and command call is
 * checked against events.ts, so contract drift fails at compile time.
 * How it fits: React components/roots (ui/{overlay,hub,toast,onboarding}/*.tsx)
 * → the ui/shared/react hooks (useCoreEvent/useAppState/usePerms) → these
 * wrappers → tauri invoke/listen → Rust core. Only the hooks layer calls
 * `on()`; components call the command wrappers directly.
 */
import { invoke } from '@tauri-apps/api/core';
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { devLastState, devOn } from './dev-bus.js';
import {
  EVENTS,
  type AuthView,
  type PublicUser,
  type ErrorPayload,
  type EventPayloadMap,
  type Mode,
  type StateChangedPayload,
} from './events.js';

// --- UI-only dev mode ---------------------------------------------------------
// True when the page is served by plain `vite` in a browser (no Tauri runtime),
// i.e. `npm run ui`. There every Tauri call would throw, so listeners/commands
// route through the in-memory mock bus (dev-bus.ts) and the dev toolbar drives
// state by hand. `import.meta.env.DEV` is false in `vite build`, so this whole
// branch is dead-code-eliminated from the shipped app — and `make dev` (Tauri)
// keeps MOCK false because `__TAURI_INTERNALS__` is present.
const MOCK =
  import.meta.env.DEV &&
  typeof window !== 'undefined' &&
  !('__TAURI_INTERNALS__' in window);

// Fire-and-forget stand-in for a command in mock mode: log it and resolve, so
// the UI behaves exactly as if the core accepted the call (results, if any,
// arrive as events the toolbar replays).
const mockCmd = (name: string, args?: unknown): Promise<void> => {
  console.debug(`[ui-dev] ${name}`, args ?? '');
  return Promise.resolve();
};

// --- listening (core → window) ----------------------------------------------

/**
 * Subscribe to a core event with the payload type inferred from the name.
 * Returns tauri's unlisten function — call it on teardown or listeners leak
 * across the webview's lifetime. Components must NOT call this directly:
 * useCoreEvent (ui/shared/react) owns the mount/unmount + StrictMode
 * double-mount teardown dance a raw call here would get wrong.
 */
export function on<E extends keyof EventPayloadMap>(
  event: E,
  handler: (payload: EventPayloadMap[E]) => void,
): Promise<UnlistenFn> {
  if (MOCK) return Promise.resolve(devOn(event, handler));
  return listen<EventPayloadMap[E]>(event, (e) => handler(e.payload));
}

// --- emitting (window → core, event not command) ------------------------------

/**
 * hub:ready ack — the one event a window *emits* (everything else it only
 * hears). Flow F's zero-audio-gap rule (report §9): the core shows the hub
 * first and collapses the pill ONLY after this ack, so at no frame is neither
 * face visible mid-session. Payload is EmptyPayload — the name is the message.
 */
export const emitHubReady = (): Promise<void> =>
  MOCK ? mockCmd('emitHubReady') : emit(EVENTS.hubReady, {});

// --- native authentication ----------------------------------------------------

const MOCK_ME: PublicUser = {
  id: '00000000-0000-0000-0000-000000000000',
  email: 'abdul@tunehq.ai',
  email_verified: true,
  display_name: 'A Maajith',
  given_name: 'A',
  family_name: 'Maajith',
  avatar_url: '',
  locale: 'en-US',
};
const MOCK_AUTH: AuthView = {
  phase: 'signed_in',
  reason: 'none',
  user: MOCK_ME,
  message: null,
};
export const getAuthState = (): Promise<AuthView> =>
  MOCK ? Promise.resolve(MOCK_AUTH) : invoke<AuthView>('get_auth_state');
export const startGoogleAuth = (): Promise<void> =>
  MOCK ? mockCmd('start_google_auth') : invoke('start_google_auth');
export const logoutAuth = (): Promise<void> =>
  MOCK ? mockCmd('logout') : invoke('logout');
/** Fetch the authoritative profile from the API (GET /v1/me). Also refreshes
 *  the cached user so a subsequent auth:changed carries the same data. */
export const fetchMe = (): Promise<PublicUser> =>
  MOCK ? Promise.resolve(MOCK_ME) : invoke<PublicUser>('fetch_me');
export const onAuthChanged = (handler: (view: AuthView) => void): Promise<UnlistenFn> =>
  on(EVENTS.authChanged, handler);

// --- commands (window → core) ------------------------------------------------
// One camelCase function per snake_case Rust command. Argument keys are also
// snake_case, so every Rust handler must declare
// #[tauri::command(rename_all = "snake_case")] (tauri v2 defaults to camelCase).
// All are fire-and-forget
// (Promise<void>): results come back as events, never as return values, so a
// crashed webview can't strand a task waiting on a reply.

/** Start a session; `mode` is the summon gesture the hotkey layer resolved. */
export const wake = (mode: Mode): Promise<void> =>
  MOCK ? mockCmd('wake', { mode }) : invoke('wake', { mode });

/** Mode 1 second tap: commit the captured utterance and let the agent run. */
export const send = (): Promise<void> => (MOCK ? mockCmd('send') : invoke('send'));

/** Abort whatever is in flight (STT, LLM, TTS) and return to idle. */
export const cancel = (): Promise<void> => (MOCK ? mockCmd('cancel') : invoke('cancel'));

/** Upgrade the current session to Mode 2 (locked, full-duplex). */
export const lockHandsfree = (): Promise<void> =>
  MOCK ? mockCmd('lock_handsfree') : invoke('lock_handsfree');

/** Finish the session and hide the overlay; transcript goes to the store. */
export const endSession = (): Promise<void> =>
  MOCK ? mockCmd('end_session') : invoke('end_session');

/** Detach the running task from the overlay; a toast reports when it finishes. */
export const backgroundCurrent = (): Promise<void> =>
  MOCK ? mockCmd('background_current') : invoke('background_current');

/** Answer a HITL gate. `id` must echo the `agent:approval_needed` event's id. */
export const approve = (id: string, allow: boolean): Promise<void> =>
  MOCK ? mockCmd('approve', { id, allow }) : invoke('approve', { id, allow });

/** Silence wake/summon for `mins` minutes (meetings, screen shares). */
export const snooze = (mins: number): Promise<void> =>
  MOCK ? mockCmd('snooze', { mins }) : invoke('snooze', { mins });

/**
 * Open the Hub window on a route — one of the hub's own route keys ('live' |
 * 'skills' | 'voice' | 'perms' | 'settings' | 'profile' | 'session:<id>',
 * see ui/hub/main.tsx `navigate`). Core relays the route back to the hub
 * webview as a `hub:navigate` event.
 */
export const openHub = (page: string): Promise<void> =>
  MOCK ? mockCmd('open_hub', { page }) : invoke('open_hub', { page });

/** Open the Hub on a session route. Voice pill visibility is independent. */
export const expandSession = (sessionId: string): Promise<void> =>
  MOCK
    ? mockCmd('expand_session', { session_id: sessionId })
    : invoke('expand_session', { session_id: sessionId });

/** Reverse Flow F: hide the hub, bring back the resting pill (hub sidebar
 *  button; the hub's native ✕ takes the same path core-side). */
export const collapseToPill = (): Promise<void> =>
  MOCK ? mockCmd('collapse_to_pill') : invoke('collapse_to_pill');

/** Type into a session from the Hub (keyboard fallback to speaking). Lands
 *  only while the core is idle — between turns; `sessionId: ''` asks the core
 *  to mint a fresh conversation. */
export const sendText = (sessionId: string, text: string): Promise<void> =>
  MOCK
    ? mockCmd('send_text', { session_id: sessionId, text })
    : invoke('send_text', { session_id: sessionId, text });

export type ModelProfile = 'fast' | 'balanced' | 'powerful';

/** Switch the brain model within the configured provider for future turns. */
export const setModelProfile = (profile: ModelProfile): Promise<void> =>
  MOCK ? mockCmd('set_model_profile', { profile }) : invoke('set_model_profile', { profile });

/**
 * Ask core to resize the overlay window for a visual state. The view requests
 * (rather than resizing itself) so the native panel and the CSS transition
 * animate together instead of the window clipping mid-tween.
 */
export const resizeFor = (state: string): Promise<void> =>
  MOCK ? mockCmd('resize_for', { state }) : invoke('resize_for', { state });

/** Persist that first-run onboarding actually finished. */
export const completeOnboarding = (): Promise<void> =>
  MOCK ? mockCmd('complete_onboarding') : invoke('complete_onboarding');

/**
 * Open System Settings on the Privacy pane for one macOS grant so the user
 * lands on the exact switch. `perm` is 'mic' | 'accessibility' | 'screen'.
 * The OS never lets an app flip the switch itself — the perms:changed rows
 * confirm the grant live once the user does it.
 */
export const openPermission = (perm: 'mic' | 'accessibility' | 'screen'): Promise<void> =>
  MOCK ? mockCmd('open_permission', { perm }) : invoke('open_permission', { perm });

/** Open an http(s) URL in the system browser. Used for OAuth provider pages so
 * login never happens inside the Tauri onboarding webview. */
export const openExternalUrl = (url: string): Promise<void> =>
  MOCK
    ? (window.open(url, '_blank', 'noopener,noreferrer'), mockCmd('open_external_url', { url }))
    : invoke('open_external_url', { url });

// --- initial-state pull (core → window, once on mount) --------------------------

/** What `get_state` returns: the current board plus any sticky error. */
export interface InitialState {
  /** Latest FSM snapshot, or null if nothing has been broadcast yet. */
  state: StateChangedPayload | null;
  /** Sticky error to paint (boot failure / fatal), or null. */
  error: ErrorPayload | null;
}

/**
 * Pull the current state on mount. Tauri never replays events, and a fast
 * sidecar-boot FAILURE fires its `error` + `state:changed` within milliseconds
 * — before a window's listeners register. Every window calls this once so a
 * missed broadcast (notably the boot-error face) is still painted.
 */
export const getState = (): Promise<InitialState> =>
  MOCK ? Promise.resolve({ state: devLastState(), error: null }) : invoke('get_state');

// --- window self-management -----------------------------------------------------

/**
 * Hide the window this code runs in. Used by onboarding's "Finish setup":
 * the core only hides the wizard on its native ✕ (main.rs CloseRequested),
 * so a flow that ends INSIDE the page must dismiss its own window or it
 * stays open behind the hub. Allowed by capabilities/default.json
 * (core:window:allow-hide).
 */
export const hideCurrentWindow = (): Promise<void> =>
  MOCK ? mockCmd('hideCurrentWindow') : getCurrentWindow().hide();

/**
 * Whether this window is in native fullscreen. Used by the top chrome to drop
 * the traffic-light clearance and left-align its controls once macOS hides the
 * lights in fullscreen. Safe in the dev harness (MOCK) where tauri is absent.
 */
export const isWindowFullscreen = (): Promise<boolean> =>
  MOCK ? Promise.resolve(false) : getCurrentWindow().isFullscreen();

/**
 * Subscribe to window resize (macOS fullscreen transitions fire a resize). The
 * handler should re-read isWindowFullscreen(). Returns tauri's unlisten fn.
 */
export const onWindowResized = (handler: () => void): Promise<UnlistenFn> =>
  MOCK ? Promise.resolve(() => {}) : getCurrentWindow().onResized(() => handler());

// --- memory hub commands (feature spec T14 / T15) -------------------------------

/** Ask voxm to search memory. Results arrive as a `memory:result` event. */
export const memorySearch = (query: string, kind?: string): Promise<void> =>
  MOCK
    ? mockCmd('memorySearch', { query, kind })
    : invoke('memory_search', { query, kind });

export const memoryGet = (id: string): Promise<void> =>
  MOCK ? mockCmd('memoryGet', { id }) : invoke('memory_get', { id });

export const memoryList = (
  filters?: Record<string, unknown>,
  limit?: number,
  cursor?: string,
): Promise<void> =>
  MOCK
    ? mockCmd('memoryList', { filters, limit, cursor })
    : invoke('memory_list', { filters, limit, cursor });

export const memoryCreate = (
  node: Record<string, unknown>,
  edges?: Record<string, unknown>[],
): Promise<void> =>
  MOCK ? mockCmd('memoryCreate', { node, edges }) : invoke('memory_create', { node, edges });

export const memoryUpdate = (id: string, patch: Record<string, unknown>): Promise<void> =>
  MOCK ? mockCmd('memoryUpdate', { id, patch }) : invoke('memory_update', { id, patch });

export const memoryDelete = (id: string): Promise<void> =>
  MOCK ? mockCmd('memoryDelete', { id }) : invoke('memory_delete', { id });

export const memoryPin = (id: string, pinned: boolean): Promise<void> =>
  MOCK ? mockCmd('memoryPin', { id, pinned }) : invoke('memory_pin', { id, pinned });

/** Forget one memory node by id. A `memory:changed` event follows on success. */
export const memoryForget = (id: string): Promise<void> =>
  MOCK ? mockCmd('memoryForget', { id }) : invoke('memory_forget', { id });

/** Request voxm resource stats. Results arrive as a `memory:stats` event. */
export const memoryGetStats = (): Promise<void> =>
  MOCK ? mockCmd('memoryGetStats') : invoke('memory_get_stats');
