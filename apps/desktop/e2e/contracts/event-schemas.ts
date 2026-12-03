import { serviceError } from './auth-exec-schemas.js';
import { harnessEvent } from './protocol-schemas.js';
import {
  array, boolean as b, count, id, integer, invalid, json, nullable, number,
  object, oneOf, record, text as s, type Validator,
} from './schema.js';
import {
  validateStudioConflictEvent, validateStudioHistoryEvent, validateStudioSyncEvent,
} from './studio-validators.js';
import {
  validateStudioDerivedEvent, validateStudioExportEvent, validateStudioPlayerPlayheadEvent,
} from './studio-video-validators.js';

const empty = object({});
const operation = object({
  id, kind: oneOf('clone_repository', 'scaffold_repository', 'register_repository', 'create_worktree', 'archive_worktree', 'remove_worktree', 'install_runtime'),
  state: oneOf('starting', 'running', 'cancelling', 'succeeded', 'failed', 'cancelled', 'timed_out'),
  phase: s, message: s, startedAtMs: integer, lastProgressAtMs: integer,
}, { percent: number, terminalError: serviceError, result: json });
const voiceDrawing = object(
  { path: id, app: s, window: s, display: s },
  { tool: oneOf('pencil', 'area') },
);
const stateChanged: Validator = (v, p) => {
  object({
    state: oneOf(
      'idle', 'listening', 'ptt_capture', 'ptt_arming', 'handsfree_locked',
      'on_call', 'thinking', 'speaking', 'acting', 'background', 'error',
    ),
    mode: nullable(oneOf('push_to_talk', 'hands_free')),
    session_id: nullable(s),
  })(v, p);
  const { state, mode } = record(v, p);
  if ((state === 'idle' || state === 'error') && mode !== null) {
    invalid(`${p}.mode`, `null when state is ${String(state)}`);
  }
  if (state === 'handsfree_locked' && mode !== 'hands_free') {
    invalid(`${p}.mode`, 'hands_free when state is handsfree_locked');
  }
  if ((state === 'speaking' || state === 'thinking' || state === 'on_call') && mode === 'push_to_talk') {
    invalid(`${p}.mode`, `null or hands_free when state is ${String(state)}`);
  }
};

export const EVENT_SCHEMAS: Readonly<Record<string, Validator>> = {
  'harness:event': harnessEvent,
  'harness:resynchronise': s,
  'harness:persistence-failure': object({ conversationId: id, execTurnId: nullable(s), category: s, scope: s }),
  'harness:storage-health': object({ state: oneOf('healthy', 'degraded', 'stalled') }),
  'operation:progress': operation,
  'operation:terminal': operation,
  'service:health': object({
    service: oneOf('core', 'audio', 'auth', 'editor'),
    state: oneOf('healthy', 'degraded', 'recovering', 'unavailable', 'incompatible'), message: s, retryable: b,
  }),
  'voice:transcript': object(
    { messageId: id, text: s, createdAt: integer },
    { conversationId: nullable(id), delegationId: nullable(id), drawing: nullable(voiceDrawing) },
  ),
  'voice:narration': object({ id, phase: oneOf('started', 'ended', 'interrupted', 'skipped') }),
  'voice:tool_call': object({ callId: id, name: s, arguments: s }),
  'voice:muted': object({ muted: b }),
  'voice:caption': object({ sessionId: id, role: oneOf('user', 'assistant'), delta: s }),
  'voice-history:changed': (v, p) => { if (v !== null) invalid(p, 'null'); },
  'dictation:onboarding': object({ takeId: id, text: s }),
  'dictation:pill': object({ pill: nullable(oneOf('listening', 'warning', 'transcribing', 'inserted', 'no_field', 'failed', 'failed_expired', 'not_configured')) }),
  'audio:level': object({ rms: number, peaks: array(number) }),
  'state:changed': stateChanged,
  'auth:oauth-callback': s,
  'auth:session-changed': empty,
  'auth:refresh-required': empty,
  'console:ready': empty,
  'console:navigate': object({ page: s }),
  'dock:changed': object({ docked: b }),
  'window:close-requested': empty,
  'window:close-cancelled': empty,
  'exec://loops-changed': empty,
  'exec://loop-run-changed': object({ runId: id }),
  'exec://orchestration-changed': object({ threadId: id }),
  'studio://catalog-changed': object({ threadId: id }),
  'artifact://renamed': object({ threadId: id, artifactId: id, slug: id, draft: b, title: s }),
  'exec://orchestration-message': object({ threadId: id, runId: id }),
  'exec://notifications-changed': empty,
  'exec://notification-activation': object({ id }),
  'terminal-agents-changed': count,
  'studio://sync': validateStudioSyncEvent,
  'studio://history': validateStudioHistoryEvent,
  'studio://conflict': validateStudioConflictEvent,
  'studio://export': validateStudioExportEvent,
  'studio://derived': validateStudioDerivedEvent,
  'studio://player-playhead': validateStudioPlayerPlayheadEvent,
};
