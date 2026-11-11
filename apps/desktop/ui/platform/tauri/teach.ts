import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';

import type { BoardStep } from '../../entities/explanation/model/board.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/** A step the agent added. The shell validated it; nothing here parses or trusts raw bytes. */
export interface LessonStepEvent {
  conversationId: string;
  lessonId: string;
  index: number;
  step: BoardStep;
  /** Only with the first step. */
  title: string | null;
}

/** The agent said the lesson is complete. */
export interface LessonEndEvent {
  conversationId: string;
  lessonId: string;
  steps: number;
}

/** One step to draw, as the overlay and the Stage receive it. Mirrors `teach::commands::Scene`. */
export interface SceneEvent {
  lessonId: string;
  title: string | null;
  index: number;
  total: number;
  step: BoardStep;
  /** Epoch milliseconds when the sentence became audible. */
  startedAt: number;
  sayMs: number;
}

export interface PresentRequest {
  conversationId: string;
  lessonId: string;
  index: number;
  total: number;
  title: string | null;
  startedAt: number;
  sayMs: number;
}

/** Console only. Let the agent in this conversation teach for the request just delivered to it. */
export function teachBegin(conversationId: string, ownerConversationId?: string | null): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('teach_begin', { conversation_id: conversationId, ...(ownerConversationId ? { owner_conversation_id: ownerConversationId } : {}) });
}

/**
 * Console only. Add a step the voice wrote itself. It is checked like an agent's step. Resolves with the
 * step's index; rejects with the reason, written for the model to read.
 */
export function teachSubmitStep(conversationId: string, step: unknown, title: string | null): Promise<number> {
  if (isBrowserPreview) return Promise.resolve(0);
  return invokeFinite('teach_submit_step', { conversation_id: conversationId, step: JSON.stringify(step), title });
}

/** Console only. The voice finished writing the lesson. Resolves with how many steps it has. */
export function teachFinish(conversationId: string): Promise<number> {
  if (isBrowserPreview) return Promise.resolve(0);
  return invokeFinite('teach_finish', { conversation_id: conversationId });
}

/** Console only. Show suggested next questions under the lesson on the Stage. */
export function teachSetFollowUps(followUps: readonly string[], conversationId?: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('teach_set_follow_ups', { follow_ups: followUps, ...(conversationId ? { conversation_id: conversationId } : {}) });
}

/** Stage only. The person picked a suggested question: the Console asks it in the chat. */
export function teachAsk(text: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('teach_ask', { text });
}

/** Console only. The person stopped the lesson. */
export function teachStop(conversationId: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('teach_stop', { conversation_id: conversationId });
}

/** Console only. The request is over. */
export function teachEnd(conversationId: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('teach_end', { conversation_id: conversationId });
}

/** Console only. Draw a step now. `false` means it could not be placed (its screen changed). */
export function teachPresent(request: PresentRequest): Promise<boolean> {
  if (isBrowserPreview) return Promise.resolve(true);
  return invokeFinite('teach_present', {
    present: {
      conversation_id: request.conversationId,
      lesson_id: request.lessonId,
      index: request.index,
      total: request.total,
      title: request.title,
      started_at: request.startedAt,
      say_ms: request.sayMs,
    },
  });
}

/** Console only. Fade everything drawn. */
export function teachFade(): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('teach_fade');
}

export interface TeachSnapshot {
  scenes: SceneEvent[];
  followUps: string[];
  conversationId?: string | null;
}

/** Overlay and Stage. What was already sent for the active lesson before this window finished loading. */
export function teachSnapshot(): Promise<TeachSnapshot> {
  if (isBrowserPreview) return Promise.resolve({ scenes: [], followUps: [] });
  return invokeFinite<TeachSnapshot>('teach_snapshot').catch(() => ({ scenes: [], followUps: [] }));
}

/** Stage only. Bring the Console to the front and open the lesson's conversation. */
export function teachOpenConsole(): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('teach_open_console');
}

/** Console only. Retire the Stage after the correlated owner was successfully displayed. */
export function teachCompleteHandoff(handoffId: number): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('teach_open_console', { completed_handoff: handoffId });
}

/**
 * Scoped to this window. An event sent to one window is otherwise delivered to every listener with
 * the same name, so the overlay on one display would draw what was meant for another.
 */
const subscribe = <T>(name: string, handler: (payload: T) => void): Promise<UnlistenFn> =>
  isBrowserPreview
    ? Promise.resolve(() => {})
    : listen<T>(name, (event) => handler(event.payload), { target: getCurrentWebview().label });

/** Console only. */
export const onLessonStep = (handler: (event: LessonStepEvent) => void): Promise<UnlistenFn> =>
  subscribe('teach://step', handler);

/** Console only. */
export const onLessonEnd = (handler: (event: LessonEndEvent) => void): Promise<UnlistenFn> =>
  subscribe('teach://end', handler);

/** Console only. A question picked on the Stage. */
export const onTeachAsk = (handler: (event: { text: string; conversationId?: string | null }) => void): Promise<UnlistenFn> =>
  subscribe('teach://ask', handler);

/** Console only. The person clicked Open in Exec on the Stage. */
export const onTeachOpen = (handler: (event: { conversationId?: string | null; handoffId?: number }) => void): Promise<UnlistenFn> =>
  subscribe('teach://open', handler);

/** Stage only. */
export const onFollowUps = (handler: (followUps: string[]) => void): Promise<UnlistenFn> =>
  subscribe('teach://follow-ups', handler);

/** Overlay and Stage. */
export const onScene = (handler: (event: SceneEvent) => void): Promise<UnlistenFn> =>
  subscribe('teach://scene', handler);

/** Overlay and Stage. */
export const onFade = (handler: () => void): Promise<UnlistenFn> => subscribe('teach://fade', () => handler());
