import { expect, test, vi } from 'vitest';

import { matchName, runVoiceTool, squash, type VoiceToolContext } from '../voice-tools.js';

const projects = [
  { repositoryId: 'r1', repositoryName: 'Exec', threadId: 't1' },
  { repositoryId: 'r2', repositoryName: 'Exec Studio', threadId: 't2' },
  { repositoryId: 'r3', repositoryName: 'Tern', threadId: null },
  { repositoryId: 'r4', repositoryName: 'Vox', threadId: 't4' },
];
const ready = [
  { harnessId: 'claude_code', name: 'Claude Code', models: ['opus-4', 'sonnet-4'] },
  { harnessId: 'codex', name: 'Codex', models: [] },
];

function setup(overrides: Partial<VoiceToolContext> = {}) {
  const chooseDestination = vi.fn();
  const chooseAgent = vi.fn();
  const context: VoiceToolContext = {
    destination: { kind: 'tasks' }, projects, ready, agentPick: null, chooseDestination, chooseAgent, ...overrides,
  };
  return { context, chooseDestination, chooseAgent };
}
const inProject = { kind: 'project', repositoryId: 'r4', repositoryName: 'Vox' } as const;

test('names are compared by their letters and digits alone', () => {
  expect(squash('Claude-Code')).toBe('claudecode');
  expect(squash('  Café  ')).toBe('cafe');
});

test('an exact name beats a longer one that starts with it, and a tie is reported, not guessed', () => {
  expect(matchName('exec', projects, (p) => p.repositoryName)).toEqual({ kind: 'one', item: projects[0] });
  const tie = matchName('ex', projects, (p) => p.repositoryName);
  expect(tie.kind).toBe('many');
  expect(matchName('nothing', projects, (p) => p.repositoryName).kind).toBe('none');
  expect(matchName('', projects, (p) => p.repositoryName).kind).toBe('none');
});

test('switching to a project changes where work goes, and says where', () => {
  const { context, chooseDestination } = setup();
  expect(runVoiceTool('switch_project', { project: 'vox' }, context)).toEqual({ ok: true, workGoesTo: 'Vox' });
  expect(chooseDestination).toHaveBeenCalledWith({ kind: 'project', repositoryId: 'r4', repositoryName: 'Vox' });
});

test('spoken filler words, ASR homophones for Exec, and small spelling slips still match', () => {
  const { context } = setup();
  expect(runVoiceTool('switch_project', { project: 'exact' }, context)).toEqual({ ok: true, workGoesTo: 'Exec' });
  expect(runVoiceTool('switch_project', { project: 'exac' }, context)).toEqual({ ok: true, workGoesTo: 'Exec' });
  expect(runVoiceTool('switch_project', { project: 'Project Exec' }, context)).toEqual({ ok: true, workGoesTo: 'Exec' });
  expect(runVoiceTool('switch_project', { project: 'the exec project' }, context)).toEqual({ ok: true, workGoesTo: 'Exec' });
  expect(matchName('codx', ready, (a) => a.name)).toEqual({ kind: 'one', item: ready[1] });
  expect(matchName('klaudecode', ready, (a) => a.name)).toEqual({ kind: 'one', item: ready[0] });
});

test('a bot is never a project name, so "tasks" is refused and nothing changes', () => {
  const { context, chooseDestination } = setup({ destination: inProject });
  expect(runVoiceTool('switch_project', { project: 'Tasks' }, context)).toMatchObject({ ok: false });
  expect(chooseDestination).not.toHaveBeenCalled();
});

test('a project that cannot take work is refused with the reason, and nothing changes', () => {
  const { context, chooseDestination } = setup();
  const out = runVoiceTool('switch_project', { project: 'tern' }, context);
  expect(out.ok).toBe(false);
  expect(out.error).toMatch(/no worktree/i);
  expect(chooseDestination).not.toHaveBeenCalled();
});

