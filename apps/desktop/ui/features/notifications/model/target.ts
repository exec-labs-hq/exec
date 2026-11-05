/** Where a notification opens, as the native layer resolves it for the current account. */
export type NotificationTarget =
  | { kind: 'loop_run'; loopId: string; runId: string }
  | { kind: 'loop'; loopId: string }
  | { kind: 'loops_index'; notice: string | null }
  | { kind: 'personal_chat'; chatId: string; conversationId: string; workId?: string; decisionId?: string; resultId?: string }
  | { kind: 'personal_index'; notice: string | null };

const MAX_ID_LENGTH = 128;

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isNotice = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';

/** `undefined` when absent, `null` when present but not a usable id. */
function optionalId(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  return isNonEmptyString(value) && value.length <= MAX_ID_LENGTH ? value : null;
}

function parsePersonalChat(target: Record<string, unknown>): NotificationTarget | null {
  if (!isNonEmptyString(target.chatId) || !isNonEmptyString(target.conversationId)) return null;
  const workId = optionalId(target.workId);
  const decisionId = optionalId(target.decisionId);
  const resultId = optionalId(target.resultId);
  if (workId === null || decisionId === null || resultId === null) return null;
  return {
    kind: 'personal_chat',
    chatId: target.chatId,
    conversationId: target.conversationId,
    ...(workId && { workId }),
    ...(decisionId && { decisionId }),
    ...(resultId && { resultId }),
  };
}

/** Accept only a shape the shell knows how to open. Anything else is an error, never a guess. */
export function parseNotificationTarget(value: unknown): NotificationTarget {
  if (value && typeof value === 'object') {
    const target = value as Record<string, unknown>;
    const parsed = ((): NotificationTarget | null => {
      switch (target.kind) {
        case 'loop_run':
          return typeof target.loopId === 'string' && typeof target.runId === 'string'
            ? { kind: 'loop_run', loopId: target.loopId, runId: target.runId }
            : null;
        case 'loop':
          return typeof target.loopId === 'string' ? { kind: 'loop', loopId: target.loopId } : null;
        case 'loops_index':
          return isNotice(target.notice) ? { kind: 'loops_index', notice: target.notice } : null;
        case 'personal_index':
          return isNotice(target.notice) ? { kind: 'personal_index', notice: target.notice } : null;
        case 'personal_chat':
          return parsePersonalChat(target);
        default:
          return null;
      }
    })();
    if (parsed) return parsed;
  }
  throw new Error('Notification target is invalid.');
}
