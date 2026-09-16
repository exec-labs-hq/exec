import assert from 'node:assert/strict';
import test from 'node:test';

import type { HarnessInventoryItem } from '../../../packages/core/src/harness-host/protocol.js';
import { composerHarnesses } from '../ui/features/conversations/composer/model/harness-availability.js';

function harness(
  harnessId: string,
  readiness: HarnessInventoryItem['readiness'],
  enabled: boolean,
): HarnessInventoryItem {
  return {
    harnessId,
    displayName: harnessId,
    tier: 'A',
    detected: readiness !== 'not_installed',
    enabled,
    readiness,
    capabilities: {
      authentication: 'native_cli',
      modelSelection: 'new_session',
      commandDiscovery: 'none',
      executableCommands: false,
      approvals: 'none',
      persistentSessions: true,
      interrupt: true,
      questions: false,
      pluginsOrExtensions: false,
      terminalAssistantContract: 'required',
      nativeReconciliation: 'none',
    },
    configuration: [],
    adapterVersion: 'test',
    models: [],
  };
}

test('the composer shows only installed, enabled, ready harnesses', () => {
  const visible = composerHarnesses([
    harness('codex', 'ready', true),
    harness('pi', 'ready', false),
    harness('kimi_code', 'not_installed', true),
    harness('claude_code', 'needs_sign_in', true),
  ]);

  assert.deepEqual(visible.map((item) => item.harnessId), ['codex']);
});