test('a name that matches nothing, or several, answers with what is available', () => {
  const { context, chooseDestination } = setup();
  expect(runVoiceTool('switch_project', { project: 'banana' }, context)).toMatchObject({ ok: false, projects: ['Exec', 'Exec Studio', 'Tern', 'Vox'] });
  expect(runVoiceTool('switch_project', { project: 'ex' }, context)).toMatchObject({ ok: false, projects: ['Exec', 'Exec Studio'] });
  expect(runVoiceTool('switch_project', {}, context)).toMatchObject({ ok: false });
  expect(chooseDestination).not.toHaveBeenCalled();
});

test('an agent and a model are chosen for the project, by the names the person says', () => {
  const { context, chooseAgent } = setup({ destination: inProject });
  expect(runVoiceTool('choose_agent', { agent: 'claude', model: 'Sonnet 4' }, context))
    .toEqual({ ok: true, workGoesTo: 'Vox', agent: 'Claude Code', model: 'sonnet-4' });
  expect(chooseAgent).toHaveBeenCalledWith({ harnessId: 'claude_code', modelId: 'sonnet-4' });
});

test('an agent with no model named uses its default', () => {
  const { context, chooseAgent } = setup({ destination: inProject });
  runVoiceTool('choose_agent', { agent: 'codex' }, context);
  expect(chooseAgent).toHaveBeenCalledWith({ harnessId: 'codex', modelId: null });
});

test('with no bot chosen an agent is chosen the same way', () => {
  const { context, chooseAgent } = setup();
  expect(runVoiceTool('choose_agent', { agent: 'codex' }, context)).toMatchObject({ ok: true, workGoesTo: 'No bot chosen', agent: 'Codex' });
  expect(chooseAgent).toHaveBeenCalledWith({ harnessId: 'codex', modelId: null });
});

test('an unknown agent or model answers with what is available', () => {
  const { context, chooseAgent } = setup({ destination: inProject });
  expect(runVoiceTool('choose_agent', { agent: 'gemini' }, context)).toMatchObject({ ok: false, agents: ['Claude Code', 'Codex'] });
  expect(runVoiceTool('choose_agent', { agent: 'claude', model: 'haiku' }, context)).toMatchObject({ ok: false, models: ['opus-4', 'sonnet-4'] });
  expect(runVoiceTool('choose_agent', { agent: 'codex', model: 'gpt-5' }, context)).toMatchObject({ ok: false });
  expect(chooseAgent).not.toHaveBeenCalled();
});

test('list_options says where work goes now, and what can be chosen', () => {
  const { context } = setup({ destination: inProject, agentPick: { harnessId: 'codex', modelId: null } });
  expect(runVoiceTool('list_options', {}, context)).toEqual({
    ok: true, workGoesTo: 'Vox', agentChosenOnThisCall: 'codex',
    projects: ['Exec', 'Exec Studio', 'Tern', 'Vox'],
    agents: [{ name: 'Claude Code', models: ['opus-4', 'sonnet-4'] }, { name: 'Codex', models: [] }],
    working: { agent: 'Codex' },
  });
});

test('an unknown function is refused', () => {
  expect(runVoiceTool('rm_rf', {}, setup().context)).toEqual({ ok: false, error: 'There is no such function.' });
});

test('tools in one run see what the earlier ones did, before anything has re-rendered', () => {
  const { context, chooseAgent } = setup();
  runVoiceTool('switch_project', { project: 'vox' }, context);
  // Same context object, no re-render in between: "switch to Vox and use Codex" must not be told work goes to a bot.
  expect(runVoiceTool('choose_agent', { agent: 'codex' }, context)).toMatchObject({ ok: true, workGoesTo: 'Vox', agent: 'Codex' });
  expect(chooseAgent).toHaveBeenCalledWith({ harnessId: 'codex', modelId: null });
  expect(runVoiceTool('list_options', {}, context)).toMatchObject({ workGoesTo: 'Vox', agentChosenOnThisCall: 'codex' });
});

