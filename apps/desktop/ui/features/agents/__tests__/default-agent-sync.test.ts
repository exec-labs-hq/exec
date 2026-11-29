import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';

import type { HarnessInventoryItem } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { resolveHarnessId } from '../../../entities/harness/model/selection.js';
import { DEFAULT_AGENT_ID } from '../model/default-agent.js';

const harness = (harnessId: string): HarnessInventoryItem =>
  ({ harnessId }) as HarnessInventoryItem;

test('exec-domain built-in DEFAULT_AGENT stays synchronized with DEFAULT_AGENT_ID', () => {
  const builtinsPath = resolve(
    import.meta.dirname,
    '../../../../src-tauri/crates/exec-domain/src/orchestration/builtins.rs',
  );
  const rustSource = readFileSync(builtinsPath, 'utf8');
  const match = rustSource.match(/const\s+DEFAULT_AGENT:\s*&str\s*=\s*"([^"]+)";/);
  expect(match?.[1]).toBe(DEFAULT_AGENT_ID);
});

test('unbound draft selection prefers DEFAULT_AGENT_ID over opencode when both are available', () => {
  const resolved = resolveHarnessId({
    picked: null,
    conversationHarnessId: null,
    lastUsedHarnessId: null,
    boundToConversation: false,
    inventory: [
      harness('claude_code'),
      harness('opencode'),
      harness('antigravity_cli'),
    ],
  });
  expect(resolved).toBe(DEFAULT_AGENT_ID);
});
