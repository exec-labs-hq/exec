/**
 * TS mirror of the Rust IPC event contract (src-tauri/src/ipc.rs, report §9).
 * Change Rust and TS event shapes together so every window stays type-safe.
 */

// --- state vocabulary (serde snake_case mirrors of state.rs enums) ----------

/** Every FSM situation the core can broadcast; overlay maps these to S0–S9. */
export type SessionState =
  | 'idle'
  | 'listening'
  | 'ptt_capture'
  | 'ptt_arming'
  | 'handsfree_locked'
  | 'on_call'
  | 'thinking'
  | 'speaking'
  | 'acting'
  | 'background'
  | 'error';

/** Which summon gesture started the session: push-to-talk vs hands-free. */
export type Mode = 'push_to_talk' | 'hands_free';

// --- event names (literal strings - must match the Rust `emit` calls) -------
// Separator is ':' not '.': tauri v2 validates event names and aborts with
// `IllegalEventName` on anything outside [a-zA-Z0-9-/:_] - dots are forbidden.

/** Every native event, as `as const` literals so keys stay checkable. */
export const EVENTS = {
  /** FSM transition; the only event windows are *required* to handle. */
  stateChanged: 'state:changed',
  /** Engine-boundary microphone privacy state, mirrored from the canonical snapshot. */
  voiceMuted: 'voice:muted',
  /** The person kept talking after letting go of the talk keys, so it was not heard. */
  voiceUnheard: 'voice:unheard',
  /** The wake phrase ("Hey Exec") was heard while no call or key press had the microphone. */
  voiceWake: 'voice:wake',
  /** Whether the wake phrase is being listened for. */
  voiceWakeStatus: 'voice:wake_status',
  /** Streaming live user or assistant caption delta during a voice call. */
  voiceCaption: 'voice:caption',
  /** A saved transcript was added to or removed from Voice history. */
  voiceHistoryChanged: 'voice-history:changed',
  /** Final dictated phrase captured on the onboarding dictation step. */
  dictationOnboarding: 'dictation:onboarding',
  /** Mic energy for the waveform, batched to 30 Hz so the webview never chokes. */
  audioLevel: 'audio:level',
  /** Something broke; the pill becomes the error dialog (S8). */
  error: 'error',
  /** macOS permission snapshot changed; the console re-renders its status. */
  permsChanged: 'perms:changed',
  /** Exec Console finished mounting a session - only now may the pill collapse. */
  consoleReady: 'console:ready',
  /** Core-driven deep link: route the Exec Console content pane (open_exec_console's `page`). */
  consoleNavigate: 'console:navigate',
  /** Shell-driven UI hint: Exec Console focus toggles the docked voice capsule vs floating pill. */
  dockChanged: 'dock:changed',
  /** RESERVED - chat tabs drive live session lifecycle directly; do not subscribe. */
  sessionListUpdated: 'session:list_updated',
  /** Persistent capability health transition from the native host. */
  serviceHealth: 'service:health',
  /** Managed desktop operation made meaningful progress. */
  operationProgress: 'operation:progress',
  /** Managed desktop operation reached its exactly-once terminal state. */
  operationTerminal: 'operation:terminal',
  /** Native service needs a fresh short-lived Clerk bearer token. */
  authRefreshRequired: 'auth:refresh-required',
  /** System-browser OAuth returned to the validated native callback. */
  authOAuthCallback: 'auth:oauth-callback',
  /** The native Clerk session signed in or out; other windows must re-sync. */
  authSessionChanged: 'auth:session-changed',
  /** The shell intercepted the Exec Console ✕ and wants the renderer to confirm
   * the quit instead of silently backgrounding. Emitted by main.rs, console only. */
  windowCloseRequested: 'window:close-requested',
  /** The shell dismissed the close confirmation or forced a background hide. */
  windowCloseCancelled: 'window:close-cancelled',
  /** Native account retirement invalidates every Console Canvas owner. */
  studioRetired: 'studio://retired',
  /** An agent created or opened a canvas for a thread; the Console shows it beside the chat. */
  studioAgentOpened: 'studio://agent-opened',
  /** A canvas window handed its tab back to the Console. */
  studioPopoutReturned: 'studio://popout-returned',
  /** A popout window took focus. Voice follows the window the person is working in. */
  studioPopoutFocused: 'studio://popout-focused',
  /** The shell wants a canvas window to settle its canvas and return it. */
  studioPopoutCloseRequested: 'studio://popout-close-requested',
  /** A canvas window renamed, saved or changed the page of its tab. */
  studioPopoutTabChange: 'studio://popout-tab-change',
  /** Synchronized playhead update between Console and pop-out video player. */
  studioPlayerPlayhead: 'studio://player-playhead',
  /** Video export job state, throttled progress (<= 4/s), error, or viewer handle. */
  studioExport: 'studio://export',
  sshHostsChanged: 'exec://ssh-hosts-changed',
  /** Native macOS in-app updater snapshot changed. */
  appUpdateStatus: 'app:update-status',
} as const;

