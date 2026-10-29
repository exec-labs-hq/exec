import { invokeFinite } from '../../../platform/tauri/client.js';
import { decodeThreadSessions, type ThreadSessions } from '../model/sessions.js';

/**
 * The real session summary of one workspace, for its sidebar icon and popover.
 * Without `limit` the daemon sends the few most pressing sessions; the full list asks for more.
 */
export const orchestrationThreadSessions = async (
  threadId: string,
  limit?: number,
): Promise<ThreadSessions> =>
  decodeThreadSessions(
    await invokeFinite<unknown>('orchestration_thread_sessions', {
      thread_id: threadId,
      ...(limit === undefined ? {} : { limit }),
    }),
  );

/** The person opened this failed session, so its red icon clears. */
export const orchestrationThreadSessionSeen = (
  threadId: string,
  sessionId: string,
): Promise<void> =>
  invokeFinite('orchestration_thread_session_seen', {
    thread_id: threadId,
    session_id: sessionId,
  });
