import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  TERMINAL_SUBMIT_KEY,
  findTerminalAgentTab,
  terminalPromptKeystrokes,
  terminalPromptSlotId,
} from '../prompt.js';

// A prompt aimed at a Terminal agent is typed into the input box that agent is
// already showing. It used to be wrapped in a bracketed paste, which only works
// when the program has asked for it: the agents we launch printed
// `^[[200~Hi^[[201~` into their input box instead of reading it.
test('a prompt becomes plain keystrokes, never a paste sequence', () => {
  assert.equal(terminalPromptKeystrokes('Hi'), 'Hi');
  const encoded = terminalPromptKeystrokes('Hi');
  assert.doesNotMatch(encoded, /\u001b/, 'no escape byte may reach the program');
  assert.doesNotMatch(encoded, /200~|201~/, 'bracketed paste must not come back');
  assert.equal(TERMINAL_SUBMIT_KEY, '\r');
});

test('a prompt arrives as one message rather than several half-typed ones', () => {
  // Every newline is an Enter, and Enter submits. Line breaks therefore cannot
  // survive as line breaks without splitting one prompt into several.
  assert.equal(
    terminalPromptKeystrokes('Attached 1 file:\n/tmp/shot.png\n\nsummarise it'),
    'Attached 1 file: /tmp/shot.png summarise it',
  );
  assert.equal(terminalPromptKeystrokes('a\r\nb'), 'a b');
  assert.doesNotMatch(terminalPromptKeystrokes('a\nb'), /[\r\n]/);
});

test('control bytes are text a person cannot send, so they are dropped', () => {
  const encoded = terminalPromptKeystrokes('drop \u001b[31m escape \u0007 bell \u0008 back');
  // eslint-disable-next-line no-control-regex
  assert.doesNotMatch(encoded, /[\u0000-\u001f\u007f]/);
  assert.equal(terminalPromptKeystrokes('   \n  '), '', 'nothing typed means nothing sent');
});

test('one terminal per agent per worktree, found before another is opened', () => {
  const tabs = [
    { kind: 'chat', threadId: 'thread-1' },
    { kind: 'terminal', threadId: 'thread-1', slotId: 'slot-a', launch: { kind: 'shell' } },
    {
      kind: 'terminal',
      threadId: 'thread-1',
      slotId: 'slot-b',
      launch: { kind: 'agent', agentId: 'terminal:curated:command_code' },
    },
  ];
  assert.equal(
    findTerminalAgentTab(tabs, 'thread-1', 'terminal:curated:command_code')?.slotId,
    'slot-b',
  );
  // A terminal belongs to its worktree, so another worktree never matches.
  assert.equal(findTerminalAgentTab(tabs, 'thread-2', 'terminal:curated:command_code'), null);
  // Derived, so opening one twice in the same interaction is the same terminal.
  assert.equal(
    terminalPromptSlotId('thread-1', 'agent-1'),
    terminalPromptSlotId('thread-1', 'agent-1'),
  );
  assert.notEqual(
    terminalPromptSlotId('thread-1', 'agent-1'),
    terminalPromptSlotId('thread-2', 'agent-1'),
  );
});
