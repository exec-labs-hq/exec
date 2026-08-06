/**
 * Claude Agent SDK contract facts this pack relies on.
 *
 * Source: https://code.claude.com/docs/en/agent-sdk/typescript
 * Package: @anthropic-ai/claude-agent-sdk 0.3.220
 */

export const CLAUDE_CODE_HARNESS_ID = 'claude_code';
export const CLAUDE_CODE_ADAPTER_VERSION = 'claude-agent-sdk/0.3.220';

/** System message subtypes with a first-class Exec rendering. */
export const CLAUDE_SYSTEM_EVENT = {
  commandsChanged: 'commands_changed',
  init: 'init',
  sessionStateChanged: 'session_state_changed',
} as const;
