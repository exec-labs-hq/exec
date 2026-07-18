/**
 * SpeechFormatter — TTS-safe wording for Live Host and task events.
 *
 * Worker output can be long, dense, and screen-oriented. This module builds the
 * prompt payload used by the model-authored Live Host speech path. It does not
 * author spoken wording in code.
 */

import { buildSpeechFormatPrompt } from '../prompts/index.js';
import type {
  BackgroundWorkerTaskEvent,
  SpeechFormatPurpose,
} from '../workers/task.js';
import type { TaskSnapshot } from '../workers/taskSupervisor.js';

/** Input for formatting one background task lifecycle event. */
export interface TaskSpeechFormatInput {
  event: BackgroundWorkerTaskEvent;
  task: TaskSnapshot;
  maxWords?: number;
}

/** Formatter output. `line` is null when this event should stay silent. */
export interface TaskSpeechFormatResult {
  purpose: SpeechFormatPurpose;
  line: string | null;
  prompt: string;
}

/** Build the prompt payload for one task lifecycle event. */
export function formatTaskSpeech(input: TaskSpeechFormatInput): TaskSpeechFormatResult {
  const purpose = purposeForTaskEvent(input.event);
  const maxWords = input.maxWords ?? maxWordsForPurpose(purpose);
  const prompt = buildSpeechFormatPrompt({
    purpose,
    event: speechEventPayload(input),
    maxWords,
  });
  return { purpose, line: null, prompt };
}

function purposeForTaskEvent(event: BackgroundWorkerTaskEvent): SpeechFormatPurpose {
  if (event.state === 'completed') return 'final_result';
  if (event.state === 'failed') return 'error';
  if (event.state === 'blocked') return 'blocker';
  if (event.state === 'waiting_for_permission') return 'permission';
  if (event.state === 'cancelled') return 'progress';
  return 'progress';
}

function speechEventPayload(input: TaskSpeechFormatInput): Record<string, unknown> {
  return {
    taskId: input.task.id,
    taskTitle: input.task.title,
    model: input.task.model,
    state: input.event.state,
    phase: input.event.phase,
    summary: input.event.summary,
    detail: input.event.detail,
    verification: input.event.verification,
    risk: input.event.risk,
  };
}

function maxWordsForPurpose(purpose: SpeechFormatPurpose): number {
  switch (purpose) {
    case 'permission':
      return 14;
    case 'blocker':
    case 'error':
      return 18;
    case 'final_result':
      return 16;
    default:
      return 12;
  }
}
