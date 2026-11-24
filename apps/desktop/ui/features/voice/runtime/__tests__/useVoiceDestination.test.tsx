import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { useVoiceDestination, type VoiceDestinationState } from '../useVoiceDestination.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const exec = { kind: 'project', repositoryId: 'r1', repositoryName: 'Exec' } as const;
const projects = [{ repositoryId: 'r1', repositoryName: 'Exec', threadId: 't1' }];
const codex = { harnessId: 'codex', modelId: null };
let root: ReturnType<typeof createRoot>;
let state: VoiceDestinationState;
let accountId = 'account-a';

function Probe(): null {
  state = useVoiceDestination(null, projects, accountId);
  return null;
}
const render = async (): Promise<void> => { await act(async () => { root.render(<Probe />); }); };

beforeEach(async () => {
  accountId = 'account-a';
  root = createRoot(document.createElement('div'));
  await render();
});
afterEach(async () => { await act(async () => { root.unmount(); }); });

test('an agent chosen for a project in the same moment it was switched to is kept', async () => {
  await act(async () => {
    state.chooseDestination(exec);
    state.chooseAgent(codex, 'r1');
  });
  expect(state.destination).toEqual(exec);
  expect(state.agentPick).toEqual(codex);
});

test('leaving the project forgets the pick, and a pick for another project is never used', async () => {
  await act(async () => {
    state.chooseDestination(exec);
    state.chooseAgent(codex, 'r1');
  });
  await act(async () => state.chooseDestination({ kind: 'tasks' }));
  expect(state.agentPick).toBeNull();
  await act(async () => state.chooseDestination(exec));
  expect(state.agentPick).toBeNull();
  await act(async () => state.chooseAgent(codex, 'someone-else'));
  expect(state.agentPick).toBeNull();
});

test('a terminal picked on Tasks waits for an explicit project choice and keeps that choice for the project', async () => {
  const terminal = { kind: 'terminal' as const, harnessId: 'terminal:curated:antigravity', modelId: null };
  await act(async () => state.chooseAgent(terminal, 'tasks'));
  expect(state.destination).toEqual({ kind: 'tasks' });
  expect(state.agentPick).toEqual(terminal);
  await act(async () => state.chooseDestination(exec));
  expect(state.destination).toEqual(exec);
  expect(state.agentPick).toEqual(terminal);
  await act(async () => state.chooseDestination({ kind: 'tasks' }));
  expect(state.agentPick).toBeNull();
});

test('choosing an agent for a selected bot is ignored so its own engine always holds', async () => {
  await act(async () => state.chooseDestination({ kind: 'tasks', conversationId: 'bot-b' }));
  await act(async () => state.chooseAgent(codex, 'personal:bot-b'));
  expect(state.agentPick).toBeNull();
});

test('account replacement clears the personal destination', async () => {
  await act(async () => state.chooseDestination({ kind: 'tasks', conversationId: 'bot-a' }));
  accountId = 'account-b'; await render();
  expect(state.destination).toEqual({ kind: 'tasks' });
});
