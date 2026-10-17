import type {
  AgentSessionCatalogPage,
  AgentSessionContinueOutcome,
  AgentSessionResumeOutcome,
} from '../../ui/entities/agent-session/model/contracts.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

const SESSION_ID = 'ext-sess-1';
const SESSION_TITLE = 'Refactor database connection pool';

export function registerAgentSessionHandlers(host: PlaywrightTauriHost): void {
  const catalogPage = (repositoryId: string): AgentSessionCatalogPage => ({
    repositoryId, generation: 1, status: 'ready',
    rows: [{
      id: SESSION_ID, origin: 'provider', experience: 'terminal', agentId: 'codex', title: SESSION_TITLE,
      updatedAt: host.state.nowMs - 1800_000, resume: 'available', resumeReason: null,
      workingCopyLabel: 'wt-main', canContinue: true, stale: false,
    }],
    coverage: [{
      integrationId: 'codex', displayName: 'Codex CLI', state: 'ready',
      recordsExamined: 1, recordsAdmitted: 1, recordsOmitted: 0, stale: false,
    }],
    nextCursor: null, updatedAt: host.state.nowMs, reason: null, total: 1,
  });
  host.registerHandler('agent_session_catalog_page', async (args) => catalogPage(String(args.repository_id ?? 'repo-1')));
  host.registerHandler('agent_session_catalog_refresh', async (args) => catalogPage(String(args.repository_id ?? 'repo-1')));
  host.registerHandler('agent_session_resume', async (args): Promise<AgentSessionResumeOutcome> => ({
    kind: 'terminal', ticketId: `ticket_${String(args.session_id ?? SESSION_ID)}`, threadId: 'wt-main',
    title: SESSION_TITLE, agentId: 'codex', agentName: 'Codex CLI', icon: 'codex',
  }));
  host.registerHandler('agent_session_continue', async (args): Promise<AgentSessionContinueOutcome> => ({
    kind: 'managed', harnessId: 'codex', ticketId: `cont_${String(args.session_id ?? SESSION_ID)}`,
    displayText: `Continue work from prior session ${String(args.session_id ?? SESSION_ID)}.`,
  }));
  host.registerHandler('agent_session_get_source_path', async (args) => ({
    sessionId: String(args.session_id ?? SESSION_ID), title: SESSION_TITLE,
    providerId: 'codex', sourcePath: '/workspace/.codex/sessions/ext-sess-1.jsonl',
    recordedCwd: '/workspace/exec-monorepo', continuationPrompt: `Continue work from prior session ${String(args.session_id ?? SESSION_ID)}.`,
  }));
}
