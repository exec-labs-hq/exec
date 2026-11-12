import { expect, test } from 'vitest';

import { voiceLabels } from '../voice-labels.js';

test('every line names the voice it is given', () => {
  expect(voiceLabels('Willow')).toEqual({ talk: 'Talk to Willow', end: 'End Willow call', call: 'Willow. Voice call.' });
});
