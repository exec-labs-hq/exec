import assert from 'node:assert/strict';
import test from 'node:test';

import { assessCi } from './require-green-ci.mjs';

const run = (workflowName, status, conclusion) => ({ workflowName, status, conclusion });

test('passes only when every other workflow on the commit completed green', () => {
  assert.equal(assessCi([run('desktop-rust', 'completed', 'success'), run('voice-audio', 'completed', 'skipped')]).ok, true);
});

test('refuses when CI is missing, still running, or failed; the release run itself is ignored', () => {
  assert.match(assessCi([]).reason, /no CI has run/);
  assert.match(assessCi([run('desktop-release', 'in_progress', null)]).reason, /no CI has run/);
  assert.match(assessCi([run('desktop-rust', 'in_progress', null)]).reason, /still running: desktop-rust/);
  assert.match(assessCi([run('desktop-rust', 'completed', 'failure')]).reason, /not green: desktop-rust \(failure\)/);
  assert.match(assessCi([run('desktop-rust', 'completed', 'cancelled')]).reason, /cancelled/);
});
