import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  inputReadiness,
  PROMPT_PAINT_BUDGET_MS,
  PROMPT_PAINT_QUIET_MS,
  PROMPT_SILENT_CEILING_MS,
} from '../terminal-delivery.js';
import {
  launchPromptDeliverable,
  MAX_LAUNCH_PROMPT_LENGTH,
} from '../prompt.js';

const START = 1_000_000;

test('a message that would be read as an option is typed, never placed on argv', () => {
  assert.equal(launchPromptDeliverable('fix the retry ceiling'), true);
  // Mirrors `launch_prompt_is_deliverable` in `terminal_agents.rs`; native
  // refuses these too, so a renderer bug cannot reach an argument vector.
  assert.equal(launchPromptDeliverable('--dangerously-skip-permissions'), false);
  assert.equal(launchPromptDeliverable('   '), false);
  assert.equal(launchPromptDeliverable('x'.repeat(MAX_LAUNCH_PROMPT_LENGTH + 1)), false);
});

test('a program that has printed nothing is never typed into', () => {
  // The defect this encodes: delivery used to spend a fixed paint budget and
  // then type regardless. A cold agent start - a fresh worktree, a CLI being
  // launched for the first time - prints nothing for several seconds, so the
  // prompt was typed into a terminal no program was reading and disappeared
  // with nothing failing anywhere.
  for (const elapsed of [0, PROMPT_PAINT_BUDGET_MS, PROMPT_PAINT_BUDGET_MS * 3]) {
    assert.equal(
      inputReadiness({
        bytes: 0,
        firstOutputAt: null,
        lastOutputAt: 0,
        startedAt: START,
        now: START + elapsed,
      }),
      'wait',
      `silence at ${elapsed}ms must keep waiting`,
    );
  }
});

test('silence is reported rather than waited on forever', () => {
  assert.equal(
    inputReadiness({
      bytes: 0,
      firstOutputAt: null,
      lastOutputAt: 0,
      startedAt: START,
      now: START + PROMPT_SILENT_CEILING_MS,
    }),
    'silent',
  );
});

test('a program that painted and went quiet is ready', () => {
  assert.equal(
    inputReadiness({
      bytes: 512,
      firstOutputAt: START + 40,
      lastOutputAt: START + 100,
      startedAt: START,
      now: START + 100 + PROMPT_PAINT_QUIET_MS,
    }),
    'ready',
  );
});

test('a program that never stops drawing is typed into once it has drawn long enough', () => {
  const drawingFor = (ms: number): string => inputReadiness({
    bytes: 4096,
    firstOutputAt: START,
    lastOutputAt: START + ms,
    startedAt: START,
    now: START + ms,
  });
  // The budget is measured from the first output, not from the send, so a slow
  // start no longer spends it before the program exists.
  assert.equal(drawingFor(PROMPT_PAINT_BUDGET_MS - 1), 'wait');
  assert.equal(drawingFor(PROMPT_PAINT_BUDGET_MS), 'ready');
});
