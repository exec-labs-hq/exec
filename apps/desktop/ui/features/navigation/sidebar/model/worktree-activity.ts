/**
 * What a worktree row in the sidebar is allowed to claim.
 *
 * Every value here comes from the daemon's real session rows. A row that
 * invents an agent, a count, or a status is worse than a row that shows
 * nothing: the sidebar is where people decide whether anything needs them.
 */
import type { SemanticTokenTone } from '../../../../components/SemanticToken.js';
import { cleanSessionTitle } from '../../../../entities/workspace-tab/model/session-title.js';
import type { SessionRow, SessionStatus } from '../../../orchestration/model/sessions.js';

export { cleanSessionTitle };

export interface PopoverSessionItem {
  id: string;
  conversationId: string | null;
  harnessId: string;
  /** Line 1: the truncated chat or task content, never the role name or attachment placeholder. */
  title: string;
  /** Line 2: human-readable relative timestamp for the session. */
  timestamp: string;
  /** Epoch milliseconds used for time-horizon filtering and chronological ordering. */
  updatedAtMs?: number;
  status: SessionStatus;
  statusLabel: string;
  tone: SemanticTokenTone;
}


const TONE: Readonly<Record<SessionStatus, SemanticTokenTone>> = {
  needs_you: 'warning',
  failed: 'danger',
  working: 'active',
  waiting: 'active',
  starting: 'active',
  queued: 'neutral',
  idle: 'neutral',
  done: 'success',
  stopped: 'neutral',
};

const AGENT_NAME: Readonly<Record<string, string>> = {
  codex: 'Codex',
  claude_code: 'Claude Code',
  pi: 'Pi',
  opencode: 'OpenCode',
  copilot: 'GitHub Copilot',
  kimi_code: 'Kimi Code',
  grok_build: 'Grok Build',
  antigravity: 'Antigravity',
  antigravity_cli: 'Antigravity',
  cursor: 'Cursor',
  muse_code: 'Muse Code',
  hermes: 'Hermes',
  omp: 'OMP',
  prime_agent: 'Prime Agent',
  droid: 'Droid',
  mistral_vibe: 'Mistral Vibe',
  cloud_code: 'Cloud Code',
};

/** A person-readable agent name for a harness id. */
export function agentName(harnessId: string): string {
  const id = harnessId.split(':').at(-1) ?? harnessId;
  return AGENT_NAME[id] ?? (id ? id.charAt(0).toUpperCase() + id.slice(1) : 'Agent');
}

/** Compact relative timestamp for session rows. */
export function formatSessionTimestamp(updatedAtMs?: number, nowMs: number = Date.now()): string {
  if (typeof updatedAtMs !== 'number' || !Number.isFinite(updatedAtMs) || updatedAtMs <= 0) {
    return 'Just now';
  }
  const timestampMs = updatedAtMs < 1e11 ? updatedAtMs * 1000 : updatedAtMs;
  const elapsedSeconds = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (elapsedSeconds < 60) return 'Just now';
  const minutes = Math.floor(elapsedSeconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(timestampMs).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function popoverItems(sessions: readonly SessionRow[], nowMs?: number): PopoverSessionItem[] {
  return sessions.map((session) => ({
    id: session.id,
    conversationId: session.conversationId,
    harnessId: session.harnessId,
    title: cleanSessionTitle(session.title),
    timestamp: formatSessionTimestamp(session.updatedAtMs, nowMs),
    ...(typeof session.updatedAtMs === 'number' ? { updatedAtMs: session.updatedAtMs } : {}),
    status: session.statusState,
    statusLabel: session.statusLabel,
    tone: TONE[session.statusState],
  }));
}

/** A temporary RSI child worktree belongs to its parent's row, never its own. */
export function isTemporaryRsiWorktree(worktreePath: string): boolean {
  return /(^|[\\/])\.rsi([\\/]|$)/u.test(worktreePath);
}

/**
 * Formats git line additions and deletions into compact human-readable strings.
 * E.g., 500 -> '500', 1000 -> '1k', 1200 -> '1.2k', 10000 -> '10k', 52000 -> '52k'.
 */
export function formatDiffCount(count: number): string {
  if (count < 1000) return `${count}`;
  if (count < 10000) {
    const formatted = (count / 1000).toFixed(1).replace(/\.0$/, '');
    return `${formatted}k`;
  }
  if (count < 1000000) {
    return `${Math.round(count / 1000)}k`;
  }
  const formatted = (count / 1000000).toFixed(1).replace(/\.0$/, '');
  return `${formatted}m`;
}
