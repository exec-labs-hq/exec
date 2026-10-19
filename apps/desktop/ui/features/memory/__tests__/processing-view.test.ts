import { describe, expect, it } from 'vitest';
import type { ChatProcessing, ChatProcessingState } from '../model/chat-processing.js';
import { listProcessLabel, processingView, sessionLabel } from '../model/processing-view.js';
import { backgroundMessage, canRetryBackground } from '../model/background-view.js';
import type { BackgroundItem } from '../model/processing.js';

const NOW = 1_000;

function chat(state: ChatProcessingState, extra: Partial<ChatProcessing> = {}): ChatProcessing {
  return {
    trajectory_id: 't', state, can_process: true, can_skip: false, new_activity: false, ...extra,
  };
}

describe('processingView', () => {
  it.each<[ChatProcessingState, string, string]>([
    ['waiting', 'Waiting', 'gray'],
    ['processing', 'Processing', 'yellow'],
    ['needs_you', 'Needs you', 'yellow'],
    ['couldnt_finish', "Couldn't finish", 'red'],
    ['skipped', 'Skipped', 'gray'],
    ['done', 'Done', 'green'],
  ])('labels %s as "%s" in %s', (state, label, tone) => {
    expect(processingView(chat(state), NOW)).toMatchObject({ label, tone });
  });

  it('offers to start only when that would change something, naming it for the state', () => {
    const label = (state: ChatProcessingState, can_process = true) => processingView(chat(state, { can_process }), NOW).process;
    expect(label('waiting')).toBe('Process now');
    expect(label('needs_you')).toBe('Try again');
    expect(label('couldnt_finish')).toBe('Try again');
    expect(label('skipped')).toBe('Process');
    expect(label('done')).toBe('Process again');
    expect(label('processing')).toBeNull();
    expect(label('waiting', false)).toBeNull();
  });

  it('describes what a running chat is doing and how far it has come', () => {
    const view = (stage: ChatProcessing['stage'], progress?: ChatProcessing['progress']) =>
      processingView(chat('processing', { stage, progress }), NOW);
    expect(view('checking').message).toBe('Reading the chat.');
    expect(view('writing').message).toBe('Writing a suggestion.');
    expect(view('comparing', { done: 2, total: 3 })).toMatchObject({ message: 'Comparing with your memories.', detail: '2 of 3' });
    expect(processingView(chat('processing'), NOW).message).toBe('Reading the chat.');
  });

  it('counts down to the next automatic try without promising one when the limit is reached', () => {
    const wait = (seconds: number, reason: string | null = 'connection') =>
      processingView(chat('waiting', { reason, next_try_at: NOW + seconds }), NOW).detail;
    expect(wait(-5)).toBe('Trying again shortly.');
    expect(wait(59)).toBe('Trying again in under a minute.');
    expect(wait(60)).toBe('Trying again in 1 minute.');
    expect(wait(61)).toBe('Trying again in 2 minutes.');
    expect(wait(3_599)).toBe('Trying again in 60 minutes.');
    expect(wait(3_600)).toBe('Trying again in 1 hour.');
    expect(wait(7_201)).toBe('Trying again in 3 hours.');
    expect(wait(3_600, 'lesson_limit')).toBeNull();
    expect(processingView(chat('waiting'), NOW).message).toBe('Starts automatically.');
  });

  it('sends a blocked chat to the settings page that fixes it', () => {
    const link = (reason: string) => processingView(chat('needs_you', { reason }), NOW).link;
    expect(link('sign_in')).toEqual({ label: 'Open settings', route: 'settings' });
    expect(link('no_writer')?.route).toBe('settings:memory');
    expect(link('writer_unsupported')?.route).toBe('settings:memory');
    for (const reason of ['writer_not_installed', 'writer_disabled', 'writer_signed_out', 'writer_no_credits', 'writer_account_changed']) {
      expect(link(reason)?.route, reason).toBe('settings:agents');
    }
  });

  it('explains a failure in plain words and never invents a reason for an unknown code', () => {
    expect(processingView(chat('couldnt_finish', { reason: 'bad_output' }), NOW).message).toBe("We couldn't use the answer from this check.");
    expect(processingView(chat('couldnt_finish', { reason: 'new_code_from_a_newer_daemon' }), NOW).message).toBe("We couldn't process this chat.");
    expect(processingView(chat('couldnt_finish', { reason: 'idempotency_outcome_unknown', can_process: false, can_skip: true }), NOW))
      .toMatchObject({ process: null, skip: true, message: expect.stringContaining('may have used credits') });
  });

  it('says something about a finished chat only when it left something to act on', () => {
    const result = { finished_at: 1, suggested: 0, already_known: false, blocked_by_archive: false };
    const done = (patch: Partial<typeof result>, extra: Partial<ChatProcessing> = {}) =>
      processingView(chat('done', { result: { ...result, ...patch }, ...extra }), NOW);
    expect(done({ suggested: 1 })).toMatchObject({ message: '1 suggestion waiting for review.', link: { label: 'Review', route: 'memory:review' } });
    expect(done({ suggested: 3 }).message).toBe('3 suggestions waiting for review.');
    expect(done({ already_known: true }).message).toBe('Already in your memory.');
    expect(done({ blocked_by_archive: true }).message).toBe('Matches a memory you archived.');
    expect(done({}, { new_activity: true }).detail).toBe('New messages since.');
    expect(done({}).message, 'the Done label already says it').toBeNull();
    expect(processingView(chat('done'), NOW).message).toBeNull();
    expect(done({}).link).toBeNull();
  });

  it('explains a skip, including one that must wait for new messages', () => {
    expect(processingView(chat('skipped'), NOW).message).toContain('New messages are processed automatically');
    expect(processingView(chat('skipped', { can_process: false }), NOW).message).toContain('may have used credits');
  });

  it('never uses words the product forbids or an em dash', () => {
    const states: ChatProcessingState[] = ['waiting', 'processing', 'needs_you', 'couldnt_finish', 'skipped', 'done'];
    const reasons = [null, 'connection', 'sign_in', 'lesson_limit', 'writer_no_credits', 'bad_output', 'idempotency_outcome_unknown'];
    for (const state of states) for (const reason of reasons) {
      const view = processingView(chat(state, { reason, next_try_at: NOW + 90 }), NOW);
      const copy = [view.label, view.message, view.detail].filter(Boolean).join(' ').toLowerCase();
      expect(copy).not.toMatch(/sidecar|local service|handshake|transport|rejected|bridge|\u2014/);
    }
  });
});

