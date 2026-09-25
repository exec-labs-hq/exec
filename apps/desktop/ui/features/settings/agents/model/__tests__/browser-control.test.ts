import { describe, expect, it } from 'vitest';

import { managedBrowserControlState, terminalBrowserControlState } from '../browser-control.js';

describe('managedBrowserControlState', () => {
  it('shows On only for an explicit injection route with a live endpoint', () => {
    for (const harness of [
      'codex',
      'claude_code',
      'opencode',
      'antigravity_cli',
      'command_code',
      'copilot',
      'grok_build',
      'kimi_code',
    ]) {
      expect(managedBrowserControlState(harness, true).label).toBe('On');
    }
  });

  it('does not infer support from a broad or unknown capability', () => {
    expect(managedBrowserControlState('pi', true).label).toBe('Not supported');
    expect(managedBrowserControlState('unknown', true).label).toBe('Not supported');
    expect(terminalBrowserControlState('terminal:pi', true).label).toBe('Not supported');
    expect(terminalBrowserControlState('terminal:curated:hermes', true).label).toBe('Not supported');
  });

  it('shows terminal browser control for verified terminal agents', () => {
    for (const agent of [
      'cursor',
      'copilot',
      'qwen_code',
      'grok_build',
      'command_code',
      'antigravity',
      'droid',
    ]) {
      expect(terminalBrowserControlState(`terminal:curated:${agent}`, true).label).toBe('On');
      expect(terminalBrowserControlState(`terminal:curated:${agent}`, false).label).toBe('Unavailable');
    }
  });

  it('does not claim the route is on while the endpoint is unavailable', () => {
    const unavailable = managedBrowserControlState('codex', false);
    expect(unavailable.label).toBe('Unavailable');
    expect(unavailable.description).toBe('Browser control is unavailable in this Exec session.');
    expect(managedBrowserControlState('codex', null).label).toBe('Unavailable');
  });
});
