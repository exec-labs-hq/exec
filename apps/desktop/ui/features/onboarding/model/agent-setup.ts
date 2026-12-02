import type { HarnessInventoryItem } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { HarnessConnectionCheck } from '../../../platform/tauri/harness/configuration.js';

/** The agents offered during setup, in order. The first is the default. Others live in Settings > Agents. */
export const SETUP_AGENT_IDS = ['antigravity_cli', 'opencode', 'claude_code', 'codex'] as const;

/**
 * Where an agent stands: `install` (not on this Mac), `connect` (installed, but not yet signed in and
 * proven to answer), or `ready` (enabled and ready, which is what a bot needs).
 */
export type Phase = 'install' | 'connect' | 'ready';

export interface AgentRow {
  id: string;
  name: string;
  phase: Phase;
  /** The vendor sign-in Exec can open for this agent, if it has one. */
  signInTargetId: string | null;
  isDefault: boolean;
}

/** What is happening to one agent right now, and the last thing the person should read about it. */
export type Busy = 'starting' | 'waiting' | 'signing' | 'testing';
export interface Entry { busy: Busy | null; message: string | null; check: HarnessConnectionCheck | null }
export const IDLE: Entry = { busy: null, message: null, check: null };

function phaseOf(item: HarnessInventoryItem): Phase {
  if (!item.detected) return 'install';
  return item.enabled && item.readiness === 'ready' ? 'ready' : 'connect';
}

/** The setup agents Exec knows about, in the offered order. One missing from the inventory is simply not shown. */
export function setupRows(items: readonly HarnessInventoryItem[]): AgentRow[] {
  return SETUP_AGENT_IDS.flatMap((id) => {
    const item = items.find((candidate) => candidate.harnessId === id);
    if (!item) return [];
    return [{
      id, name: item.displayName, phase: phaseOf(item), isDefault: id === SETUP_AGENT_IDS[0],
      signInTargetId: item.configuration.find((target) => target.kind === 'sign_in')?.id ?? null,
    }];
  });
}

/** Any working registered agent satisfies setup, including agents offered only in Settings. */
export function setupSatisfied(
  rows: readonly AgentRow[],
  allItems: readonly HarnessInventoryItem[] = [],
  loadFailed = false,
): boolean {
  if (loadFailed) return false;
  if (allItems.some((item) => item.detected && item.enabled && item.readiness === 'ready')) return true;
  return rows.some((row) => row.phase === 'ready');
}

/** An install or test that was waiting on something no longer true is not shown as busy. */
export function liveBusy(row: AgentRow, entry: Entry): Busy | null {
  if ((entry.busy === 'starting' || entry.busy === 'waiting') && row.phase !== 'install') return null;
  return entry.busy;
}

const INSTALL_ERRORS: Readonly<Record<string, string>> = {
  harness_install_start_unconfirmed: 'Could not confirm the installer started. Check Terminal.',
  harness_install_download_failed: 'Could not download the installer. Check your connection.',
  harness_install_busy: 'Another install is opening. Try again.',
  harness_install_terminal_denied: 'Allow Exec to control Terminal in System Settings > Privacy & Security > Automation.',
  harness_install_npm_missing: 'Install Node.js first so npm is available, then install this coding agent.',
  harness_install_unavailable: "Automatic install isn't available for this coding agent on this Mac.",
};

/** Product copy for an install that did not start; native sends closed codes only. */
export function installFailure(reason: unknown): string {
  const code = typeof reason === 'object' && reason !== null ? (reason as { code?: unknown }).code : null;
  return (typeof code === 'string' ? INSTALL_ERRORS[code] : undefined) ?? 'Could not start the install. Try again.';
}

export const formatLatency = (ms: number): string => (ms < 1000 ? `${Math.max(1, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`);
