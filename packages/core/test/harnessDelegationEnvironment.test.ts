import assert from 'node:assert/strict';
import test from 'node:test';
import { delimiter } from 'node:path';

import { delegationEnvironmentForChild } from '../src/harness-host/transport/delegationEnvironment.js';

test('maps only the daemon-issued worker variables into a child environment', () => {
  assert.deepEqual(
    delegationEnvironmentForChild({
      capability: 'signed-worker-capability',
      daemonEndpoint: '/private/tmp/execd.sock',
      execctlDirectory: '/Applications/Exec.app/Contents/MacOS',
    }, '/usr/bin:/bin'),
    {
      EXEC_DELEGATION_CAP: 'signed-worker-capability',
      EXEC_DAEMON_ENDPOINT: '/private/tmp/execd.sock',
      PATH: ['/Applications/Exec.app/Contents/MacOS', '/usr/bin:/bin'].join(delimiter),
    },
  );
});

test('refuses malformed or relative worker launch values', () => {
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap', daemonEndpoint: 'relative.sock',
  }, '/usr/bin'));
  assert.throws(() => delegationEnvironmentForChild({
    capability: 'cap\0bad', daemonEndpoint: '/private/tmp/execd.sock',
  }, '/usr/bin'));
});
