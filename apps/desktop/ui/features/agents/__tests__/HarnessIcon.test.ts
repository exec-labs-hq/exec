import { describe, expect, it } from 'vitest';

import { harnessIconKey } from '../HarnessIcon.js';

describe('harnessIconKey', () => {
  it('resolves every curated terminal identifier to its vendor asset key', () => {
    for (const id of [
      'antigravity', 'copilot', 'kimi_code', 'hermes', 'qwen_code',
      'grok_build', 'command_code', 'cursor', 'droid', 'prime_agent', 'mistral_vibe',
    ]) {
      expect(harnessIconKey(`terminal:curated:${id}`)).toBe(id);
    }
  });

  it('does not reinterpret arbitrary terminal identifiers as curated harnesses', () => {
    expect(harnessIconKey('terminal:custom:local-agent')).toBe('terminal:custom:local-agent');
  });
});