// --- payload shapes ----------------------------------------------------------

/** Snapshot broadcast on every FSM transition (mirrors Rust `AppState`). */
/** Identifies the artifact a change belongs to; `draft` tells a draft from a saved artifact with the same folder. */
export interface ArtifactEventBase {
  threadId: string;
  artifactId: string;
  slug: string;
  draft: boolean;
}

export interface StateChangedPayload {
  state: SessionState;
  /** null while idle. */
  mode: Mode | null;
  session_id: string | null;
}

export interface VoiceMutedPayload { muted: boolean; }
/** A screenshot the person drew on, saved by the shell for the coding agent to open. */
export interface VoiceDrawingPayload {
  path: string;
  app: string;
  window: string;
  display: string;
  tool?: 'pencil' | 'area';
}
export interface VoiceTranscriptPayload {
  messageId: string;
  text: string;
  createdAt: number;
  /** Set when the person asked for something by voice and the reply will be spoken: report back with it. */
  delegationId?: string | null;
  /** The conversation the spoken request belongs to, when the call is tied to one. */
  conversationId?: string | null;
  /** The screenshot the person drew on for a delegated request, when they did. */
  drawing?: VoiceDrawingPayload | null;
}

/** What became of a lesson line asked for with `narrateLine`: `started` is audible now, and one of the others ends it. */
export type NarrationPhase = 'started' | 'ended' | 'interrupted' | 'skipped';
export interface VoiceNarrationPayload {
  id: string;
  phase: NarrationPhase;
}

/** The voice model called a function the Console owns. Answer with `voiceToolResult`. */
export interface VoiceToolCallPayload {
  callId: string;
  name: string;
  /** JSON text the model wrote. */
  arguments: string;
}

/** 30 Hz mic energy: one overall level + up to 16 bands for the waveform bars. */
export interface AudioLevelPayload {
  rms: number;
  /** ≤16 peak bands (Rust ships `Vec<f32>`): a tick that drained fewer than
   * 16 samples ships fewer bands, so consumers must pad - the shared
   * waveform pads missing bands with `rms`. Never index a fixed peaks[15]. */
  peaks: number[];
}

/** Error surfaced to the user. `transient` errors auto-dismiss; others block. */
export interface ErrorPayload {
  kind: string;
  message: string;
  /** Optional deep link (e.g. macOS Settings pane) that fixes the problem. */
  fix_deeplink?: string;
  transient: boolean;
}

/** A macOS grant fact. `unknown` is a probe failure, never a denial. */
export type PermissionState = 'granted' | 'not_granted' | 'unknown';

/** The host platform the independent permission service identified. */
export type PermissionPlatform = 'macos' | 'unsupported' | 'unknown';

/** Mirrors the standalone native Permission Service snapshot. */
export interface PermissionSnapshot {
  platform: PermissionPlatform;
  accessibility: PermissionState;
  screenRecording: PermissionState;
  microphone: PermissionState;
  inputMonitoring: PermissionState;
}

/** Route the console should show: 'live', a static page key, or 'session:<id>'. */
export interface ConsoleNavigatePayload {
  page: string;
}

/** Exec Console focus state → whether the voice capsule should be docked in the IDE.
 * docked=true when the Exec Console is focused (capsule slides into the IDE and the
 * floating overlay pill hides); docked=false when focus leaves (overlay pill
 * returns as the global voice entry point). UI-only hint from the shell. */
export interface DockChangedPayload {
  docked: boolean;
}

/** Events that carry no data - the name itself is the message. */
export type EmptyPayload = Record<string, never>;

// --- typed listener map --------------------------------------------------------

import type {
  DictationOnboardingPayload, LoopRunChangedPayload, OrchestrationChangedPayload,
  OrchestrationMessagePayload, PublicUser, ServiceHealthPayload, ServiceHealthState,
  ServiceName, SshHostsChangedPayload, VoiceCaptionPayload, VoiceWakeStatusPayload, WakeStatus,
} from './event-contract-wake.js';
export type {
  DictationOnboardingPayload, LoopRunChangedPayload, OrchestrationChangedPayload,
  OrchestrationMessagePayload, PublicUser, ServiceHealthPayload, ServiceHealthState,
  ServiceName, SshHostsChangedPayload, VoiceCaptionPayload, VoiceWakeStatusPayload, WakeStatus,
};
import type {
  AppUpdateFailure, AppUpdatePhase, AppUpdateSnapshot, AvailableAppUpdate, InstallBlockReason,
} from './updater.js';
export type {
  AppUpdateFailure, AppUpdatePhase, AppUpdateSnapshot, AvailableAppUpdate, InstallBlockReason,
};

