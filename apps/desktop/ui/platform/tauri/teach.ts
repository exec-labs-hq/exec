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

/** One step to draw, as the overlay receives it. Mirrors `teach::commands::Scene`. */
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

/** Console only. Draw a step over the screen now. `false` means it could not be placed (its screen changed). */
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
}

/** Overlay. What was already sent for the active lesson before this window finished loading. */
export function teachSnapshot(): Promise<TeachSnapshot> {
  if (isBrowserPreview) return Promise.resolve({ scenes: [] });
  return invokeFinite<TeachSnapshot>('teach_snapshot').catch(() => ({ scenes: [] }));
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

/** Console only. A finished lesson was kept for `conversationId`: that chat may take it to show. */
export const onLessonKept = (handler: (event: { conversationId: string }) => void): Promise<UnlistenFn> =>
  subscribe('teach://lesson-kept', handler);

/** A lesson kept among a chat's results, as an Explanation artifact. */
export interface KeptLesson {
  artifactId: string;
  slug: string;
  title: string;
  draft: boolean;
}

/** Console only. Take the lesson kept for this chat, once, to open it in its results. */
export function teachTakeLesson(conversationId: string): Promise<KeptLesson | null> {
  if (isBrowserPreview) return Promise.resolve(null);
  return invokeFinite('teach_take_lesson', { conversation_id: conversationId });
}

/** Overlay. */
export const onScene = (handler: (event: SceneEvent) => void): Promise<UnlistenFn> =>
  subscribe('teach://scene', handler);

/** Overlay. */
export const onFade = (handler: () => void): Promise<UnlistenFn> => subscribe('teach://fade', () => handler());
