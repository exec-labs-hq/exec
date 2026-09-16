import type {
  AgentSessionCatalogPage,
  AgentSessionContinueOutcome,
  AgentSessionResumeOutcome,
} from '../../../entities/agent-session/model/contracts.js';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

const emptyCatalogPage = (repositoryId: string): AgentSessionCatalogPage => ({
  repositoryId,
  generation: 0,
  status: 'empty',
  rows: [],
  coverage: [],
  nextCursor: null,
  updatedAt: null,
  reason: null,
  total: 0,
});

/** One page of the current snapshot. Never starts a scan. */
export const agentSessionCatalogPage = (
  repositoryId: string,
  cursor: string | null,
  limit?: number,
): Promise<AgentSessionCatalogPage> =>
  isBrowserPreview
    ? Promise.resolve(emptyCatalogPage(repositoryId))
    : invokeFinite('agent_session_catalog_page', {
      repository_id: repositoryId,
      cursor,
      limit,
    });

/** Rebuild the snapshot and return its first page. Single-flight in native. */
export const agentSessionCatalogRefresh = (
  repositoryId: string,
  threadId: string | null,
  limit?: number,
): Promise<AgentSessionCatalogPage> =>
  isBrowserPreview
    ? Promise.resolve(emptyCatalogPage(repositoryId))
    : invokeFinite('agent_session_catalog_refresh', {
      repository_id: repositoryId,
      thread_id: threadId,
      limit,
    });

/** Reopen one session in the provider's native terminal UI. */
export const agentSessionResume = (
  repositoryId: string,
  sessionId: string,
  threadId: string | null,
): Promise<AgentSessionResumeOutcome> =>
  isBrowserPreview
    ? Promise.reject(new Error('Agent sessions are unavailable in the browser preview.'))
    : invokeFinite('agent_session_resume', {
      repository_id: repositoryId,
      session_id: sessionId,
      thread_id: threadId,
    });

/** Compose a native-owned handover for a new managed or Terminal session. */
export const agentSessionContinue = (
  repositoryId: string,
  sessionId: string,
  destinationAgentId: string,
  threadId: string | null,
): Promise<AgentSessionContinueOutcome> =>
  isBrowserPreview
    ? Promise.reject(new Error('Agent sessions are unavailable in the browser preview.'))
    : invokeFinite('agent_session_continue', {
      repository_id: repositoryId,
      session_id: sessionId,
      destination_agent_id: destinationAgentId,
      thread_id: threadId,
    });