test('spoken terminal selection preserves its dispatch kind and exposes no chat models', () => {
  const { context, chooseAgent } = setup({ destination: inProject, ready: [
    { kind: 'terminal', harnessId: 'terminal:curated:antigravity', name: 'AGY (Terminal)', models: [] },
  ] });
  expect(runVoiceTool('choose_agent', { agent: 'AGY' }, context)).toMatchObject({ ok: true, agent: 'AGY (Terminal)' });
  expect(chooseAgent).toHaveBeenCalledWith({ kind: 'terminal', harnessId: 'terminal:curated:antigravity', modelId: null });
  expect(runVoiceTool('list_options', {}, context)).toMatchObject({ agents: [{ name: 'AGY (Terminal)', models: [] }] });
  expect(runVoiceTool('choose_agent', { agent: 'AGY', model: 'imaginary' }, context).ok).toBe(false);
});

test('an explicit spoken project choice retains a terminal waiting on Tasks in the same tool run', () => {
  const terminal = { kind: 'terminal' as const, harnessId: 'terminal:curated:antigravity', modelId: null };
  const { context } = setup({ agentPick: terminal });
  runVoiceTool('switch_project', { project: 'Vox' }, context);
  expect(context.agentPick).toEqual(terminal);
  expect(runVoiceTool('list_options', {}, context)).toMatchObject({ agentChosenOnThisCall: terminal.harnessId });
  runVoiceTool('switch_project', { project: 'Exec' }, context);
  expect(context.agentPick).toBeNull();
});

test('matches spoken ASR homophones for newly promoted managed and terminal agents', () => {
  const universalReady = [
    { harnessId: 'antigravity_cli', name: 'Antigravity', models: ['gemini-2.5-pro'] },
    { harnessId: 'muse_code', name: 'Muse Code', models: ['muse-spark-1.3'] },
    { harnessId: 'kimi_code', name: 'Kimi Code', models: ['kimi-k2'] },
    { harnessId: 'grok_build', name: 'Grok Build', models: ['grok-4'] },
    { harnessId: 'hermes', name: 'Hermes', models: ['gpt-4.1'] },
    { harnessId: 'omp', name: 'OMP', models: ['claude-opus-4'] },
    { kind: 'terminal' as const, harnessId: 'terminal:curated:prime_agent', name: 'Prime Agent (Terminal)', models: [] },
    { kind: 'terminal' as const, harnessId: 'terminal:curated:droid', name: 'Droid (Terminal)', models: [] },
  ];
  const { context } = setup({ destination: inProject, ready: universalReady });
  expect(runVoiceTool('choose_agent', { agent: 'anti gravity' }, context)).toMatchObject({ ok: true, agent: 'Antigravity' });
  expect(runVoiceTool('choose_agent', { agent: 'muze' }, context)).toMatchObject({ ok: true, agent: 'Muse Code' });
  expect(runVoiceTool('choose_agent', { agent: 'kimmy' }, context)).toMatchObject({ ok: true, agent: 'Kimi Code' });
  expect(runVoiceTool('choose_agent', { agent: 'grock' }, context)).toMatchObject({ ok: true, agent: 'Grok Build' });
  expect(runVoiceTool('choose_agent', { agent: 'hermez' }, context)).toMatchObject({ ok: true, agent: 'Hermes' });
  expect(runVoiceTool('choose_agent', { agent: 'ohmp' }, context)).toMatchObject({ ok: true, agent: 'OMP' });
  expect(runVoiceTool('choose_agent', { agent: 'prime' }, context)).toMatchObject({ ok: true, agent: 'Prime Agent (Terminal)' });
  expect(runVoiceTool('choose_agent', { agent: 'droyd' }, context)).toMatchObject({ ok: true, agent: 'Droid (Terminal)' });
});

