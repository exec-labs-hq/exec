import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { Narrator, type NarrationPhase } from '../src/voice/live/Narrator.js';

test('a refused queued line is removed from LineAligner so current-line words never trigger a false handover to a later queued line', () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const phases: Array<[string, NarrationPhase]> = [];
    const refusals: Array<() => void> = [];
    const narrator = new Narrator({
      ask: (_text, refused) => {
        refusals.push(refused);
        return true;
      },
      onPhase: (id, phase) => phases.push([id, phase]),
      isSpeaking: () => false,
    });

    narrator.say('L:0', 'Alpha beta gamma delta.');
    narrator.heard(' Alpha beta', 0);
    narrator.voiceStarted();
    assert.deepEqual(phases, [['L:0', 'started']]);

    narrator.say('L:1', 'The answer is simple.');
    refusals[1]!();
    assert.deepEqual(phases, [['L:0', 'started'], ['L:1', 'skipped']]);

    narrator.heard(' really quite the', 400);
    narrator.say('L:2', 'Gamma delta concludes next.');

    narrator.heard(' gamma delta', 800);
    mock.timers.tick(1_000);
    assert.deepEqual(
      phases,
      [['L:0', 'started'], ['L:1', 'skipped']],
      'L:0 words must not falsely trigger L:2 handover via phantom refused L:1 state in LineAligner',
    );
    narrator.cancel();
  } finally {
    mock.timers.reset();
  }
});
