import assert from 'node:assert/strict';
import test from 'node:test';

import { CodexAdapter } from '../src/harness-host/packs/codex/index.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';
import { ClaudeCodeAdapter } from '../src/harness-host/packs/claude_code/index.js';
import { PiAdapter } from '../src/harness-host/packs/pi/index.js';

test('every managed agent a person can choose as lesson writer declares the private mode', () => {
  const adapters = [
    new CodexAdapter({ emit: () => {} }),
    new OpenCodeAdapter({ emit: () => {} }),
    new ClaudeCodeAdapter({ emit: () => {} }),
    new PiAdapter({ emit: () => {} }),
  ];
  for (const adapter of adapters) {
    assert.equal(adapter.supportsToolFreeOutput, true, adapter.harnessId);
  }
});