/** Event name → payload. `ipc.on()` uses this so a typo'd name or wrong handler
 * shape is a compile error instead of a silently-dead listener. */
export interface EventPayloadMap {
  'state:changed': StateChangedPayload;
  'voice:muted': VoiceMutedPayload;
  'voice:unheard': EmptyPayload;
  'voice:wake': EmptyPayload;
  'voice:wake_status': VoiceWakeStatusPayload;
  'voice:transcript': VoiceTranscriptPayload;
  'voice:narration': VoiceNarrationPayload;
  'voice:tool_call': VoiceToolCallPayload;
  'voice:caption': VoiceCaptionPayload;
  'voice-history:changed': null;
  'dictation:onboarding': DictationOnboardingPayload;
  'audio:level': AudioLevelPayload;
  error: ErrorPayload;
  'perms:changed': PermissionSnapshot;
  'console:ready': EmptyPayload;
  'console:navigate': ConsoleNavigatePayload;
  'dock:changed': DockChangedPayload;
  'session:list_updated': EmptyPayload;
  'service:health': ServiceHealthPayload;
  'operation:progress': import('./operations.js').OperationSnapshot;
  'operation:terminal': import('./operations.js').OperationSnapshot;
  'auth:refresh-required': EmptyPayload;
  'auth:oauth-callback': string;
  'auth:session-changed': EmptyPayload;
  'window:close-requested': EmptyPayload;
  'window:close-cancelled': EmptyPayload;
  'studio://file-operation': {projectId:string;operationToken:string;kind:'import'|'export_png'|'export_fig'|'duplicate_canvas';status:import('./studio/file-operation.js').StudioFileOperationStatus};
  'studio://derived': import('./studio/media.js').StudioDerivedEvent;
  'studio://export': import('./studio/export.js').StudioExportEvent;
  'studio://retired': EmptyPayload;
  'studio://agent-opened': { projectId: string; slug: string; threadId: string; draft?: boolean; surface?: 'editor' };
  'studio://popout-returned': { tabId: string };
  'studio://popout-focused': { tabId: string };
  'studio://popout-close-requested': EmptyPayload;
  'studio://popout-tab-change': import('./studio/popout.js').StudioPopoutTabChange;
  'studio://player-playhead': import('./studio/popout.js').StudioPlayerPlayheadEvent;
  'studio://drop': {dropToken:string;x:number;y:number};
  'studio://sync': {
    projectId: string; update: string;
    origin: import('@exec-studio/sync').Origin; clientId?: string;
  };
  'studio://history': {
    projectId: string; clientId: string;
    history: import('./studio/contracts.js').StudioHistoryState;
  };
  'studio://conflict': {
    projectId: string; conflict: import('./studio/contracts.js').StudioConflictState;
  };
  'studio://saved': { projectId: string; at: string };
  'studio://catalog-changed': { threadId: string };
  'studio://save-failed': { projectId: string; message: string };
  'studio://project-state': { projectId: string; state: 'missing' };
  'studio://host': { state: 'starting' | 'ready' | 'restarting' | 'failed' };
  'studio://drag': { kind: 'over'; x: number; y: number } | { kind: 'leave' };
  'studio://generation': import('./studio/activity.js').StudioGenerationEvent;
  'studio://run-activity': import('./studio/activity.js').StudioRunActivityEvent;
  'studio://run': { projectId: string; runId: string; phase: string };
  'artifact://agent-opened': ArtifactEventBase & { title: string };
  'artifact://updated': ArtifactEventBase & { versionId: string };
  'artifact://renamed': ArtifactEventBase & { title: string };
  // Artifact page events name the native page by the label Rust minted for it.
  'artifact://open-link': { label: string; url: string };
  'artifact://download': { label: string; fileName: string; ok: boolean };
  'exec://loops-changed': EmptyPayload;
  'exec://loop-run-changed': LoopRunChangedPayload;
  'exec://notifications-changed': EmptyPayload;
  'exec://notification-activation': {id: string};
  'exec://orchestration-changed': OrchestrationChangedPayload;
  'exec://orchestration-message': OrchestrationMessagePayload;
  'exec://ssh-hosts-changed': SshHostsChangedPayload;
  'app:update-status': AppUpdateSnapshot;
}
