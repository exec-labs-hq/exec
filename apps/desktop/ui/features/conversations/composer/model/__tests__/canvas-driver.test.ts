import { expect, test } from 'vitest';

import { isTerminalDriven } from '../canvas-driver.js';

const thread = 't1';
const agent = { kind: 'terminal', threadId: thread, launch: { kind: 'agent' } };
const shell = { kind: 'terminal', threadId: thread, launch: { kind: 'shell' } };
const started = { kind: 'chat', threadId: thread, sessionId: 's1' };
const draft = { kind: 'chat', threadId: thread, sessionId: null };
const canvas = { kind: 'canvas', threadId: thread };

// Regression: with a started chat still open, switching the pane beside the Canvas to a terminal agent
// left the chat dock on the Canvas, because the open chat was treated as the driver.
test('the agent pane beside the canvas decides, even with a started chat still open', () => {
  expect(isTerminalDriven([started, agent, canvas], thread, [agent, canvas])).toBe(true);
  expect(isTerminalDriven([started, agent, canvas], thread, [started, canvas])).toBe(false);
});

test('a visible draft chat is the chat driver', () => {
  expect(isTerminalDriven([agent, draft, canvas], thread, [draft, canvas])).toBe(false);
});

test('a shell, an archived agent or another worktree beside the canvas is not an agent pane', () => {
  expect(isTerminalDriven([shell, started, canvas], thread, [shell, canvas])).toBe(false);
  expect(isTerminalDriven([{ ...agent, pausedByArchive: true }, canvas], thread, [{ ...agent, pausedByArchive: true }, canvas])).toBe(false);
  expect(isTerminalDriven([started, canvas], thread, [{ ...agent, threadId: 'other' }, canvas, null])).toBe(false);
});

test('the canvas alone falls back to the worktree: a live agent terminal and no started chat', () => {
  expect(isTerminalDriven([agent, canvas], thread, [canvas])).toBe(true);
  expect(isTerminalDriven([agent, draft, canvas], thread, [canvas])).toBe(true);
  expect(isTerminalDriven([agent, started, canvas], thread, [canvas])).toBe(false);
  expect(isTerminalDriven([canvas], thread, [canvas])).toBe(false);
  expect(isTerminalDriven([shell, canvas], thread, [canvas])).toBe(false);
  expect(isTerminalDriven([{ ...agent, threadId: 'other' }, canvas], thread, [canvas])).toBe(false);
});

test('a worker terminal is an agent terminal, and no worktree means no driver', () => {
  const worker = { kind: 'terminal', threadId: thread, launch: { kind: 'worker' } };
  expect(isTerminalDriven([worker, canvas], thread, [worker, canvas])).toBe(true);
  expect(isTerminalDriven([agent], null, [agent])).toBe(false);
});

test('a managed terminal with no Canvas tools leaves the composer available', () => {
  const plain = { ...agent, launch: { kind: 'agent', agentId: 'terminal:managed:codex' } };
  expect(isTerminalDriven([plain, canvas], thread, [plain, canvas])).toBe(false);
  expect(isTerminalDriven([plain, canvas], thread, [canvas])).toBe(false);
});
