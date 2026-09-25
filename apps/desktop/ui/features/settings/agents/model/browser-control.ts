export type BrowserControlState = {
  label: 'On' | 'Unavailable' | 'Not supported';
  tone: 'success' | 'attention' | 'neutral';
  description: string;
};

const MCP_MANAGED_HARNESSES = new Set([
  'claude_code',
  'codex',
  'opencode',
  'antigravity_cli',
  'command_code',
  'copilot',
  'grok_build',
  'kimi_code',
]);

const MCP_TERMINAL_HARNESSES = new Set([
  'terminal:curated:cursor',
  'terminal:curated:copilot',
  'terminal:curated:qwen_code',
  'terminal:curated:grok_build',
  'terminal:curated:command_code',
  'terminal:curated:antigravity',
  'terminal:curated:droid',
]);

/** This map follows explicit injection routes, never broad capability flags. */
export function managedBrowserControlState(
  harnessId: string,
  endpointAvailable: boolean | null,
): BrowserControlState {
  if (!MCP_MANAGED_HARNESSES.has(harnessId)) {
    return {
      label: 'Not supported',
      tone: 'neutral',
      description: 'Exec does not have a verified browser-control setup for this agent.',
    };
  }
  if (endpointAvailable === true) {
    return {
      label: 'On',
      tone: 'success',
      description: 'This agent can use the shared built-in browser.',
    };
  }
  return {
    label: 'Unavailable',
    tone: endpointAvailable === null ? 'neutral' : 'attention',
    description: endpointAvailable === null
      ? 'Checking whether the built-in browser is ready.'
      : 'Browser control is unavailable in this Exec session.',
  };
}

export function terminalBrowserControlState(
  harnessId: string,
  endpointAvailable: boolean | null,
): BrowserControlState {
  if (MCP_TERMINAL_HARNESSES.has(harnessId)) {
    if (endpointAvailable === true) {
      return {
        label: 'On',
        tone: 'success',
        description: 'This agent can use the shared built-in browser.',
      };
    }
    return {
      label: 'Unavailable',
      tone: endpointAvailable === null ? 'neutral' : 'attention',
      description: endpointAvailable === null
        ? 'Checking whether the built-in browser is ready.'
        : 'Browser control is unavailable in this Exec session.',
    };
  }
  return {
    label: 'Not supported',
    tone: 'neutral',
    description: 'Exec does not have a verified browser-control setup for this terminal agent.',
  };
}
