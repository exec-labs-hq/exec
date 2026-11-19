import { expect, test } from 'vitest';
import { VOICE_LABELS } from '../voice-labels.js';

test('voice controls describe the shared capability independently of sound or destination', () => {
  expect(VOICE_LABELS).toEqual({talk: 'Start voice', end: 'End call', call: 'Voice call.'});
});
