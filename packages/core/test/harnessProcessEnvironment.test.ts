import assert from 'node:assert/strict';
import test from 'node:test';

import { allowlistedEnvironment } from '../src/harness-host/transport/childProcessChannel.js';

test('harness children inherit data-root overrides but never unrelated provider credentials', () => {
  const environment = allowlistedEnvironment({
    PATH: '/bin',
    CODEX_HOME: '/tmp/codex-home',
    COPILOT_HOME: '/tmp/copilot-home',
    KIMI_CODE_HOME: '/tmp/kimi-home',
    XDG_CONFIG_HOME: '/tmp/config-home',
    OPENAI_API_KEY: 'must-not-pass',
    KIMI_API_KEY: 'must-not-pass',
  });
  assert.deepEqual(environment, {
    PATH: '/bin',
    CODEX_HOME: '/tmp/codex-home',
    COPILOT_HOME: '/tmp/copilot-home',
    KIMI_CODE_HOME: '/tmp/kimi-home',
    XDG_CONFIG_HOME: '/tmp/config-home',
  });
});