test('an unqualified provider uses Chat and a mode can come before or after the provider', () => {
  const { context, chooseAgent } = setup({ destination: inProject, ready: [
    ...ready,
    { kind: 'terminal', harnessId: 'terminal:managed:claude_code', name: 'Claude Code (Terminal)', models: [] },
    { kind: 'terminal', harnessId: 'terminal:managed:codex', name: 'Codex (Terminal)', models: [] },
  ] });
  expect(runVoiceTool('choose_agent', { agent: 'Claude' }, context)).toMatchObject({ ok: true, agent: 'Claude Code' });
  expect(chooseAgent).toHaveBeenLastCalledWith({ harnessId: 'claude_code', modelId: null });
  for (const name of ['Codex Terminal', 'Terminal Codex', 'Codex (Terminal)']) {
    expect(runVoiceTool('choose_agent', { agent: name }, context)).toMatchObject({ ok: true, agent: 'Codex (Terminal)' });
    expect(chooseAgent).toHaveBeenLastCalledWith({ kind: 'terminal', harnessId: 'terminal:managed:codex', modelId: null });
  }
  expect(runVoiceTool('choose_agent', { agent: 'Chat Codex' }, context)).toMatchObject({ ok: true, agent: 'Codex' });
  expect(chooseAgent).toHaveBeenLastCalledWith({ harnessId: 'codex', modelId: null });
});

test('a personal bot never offers terminal agents, including in selection errors', () => {
  const { context, chooseAgent } = setup({ destination: { kind: 'tasks', conversationId: 'bot' }, ready: [
    ...ready,
    { kind: 'terminal', harnessId: 'terminal:managed:codex', name: 'Codex (Terminal)', models: [] },
  ] });
  expect(runVoiceTool('list_options', {}, context)).toMatchObject({
    agents: [{ name: 'Claude Code', models: ['opus-4', 'sonnet-4'] }, { name: 'Codex', models: [] }],
  });
  for (const agent of ['unavailable', 'Terminal Codex']) {
    expect(runVoiceTool('choose_agent', { agent }, context)).toMatchObject({ ok: false, agents: ['Claude Code', 'Codex'] });
  }
  expect(chooseAgent).not.toHaveBeenCalled();
});

test('spoken offers share the 32-row companion cap and retain the current choice', () => {
  const chat = [
    'Claude Code', 'Codex', 'Pi', 'OpenCode', 'Copilot', 'Kimi Code',
    'Grok Build', 'Antigravity', 'Cursor', 'Muse Code', 'Hermes', 'OMP',
  ].map((name, index) => ({ harnessId: 'chat-' + index, name, models: [] }));
  const terminalNames = [
    ...chat.map(({ name }) => name), 'Prime Agent', 'Droid', 'Mistral Vibe',
    'Nimbus', 'Gemini', 'Warp', 'Aider', 'Crush', 'Deep Atlas',
  ];
  const terminals = terminalNames.map((name, index) => ({
    kind: 'terminal' as const,
    harnessId: 'terminal:' + (index < 12 ? 'managed:' : index < 15 ? 'curated:' : 'custom:') + index,
    name: name + ' (Terminal)',
    models: [],
  }));
  const catalog = [...chat, ...terminals];
  const { context, chooseAgent } = setup({ destination: inProject, ready: catalog });
  const offers = () => runVoiceTool('list_options', {}, context).agents;
  const names = (items: typeof catalog) => items.map(({ name, models }) => ({ name, models }));

  expect(catalog).toHaveLength(33);
  expect(offers()).toEqual(names(catalog.slice(0, 32)));
  expect(runVoiceTool('choose_agent', { agent: 'Deep Atlas (Terminal)' }, context)).toMatchObject({ ok: false });
  expect(chooseAgent).not.toHaveBeenCalled();

  const last = terminals[terminals.length - 1]!;
  context.agentPick = { kind: 'terminal', harnessId: last.harnessId, modelId: null };
  expect(offers()).toEqual(names([...catalog.slice(0, 31), last]));

  // The companion reserves a row for an unavailable bound Chat. It is visible but not selectable.
  context.agentPick = { harnessId: 'retired_chat', modelId: null };
  expect(offers()).toEqual(names(catalog.slice(0, 31)));
});
