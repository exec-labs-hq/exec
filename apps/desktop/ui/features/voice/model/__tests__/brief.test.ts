import { expect, test } from 'vitest';
import { VOICE_BRIEF } from '../brief.js';

test('the agent must look at a fresh screen image before explaining the screen, and never invent what it did not see', () => {
  expect(VOICE_BRIEF).toMatch(/screen_read before/);
  expect(VOICE_BRIEF).toMatch(/again before each new/);
  expect(VOICE_BRIEF).toMatch(/Never invent/);
  expect(VOICE_BRIEF).toMatch(/anchor \{"type":"board"\}\) whenever the person asks for the board/);
  expect(VOICE_BRIEF).toMatch(/only when they ask for marks directly on their screen/);
});

test('a spoken question is answered from checked evidence, never from memory, and never edits files', () => {
  expect(VOICE_BRIEF).toMatch(/exactly what was asked/);
  expect(VOICE_BRIEF).toMatch(/latest version or model/);
  expect(VOICE_BRIEF).toMatch(/primary source/);
  expect(VOICE_BRIEF).toMatch(/instead of answering from memory/);
  expect(VOICE_BRIEF).toMatch(/A question never authorizes editing files/);
});
