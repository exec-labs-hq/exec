import assert from 'node:assert/strict';
import test from 'node:test';
import { activateLiveInput } from '../src/voice-input/liveActivation.js';

// RED was established against the original startLive function body. After extraction,
// the same production activation boundary is directly importable without a live engine.
for (const mode of ['closed', 'ptt', 'handsfree'] as const) {
  test(`replacement live input synchronizes ${mode} capture before consuming frames`, () => {
    const events: string[] = [];
    const live = {
      start: () => events.push('start'),
      micOpened: (ptt: boolean) => events.push(`mic:${ptt}`),
    };
    activateLiveInput(live, mode !== 'closed', mode === 'ptt');
    assert.deepEqual(events, mode === 'closed' ? ['start'] : ['start', `mic:${mode === 'ptt'}`]);
  });
}
