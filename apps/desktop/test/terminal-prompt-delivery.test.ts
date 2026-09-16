import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  inputReadiness,
  PROMPT_PAINT_BUDGET_MS,
  PROMPT_PAINT_QUIET_MS,
  PROMPT_SILENT_CEILING_MS,
} from '../ui/features/terminal/model/terminal-delivery.js';
import {
  launchPromptDeliverable,
  MAX_LAUNCH_PROMPT_LENGTH,
} from '../ui/features/terminal/model/prompt.js';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const pane = read('../ui/features/terminal/runtime/terminalPromptDelivery.ts');
const workspaceCommands = read('../ui/app/console/composition/runtime/useConsoleWorkspaceCommands.ts');
const delivery = read('../ui/features/terminal/workspace/useTerminalPromptDelivery.ts');
const terminalPort = read('../ui/features/terminal/public.ts');

test('a first message travels with the launch wherever the agent accepts one', () => {
  // Typing is a guess about when another process started reading its keyboard.
  // An argument is a contract, so it is used whenever the vendor documents one
  // - and never for a terminal that is already running, which cannot be
  // relaunched to be spoken to.
  assert.match(workspaceCommands, /useTerminalPromptDelivery/);
  assert.match(workspaceCommands, /useTerminalPromptDelivery\(\{[\s\S]*?activeThread: workspace\.activeThread,[\s\S]*?openTerminalAgentTab: terminal\.openTerminalAgentTab,[\s\S]*?sendTerminalPrompt,[\s\S]*?workspaceTabs: workspace\.workspaceTabs,[\s\S]*?\}\)/);
  assert.match(terminalPort, /useTerminalPromptDelivery.*workspace\/useTerminalPromptDelivery/);
  assert.doesNotMatch(delivery, /shared\/ipc/);
  const submit = delivery.slice(delivery.indexOf('const submitTerminalAgentPrompt ='));
  const decision = submit.slice(0, submit.indexOf('await sendTerminalPrompt'));
  assert.match(decision, /findTerminalAgentTab\(/, 'a running terminal must be found first');
  assert.match(decision, /!running && agent\.acceptsLaunchPrompt && launchPromptDeliverable\(text\)/);
  assert.match(decision, /openTerminalAgentTab\(activeThread, agent, text\)/);
});

test('terminal prompt delivery keeps Manage Agents on the guarded navigation path', () => {
  assert.match(delivery, /const openAgentSettings = useCallback\(\(\): void => \{[\s\S]*?navigate\('settings:agents'\)/);
});

test('a message that would be read as an option is typed, never placed on argv', () => {
  assert.equal(launchPromptDeliverable('fix the retry ceiling'), true);
  // Mirrors `launch_prompt_is_deliverable` in `terminal_agents.rs`; native
  // refuses these too, so a renderer bug cannot reach an argument vector.
  assert.equal(launchPromptDeliverable('--dangerously-skip-permissions'), false);
  assert.equal(launchPromptDeliverable('   '), false);
  assert.equal(launchPromptDeliverable('x'.repeat(MAX_LAUNCH_PROMPT_LENGTH + 1)), false);
});

const START = 1_000_000;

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

test('Enter is only pressed once the program has answered the keystrokes', () => {
  // Pressing Enter into a program that never read the prompt is how a message
  // becomes the answer to a first-run question.
  const deliver = pane.slice(pane.indexOf('export async function deliverTerminalPrompt'));
  const write = deliver.indexOf('await write(wireId)');
  const echo = deliver.indexOf('whenEchoed(');
  const submit = deliver.indexOf('TERMINAL_SUBMIT_KEY');
  assert.ok(write > 0 && echo > write, 'the echo check must follow the write');
  assert.ok(submit > echo, 'the submit must follow the echo check');
  assert.ok(
    /didn't take that message/.test(deliver),
    'an unanswered write must be reported, not submitted',
  );
});
