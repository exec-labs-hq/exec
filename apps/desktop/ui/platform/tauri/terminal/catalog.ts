import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

/** Native terminal-agent readiness reason codes. */
export type AgentReason =
  | 'not_found'
  | 'not_executable'
  | 'timed_out'
  | 'non_zero_exit'
  | 'unsupported_platform'
  | 'definition_unavailable'
  | 'disabled'
  | 'not_verified'
  | 'invalid'
  | 'internal';

export type AgentReadiness =
  | 'ready'
  | 'not_installed'
  | 'needs_setup'
  | 'needs_sign_in'
  | 'unsupported_platform'
  | 'error';

export interface TerminalAgentDetail {
  startsAs: string;
  found: boolean;
  location: string | null;
  program: string | null;
  launchArgs: string[];
  probeArgs: string[];
  editable: boolean;
}

export interface TerminalAgentCatalogItem {
  id: string;
  experience: 'terminal';
  source: 'curated' | 'custom' | 'managed';
  displayName: string;
  description: string;
  icon: string;
  order: number;
  enabled: boolean;
  readiness: AgentReadiness;
  reason: AgentReason | null;
  version: string | null;
  installationUrl: string | null;
  acceptsLaunchPrompt: boolean;
  /** Can answer one prompt and exit, which the Memory lesson writer needs. */
  canWriteLessons: boolean;
  terminal: TerminalAgentDetail;
}

export interface TerminalAgentCatalog {
  revision: number;
  items: TerminalAgentCatalogItem[];
  /** The terminal view of each Managed chat agent. Absent from older hosts. */
  managedTerminals?: TerminalAgentCatalogItem[];
}

export interface TerminalAgentDraft {
  label: string;
  description: string | null;
  program: string;
  launchArgs: string[];
  probeArgs: string[];
  enabled: boolean;
}

export interface TerminalAgentVerification {
  verified: boolean;
  version: string | null;
  reason: AgentReason | null;
}

/** Read the terminal catalog without launching a process. */
export const getTerminalAgentCatalog = (): Promise<TerminalAgentCatalog> =>
  isBrowserPreview
    ? Promise.resolve({ revision: 0, items: [] })
    : invokeFinite('terminal_agent_catalog', {});

/** Request background version probes; completion arrives through the revision event. */
export const refreshTerminalAgents = (): Promise<void> =>
  isBrowserPreview ? Promise.resolve() : invokeFinite('terminal_agent_refresh', {});

/** Verify a custom terminal-agent draft before saving it. */
export const testTerminalAgentDraft = (
  draft: TerminalAgentDraft,
): Promise<TerminalAgentVerification> =>
  isBrowserPreview
    ? Promise.resolve({ verified: true, version: null, reason: null })
    : invokeFinite('terminal_agent_test_draft', { draft });

/** Create or update a custom terminal agent. */
export const saveTerminalAgent = (
  draft: TerminalAgentDraft,
  agentId?: string,
): Promise<string> =>
  isBrowserPreview
    ? Promise.resolve('terminal:custom:mock')
    : invokeFinite('terminal_agent_save', { agent_id: agentId ?? null, draft });

export const removeTerminalAgent = (agentId: string): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('terminal_agent_remove', { agent_id: agentId });

export const setTerminalAgentEnabled = (agentId: string, enabled: boolean): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('terminal_agent_set_enabled', { agent_id: agentId, enabled });

/** Point a curated agent at an explicit executable, or clear its override. */
export const setTerminalAgentExecutable = (
  agentId: string,
  path: string | null,
): Promise<void> =>
  isBrowserPreview
    ? Promise.resolve()
    : invokeFinite('terminal_agent_set_executable', { agent_id: agentId, path });

/** Subscribe to catalog invalidation and return its Tauri listener teardown. */
export const onTerminalAgentsChanged = (
  handler: (revision: number) => void,
): Promise<UnlistenFn> =>
  isBrowserPreview
    ? Promise.resolve(() => {})
    : listen<number>('terminal-agents-changed', (event) => handler(event.payload));
