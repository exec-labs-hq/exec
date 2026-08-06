import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildVoiceTaskInputPrompt } from '../src/voice-input/prompt.js';

test('Voice Input prompt confines speech to transcription and selected-harness delivery', () => {
  const prompt = buildVoiceTaskInputPrompt();

  assert.match(prompt, /Accurately transcribe the user's final coding task/);
  assert.match(prompt, /Do not select an agent or model/);
  assert.match(prompt, /Do not write code, inspect files, run tools, plan work, or claim work completed/);
  assert.match(prompt, /harness already selected in the workspace/);
});
