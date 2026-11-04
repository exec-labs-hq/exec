import type { PersonalContent } from './personal-types.js';

/** What a notification asks the open chat to bring into view. Ids only, no authority. */
export interface PersonalFocusRequest {
  readonly chatId: string;
  readonly workId?: string;
  readonly decisionId?: string;
  readonly resultId?: string;
}

/** A request waits briefly for its chat to load, then is forgotten. Never persisted. */
export const FOCUS_TTL_MS = 30_000;

let pending: { request: PersonalFocusRequest; at: number } | null = null;
const listeners = new Set<() => void>();

export function publishPersonalFocus(request: PersonalFocusRequest, now = Date.now()): void {
  pending = { request, at: now };
  for (const listener of listeners) listener();
}

export function clearPersonalFocus(): void { pending = null; }

/** The live request for exactly this chat, or null. */
export function peekPersonalFocus(chatId: string, now = Date.now()): PersonalFocusRequest | null {
  if (!pending || now - pending.at > FOCUS_TTL_MS) { pending = null; return null; }
  return pending.request.chatId === chatId ? pending.request : null;
}

export function subscribePersonalFocus(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The visible work row that matches the request: its question, then its result, then the work. */
export function resolveFocusWorker(content: readonly PersonalContent[], request: PersonalFocusRequest): string | null {
  const rows = content.flatMap((entry) => entry.kind === 'work' ? entry.rows : []);
  const [worker, generation] = request.resultId ? parseResult(request.resultId) : [null, null];
  const byQuestion = request.decisionId
    && rows.find((row) => row.questions.some((q) => q.message.messageId === request.decisionId));
  const byResult = worker && rows.find((row) => row.workerId === worker && row.generation === generation);
  const byWork = request.workId && rows.find((row) => row.workerId === request.workId);
  return (byQuestion || byResult || byWork || null)?.workerId ?? null;
}

/** `worker:generation:revision`, split from the right because worker ids are opaque. */
function parseResult(resultId: string): [string | null, number | null] {
  const parts = resultId.split(':');
  const generation = Number(parts[parts.length - 2]);
  const worker = parts.slice(0, -2).join(':');
  return worker && Number.isInteger(generation) ? [worker, generation] : [null, null];
}
