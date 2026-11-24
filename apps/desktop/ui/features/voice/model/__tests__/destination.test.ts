import { expect, test } from 'vitest';
import {
  splitDestinationLabel,
  destinationLabel,
  resolveProjectAgent,
  startingDestination,
  projectOptions,
  noWorktreeSentence,
  type AgentResolutionInput,
  type ReadyAgent,
} from '../destination.js';

const codex: ReadyAgent = { harnessId: 'codex', name: 'Codex', models: ['gpt-5', 'gpt-5-mini'] };
const pi: ReadyAgent = { harnessId: 'pi', name: 'Pi', models: [] };
const claude: ReadyAgent = { harnessId: 'claude_code', name: 'Claude Code', models: ['sonnet'] };

const input = (over: Partial<AgentResolutionInput> = {}): AgentResolutionInput => ({
  pick: null, openChat: null, saved: null, last: null, ready: [codex, pi, claude], ...over,
});

test('an explicit pick beats the open chat, the saved agent and the last agent', () => {
  const result = resolveProjectAgent(input({
    pick: { harnessId: 'pi', modelId: null },
    openChat: { harnessId: 'codex', modelId: null },
    saved: { harnessId: 'claude_code', modelId: null },
    last: { harnessId: 'codex', modelId: null },
  }));
  expect(result).toEqual({ kind: 'agent', agent: { harnessId: 'pi', modelId: null }, source: 'pick' });
});

test('the open chat is continued before the saved agent is used', () => {
  const result = resolveProjectAgent(input({
    openChat: { harnessId: 'codex', modelId: 'gpt-5' },
    saved: { harnessId: 'claude_code', modelId: 'sonnet' },
  }));
  expect(result).toEqual({ kind: 'agent', agent: { harnessId: 'codex', modelId: 'gpt-5' }, source: 'chat' });
});

test('with no chat the project saved agent and its model are used', () => {
  const result = resolveProjectAgent(input({ saved: { harnessId: 'claude_code', modelId: 'sonnet' } }));
  expect(result).toEqual({ kind: 'agent', agent: { harnessId: 'claude_code', modelId: 'sonnet' }, source: 'saved' });
});

test('with nothing chosen the last agent is used when it is ready, else the first ready one', () => {
  expect(resolveProjectAgent(input({ last: { harnessId: 'claude_code', modelId: 'sonnet' } })))
    .toEqual({ kind: 'agent', agent: { harnessId: 'claude_code', modelId: 'sonnet' }, source: 'last' });
  expect(resolveProjectAgent(input({ last: { harnessId: 'gone', modelId: null } })))
    .toEqual({ kind: 'agent', agent: { harnessId: 'codex', modelId: null }, source: 'first' });
});

test('an agent the person chose is never replaced when it is not ready', () => {
  for (const [field, source] of [['pick', 'pick'], ['openChat', 'chat'], ['saved', 'saved']] as const) {
    const result = resolveProjectAgent(input({ [field]: { harnessId: 'gone', modelId: null } }));
    expect(result, field).toEqual({ kind: 'unready', harnessId: 'gone', source });
  }
});

test('a model the agent no longer lists falls back to the agent default, and no catalog keeps it', () => {
  expect(resolveProjectAgent(input({ pick: { harnessId: 'codex', modelId: 'retired' } })))
    .toMatchObject({ agent: { harnessId: 'codex', modelId: null } });
  expect(resolveProjectAgent(input({ pick: { harnessId: 'pi', modelId: 'anything' } })))
    .toMatchObject({ agent: { harnessId: 'pi', modelId: 'anything' } });
});

test('no ready agent at all is its own answer', () => {
  expect(resolveProjectAgent(input({ ready: [] }))).toEqual({ kind: 'none_ready' });
  expect(resolveProjectAgent(input({ ready: [], last: { harnessId: 'codex', modelId: null } }))).toEqual({ kind: 'none_ready' });
});

const open = { repositoryId: 'r1', repositoryName: 'vox', hasChat: true };

