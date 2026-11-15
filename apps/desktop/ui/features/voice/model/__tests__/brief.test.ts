import { expect, test } from 'vitest';
import { VOICE_BRIEF } from '../brief.js';

test('an explain or teach request is answered with a lesson, which the agent is told never to make by editing files', () => {
  expect(VOICE_BRIEF).toMatch(/explain or teach something, teach it with a lesson/);
  expect(VOICE_BRIEF).toMatch(/Never edit files to teach/);
  expect(VOICE_BRIEF).not.toMatch(/explain_step|explain_end|screen_read/);
});

test('a spoken question is answered from checked evidence, never from memory, and never edits files', () => {
  expect(VOICE_BRIEF).toMatch(/exactly what was asked/);
  expect(VOICE_BRIEF).toMatch(/latest version or model/);
  expect(VOICE_BRIEF).toMatch(/primary source/);
  expect(VOICE_BRIEF).toMatch(/instead of answering from memory/);
  expect(VOICE_BRIEF).toMatch(/A question never authorizes editing files/);
});
