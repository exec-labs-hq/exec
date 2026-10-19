/**
 * The only place that decides how a chat's processing state reads: its label,
 * colour, plain-language message and which buttons apply. Every screen renders
 * this, so the same chat never says two different things.
 */
import type { ChatProcessing, ChatProcessingState, ProcessingStage } from './chat-processing.js';

export type ProcessingTone = 'gray' | 'yellow' | 'green' | 'red';

export interface ProcessingLink {
  label: string;
  route: string;
}

export interface ProcessingView {
  label: string;
  tone: ProcessingTone;
  /** What is worth saying about this state, or null when the label says it all. */
  message: string | null;
  detail: string | null;
  /** Label of the button that starts processing, or null when it would do nothing. */
  process: string | null;
  skip: boolean;
  link: ProcessingLink | null;
}

const STATES: Record<ChatProcessingState, { label: string; tone: ProcessingTone }> = {
  waiting: { label: 'Waiting', tone: 'gray' },
  processing: { label: 'Processing', tone: 'yellow' },
  needs_you: { label: 'Needs you', tone: 'yellow' },
  couldnt_finish: { label: "Couldn't finish", tone: 'red' },
  skipped: { label: 'Skipped', tone: 'gray' },
  done: { label: 'Done', tone: 'green' },
};

const REASONS: Readonly<Record<string, string>> = {
  connection: "We couldn't connect. We'll try again automatically.",
  sign_in: 'Sign in to Exec to continue.',
  lesson_limit: "Today's limit is reached. We'll continue tomorrow.",
  writer_not_installed: 'Install a memory agent in Settings to continue.',
  writer_disabled: 'Turn on your memory agent in Settings to continue.',
  writer_signed_out: 'Sign in to your memory agent to continue.',
  writer_no_credits: 'Your memory agent has no credits left.',
  writer_timed_out: 'Your memory agent took too long to answer.',
  writer_unavailable: "Your memory agent couldn't finish this check.",
  writer_unsupported: 'Choose a supported memory agent in Settings.',
  writer_account_changed: 'Your account changed. Check your agent settings.',
  no_writer: 'Choose a memory agent in Settings to continue.',
  bad_output: "We couldn't use the answer from this check.",
  idempotency_outcome_unknown:
    "We couldn't confirm the answer. This check may have used credits. You can skip this chat for now.",
};

const STAGES: Record<ProcessingStage, string> = {
  checking: 'Reading the chat.',
  writing: 'Writing a suggestion.',
  comparing: 'Comparing with your memories.',
};

const PROCESS_LABEL: Partial<Record<ChatProcessingState, string>> = {
  waiting: 'Process now',
  needs_you: 'Try again',
  couldnt_finish: 'Try again',
  skipped: 'Process',
  done: 'Process again',
};

/** Where a person fixes a blocked check. Reasons not listed need no settings. */
function settingsRoute(reason: string | null | undefined): string | null {
  if (reason === 'sign_in') return 'settings';
  if (reason === 'no_writer' || reason === 'writer_unsupported') return 'settings:memory';
  return reason?.startsWith('writer_') ? 'settings:agents' : null;
}

function retryCopy(nextTryAt: number, now: number): string {
  const seconds = nextTryAt - now;
  const within = (count: number, unit: string): string =>
    `Trying again in ${count} ${count === 1 ? unit : `${unit}s`}.`;
  if (seconds <= 0) return 'Trying again shortly.';
  if (seconds < 60) return 'Trying again in under a minute.';
  return seconds < 3_600 ? within(Math.ceil(seconds / 60), 'minute') : within(Math.ceil(seconds / 3_600), 'hour');
}

/** A finished chat only says something when it left something behind to act on. */
function resultCopy(chat: ChatProcessing): string | null {
  const result = chat.result;
  if (!result) return null;
  if (result.suggested > 0) {
    return `${result.suggested} ${result.suggested === 1 ? 'suggestion' : 'suggestions'} waiting for review.`;
  }
  if (result.already_known) return 'Already in your memory.';
  return result.blocked_by_archive ? 'Matches a memory you archived.' : null;
}

function messageFor(chat: ChatProcessing): string | null {
  const reason = chat.reason ? REASONS[chat.reason] : undefined;
  switch (chat.state) {
    case 'waiting':
      return reason ?? 'Starts automatically.';
    case 'processing':
      return STAGES[chat.stage ?? 'checking'];
    case 'needs_you':
      return reason ?? "We couldn't check this chat.";
    case 'couldnt_finish':
      return reason ?? "We couldn't process this chat.";
    case 'skipped':
      return chat.can_process
        ? 'You skipped this chat. New messages are processed automatically.'
        : 'You skipped this chat. It may have used credits earlier, so it waits for new messages.';
    case 'done':
      return resultCopy(chat);
  }
}

function detailFor(chat: ChatProcessing, now: number): string | null {
  if (chat.state === 'processing' && chat.progress) return `${chat.progress.done} of ${chat.progress.total}`;
  if (chat.state === 'waiting' && chat.next_try_at && chat.reason !== 'lesson_limit') {
    return retryCopy(chat.next_try_at, now);
  }
  return chat.state === 'done' && chat.new_activity ? 'New messages since.' : null;
}

function linkFor(chat: ChatProcessing): ProcessingLink | null {
  if (chat.state === 'needs_you') {
    const route = settingsRoute(chat.reason);
    return route ? { label: 'Open settings', route } : null;
  }
  return chat.state === 'done' && (chat.result?.suggested ?? 0) > 0
    ? { label: 'Review', route: 'memory:review' }
    : null;
}

export function processingView(chat: ChatProcessing, now = Date.now() / 1_000): ProcessingView {
  const { label, tone } = STATES[chat.state];
  return {
    label,
    tone,
    message: messageFor(chat),
    detail: detailFor(chat, now),
    process: chat.can_process ? (PROCESS_LABEL[chat.state] ?? null) : null,
    skip: chat.can_skip,
    link: linkFor(chat),
  };
}

/** Rows stay quiet: only a chat that stopped, and will not restart by itself, offers to start. */
export function listProcessLabel(chat: ChatProcessing): string | null {
  const offered: readonly ChatProcessingState[] = ['skipped', 'couldnt_finish'];
  return offered.includes(chat.state) ? processingView(chat).process : null;
}

/** The chat's own id in full. Screens truncate it with CSS, never by cutting the text. */
export function sessionLabel(nativeSessionId: string): string {
  return `Session ${nativeSessionId}`;
}
