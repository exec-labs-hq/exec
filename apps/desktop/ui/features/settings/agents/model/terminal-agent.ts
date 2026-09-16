import type { TerminalAgentDraft } from '../../../../platform/tauri/terminal/catalog.js';
import { TERMINAL_AGENT_ERROR_PREFIX } from '../../../terminal/public.js';

export interface TerminalAgentDraftState {
  label: string;
  description: string;
  program: string;
  launchArgs: string[];
  probeArgs: string[];
  enabled: boolean;
}

export const NEW_TERMINAL_AGENT_DRAFT: TerminalAgentDraftState = {
  label: '',
  description: '',
  program: '',
  launchArgs: [],
  probeArgs: ['--version'],
  enabled: true,
};

export function toTerminalAgentDraft(state: TerminalAgentDraftState): TerminalAgentDraft {
  return {
    label: state.label.trim(),
    description: state.description.trim() === '' ? null : state.description.trim(),
    program: state.program.trim(),
    launchArgs: state.launchArgs,
    probeArgs: state.probeArgs,
    enabled: state.enabled,
  };
}

/** Native namespaced reason code, if the failure carries one. */
export function terminalAgentNativeReason(failure: unknown): string | null {
  if (typeof failure !== 'object' || failure === null) return null;
  const code = (failure as { code?: unknown }).code;
  return typeof code === 'string' && code.startsWith(TERMINAL_AGENT_ERROR_PREFIX)
    ? code.slice(TERMINAL_AGENT_ERROR_PREFIX.length)
    : null;
}

export function tokenizeTerminalArguments(text: string): string[] {
  return text.split(/\s+/).filter((token) => token.length > 0);
}