test('a call always starts in Tasks, even with a project and chat open', () => {
  expect(startingDestination(null, null)).toEqual({ kind: 'tasks' });
  expect(startingDestination({ ...open, hasChat: false }, null)).toEqual({ kind: 'tasks' });
  expect(startingDestination(open, null)).toEqual({ kind: 'tasks' });
});

test('a pick wins, but a pick for a project that is no longer open is dropped', () => {
  expect(startingDestination(open, { kind: 'tasks' })).toEqual({ kind: 'tasks' });
  const picked = { kind: 'project', repositoryId: 'r1', repositoryName: 'vox' } as const;
  expect(startingDestination(open, picked)).toEqual(picked);
  expect(startingDestination({ ...open, repositoryId: 'r2', repositoryName: 'other' }, picked)).toEqual({ kind: 'tasks' });
  expect(startingDestination(null, picked)).toEqual({ kind: 'tasks' });
});

test('the label names the destination and, for a project, its agent', () => {
  expect(destinationLabel({ kind: 'tasks' }, 'Codex')).toBe('Choose a bot');
  expect(destinationLabel({ kind: 'tasks', conversationId: 'bot' }, 'Codex', 'Research')).toBe('Research');
  expect(destinationLabel({ kind: 'tasks', conversationId: 'bot' }, 'Codex')).toBe('Bot');
  const project = { kind: 'project', repositoryId: 'r', repositoryName: 'vox' } as const;
  expect(destinationLabel(project, 'Codex')).toBe('vox - Codex');
  expect(destinationLabel(project, null)).toBe('vox');
});

test('a label splits back into where and who, so only the place is ever shortened', () => {
  const project = { kind: 'project', repositoryId: 'r', repositoryName: 'my - odd name' } as const;
  expect(splitDestinationLabel(destinationLabel(project, 'Codex'))).toEqual({ place: 'my - odd name', agent: 'Codex' });
  expect(splitDestinationLabel('Tasks')).toEqual({ place: 'Tasks', agent: null });
  expect(splitDestinationLabel(' - x')).toEqual({ place: ' - x', agent: null });
});

const repo = (id: string, name: string) => ({ id, name });
const thread = (id: string, repositoryId: string, lastActive: number, state = 'active') => ({ id, repositoryId, state, lastActive });

test('each project is offered with its most recently used worktree that is not archived', () => {
  const options = projectOptions(
    [repo('r1', 'vox'), repo('r2', 'site'), repo('r3', 'empty'), repo('r4', 'archived')],
    [thread('t1', 'r1', 10), thread('t2', 'r1', 30), thread('t3', 'r1', 20), thread('t4', 'r2', 5),
      thread('t5', 'r4', 99, 'archived'), thread('t6', 'r4', 1, 'archiving')],
  );
  expect(options).toEqual([
    { repositoryId: 'r1', repositoryName: 'vox', threadId: 't2' },
    { repositoryId: 'r2', repositoryName: 'site', threadId: 't4' },
    { repositoryId: 'r4', repositoryName: 'archived', threadId: null },
    { repositoryId: 'r3', repositoryName: 'empty', threadId: null },
  ]);
});

test('projects that have not been used are listed by name after the ones that have', () => {
  const names = projectOptions([repo('b', 'zeta'), repo('a', 'alpha')], []).map((o) => o.repositoryName);
  expect(names).toEqual(['alpha', 'zeta']);
});

test('a project picked on the call is kept when it is not the open one, and dropped once it no longer exists', () => {
  const picked = { kind: 'project', repositoryId: 'r9', repositoryName: 'site' } as const;
  const projects = [{ repositoryId: 'r9', repositoryName: 'site', threadId: 't9' }];
  expect(startingDestination(null, picked, projects)).toEqual(picked);
  expect(startingDestination({ repositoryId: 'r1', repositoryName: 'vox', hasChat: true }, picked, projects)).toEqual(picked);
  expect(startingDestination(null, picked, [])).toEqual({ kind: 'tasks' });
});

test('a project with no worktree is refused by name, in plain words', () => {
  expect(noWorktreeSentence('site')).toBe('site has no worktree yet. Open it once in Exec, then ask me again.');
});