describe('listProcessLabel', () => {
  it('keeps list rows quiet: only a chat that stopped for good offers to start', () => {
    expect(listProcessLabel(chat('skipped'))).toBe('Process');
    expect(listProcessLabel(chat('couldnt_finish'))).toBe('Try again');
    for (const state of ['waiting', 'processing', 'done', 'needs_you'] as const) expect(listProcessLabel(chat(state)), state).toBeNull();
    expect(listProcessLabel(chat('couldnt_finish', { can_process: false }))).toBeNull();
  });
});

describe('sessionLabel', () => {
  it('keeps the whole id, because screens truncate with CSS and never by cutting the text', () => {
    expect(sessionLabel('sess-1')).toBe('Session sess-1');
    const long = 'rollout-2026-10-18T17-38-53-01a14ed1-3ba7-7c40-a86c-70ed79af3ae4_01a14eea-31bb-72c2-b5bd-8503e14c76d5';
    expect(sessionLabel(long)).toBe(`Session ${long}`);
  });
});

describe('background work copy', () => {
  const item = (patch: Partial<BackgroundItem>): BackgroundItem => ({ id: 'j', kind: 'source', title: 'Codex', state: 'failed', ...patch });
  it.each([
    ['unsupported_schema', "This agent's chat history format isn't supported yet."],
    ['permission denied (os error 13)', "Exec doesn't have permission to read the saved chats."],
    ['json parse error at 4', "The saved chat history contains data we couldn't read."],
    ['File exceeds maximum size limit of 134217728 bytes: /private/path', 'The saved chat history is too large to import safely.'],
    ['root_missing', "The agent's saved chats could not be found on this Mac."],
    ['anything else /private/path', "We couldn't import this agent's saved chats."],
  ])('explains an import failure "%s" without echoing it', (reason, message) => {
    expect(backgroundMessage(item({ blocked_reason: reason }))).toBe(message);
  });

  it('retries only failed search updates', () => {
    expect(canRetryBackground(item({ kind: 'index' }))).toBe(true);
    expect(canRetryBackground(item({ kind: 'index', state: 'running' }))).toBe(false);
    expect(canRetryBackground(item({ kind: 'source' }))).toBe(false);
    expect(backgroundMessage(item({ kind: 'index' }))).toBe("Memory search couldn't be updated.");
  });
});
