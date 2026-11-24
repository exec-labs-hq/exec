import { expect, test, vi } from 'vitest';

import type { VoiceModelInfo } from '../voice-effort.js';
import { matchEffort } from '../voice-effort.js';
import { runVoiceTool, type VoiceToolContext } from '../voice-tools.js';

const rungs = (...ids: string[]) => ids.map((id) => ({ id, name: id === 'xhigh' ? 'Extra high' : id[0]!.toUpperCase() + id.slice(1) }));
const opus: VoiceModelInfo = { id: 'opus-4', name: 'Claude Opus 4', isDefault: false, efforts: rungs('low', 'medium', 'high', 'xhigh', 'max'), defaultEffort: 'medium', effort: 'medium' };
const sonnet: VoiceModelInfo = { id: 'sonnet-4', name: 'Claude Sonnet 4', isDefault: true, efforts: rungs('low', 'medium', 'high'), defaultEffort: 'medium', effort: 'high' };
const plain: VoiceModelInfo = { id: 'plain', name: 'Plain', isDefault: false, efforts: [], defaultEffort: null, effort: null };
const ready = [
  { harnessId: 'claude_code', name: 'Claude Code', models: ['opus-4', 'sonnet-4', 'plain'], catalog: [opus, sonnet, plain] },
  { harnessId: 'codex', name: 'Codex', models: [] },
];
const project = { kind: 'project', repositoryId: 'r', repositoryName: 'Vox' } as const;

function setup(overrides: Partial<VoiceToolContext> = {}) {
  const chooseAgent = vi.fn();
  const setEffort = vi.fn();
  const context: VoiceToolContext = {
    destination: project, projects: [], ready, agentPick: null, effective: { harnessId: 'claude_code', modelId: 'sonnet-4' },
    chooseDestination: vi.fn(), chooseAgent, setEffort, ...overrides,
  };
  return { context, chooseAgent, setEffort };
}
const choose = (args: Record<string, unknown>, context: VoiceToolContext) => runVoiceTool('choose_agent', args, context);

test.each([
  ['high', 'high'], ['HIGH', 'high'], ['extra high', 'xhigh'], ['x high', 'xhigh'], ['maximum', 'max'], ['max', 'max'],
  ['lowest', 'low'], ['default', 'medium'], ['med', 'medium'],
])('"%s" lands on the %s rung of a five-rung ladder', (said, id) => {
  expect(matchEffort(said, opus)).toEqual({ kind: 'one', item: expect.objectContaining({ id }) });
});

test('"maximum" is the top rung of a ladder that has no rung called max', () => {
  expect(matchEffort('maximum', sonnet)).toEqual({ kind: 'one', item: expect.objectContaining({ id: 'high' }) });
});

test('effort alone changes the effort of the agent and model already shown, and nothing else', () => {
  const { context, chooseAgent, setEffort } = setup();
  expect(choose({ effort: 'high' }, context)).toEqual({ ok: true, workGoesTo: 'Vox', agent: 'Claude Code', model: 'sonnet-4', effort: 'High' });
  expect(setEffort).toHaveBeenCalledWith('sonnet-4', 'high');
  expect(chooseAgent).not.toHaveBeenCalled();
});

test('a model and an effort in one breath apply to the new model, and the effort is that model\'s rung', () => {
  const { context, chooseAgent, setEffort } = setup();
  expect(choose({ model: 'opus', effort: 'maximum' }, context)).toMatchObject({ ok: true, model: 'opus-4', effort: 'Max' });
  expect(chooseAgent).toHaveBeenCalledWith({ harnessId: 'claude_code', modelId: 'opus-4' });
  expect(setEffort).toHaveBeenCalledWith('opus-4', 'max');
});

test('a model is matched by its display name as well as its id, and keeps the current agent', () => {
  const { context, chooseAgent } = setup({ effective: null, agentPick: { harnessId: 'claude_code', modelId: null } });
  expect(choose({ model: 'Claude Opus 4' }, context)).toMatchObject({ ok: true, agent: 'Claude Code', model: 'opus-4' });
  expect(chooseAgent).toHaveBeenCalledWith({ harnessId: 'claude_code', modelId: 'opus-4' });
});

test('an effort the model lacks is refused with the ones it has, and a model switch beside it is not applied', () => {
  const { context, chooseAgent, setEffort } = setup();
  expect(choose({ model: 'sonnet', effort: 'max' }, context)).toMatchObject({ ok: false, efforts: ['Low', 'Medium', 'High'] });
  expect(choose({ model: 'plain', effort: 'high' }, context)).toMatchObject({ ok: false });
  expect(chooseAgent).not.toHaveBeenCalled();
  expect(setEffort).not.toHaveBeenCalled();
});

test('with nothing chosen and nothing shown, the person is asked which agent', () => {
  const { context, setEffort } = setup({ effective: null });
  expect(choose({ effort: 'high' }, context)).toMatchObject({ ok: false, agents: ['Claude Code', 'Codex'] });
  expect(setEffort).not.toHaveBeenCalled();
});

test('an agent whose models are not known yet says so instead of guessing an effort', () => {
  const { context, setEffort } = setup({ effective: { harnessId: 'codex', modelId: null } });
  expect(choose({ effort: 'high' }, context)).toMatchObject({ ok: false, error: expect.stringMatching(/not known/) });
  expect(setEffort).not.toHaveBeenCalled();
});

test('an open Task keeps its agent and model, but its effort can change', () => {
  const { context, chooseAgent, setEffort } = setup({ agentFixed: true, destination: { kind: 'tasks' } });
  expect(choose({ model: 'opus' }, context)).toMatchObject({ ok: false, error: expect.stringMatching(/keeps its own/) });
  expect(choose({ effort: 'low' }, context)).toMatchObject({ ok: true, workGoesTo: 'No bot chosen', effort: 'Low' });
  expect(chooseAgent).not.toHaveBeenCalled();
  expect(setEffort).toHaveBeenCalledWith('sonnet-4', 'low');
});

test('an empty request is asked about, and list_options reports the current model, effort and levels', () => {
  const { context } = setup();
  expect(choose({}, context)).toMatchObject({ ok: false });
  expect(runVoiceTool('list_options', {}, context)).toMatchObject({
    working: { agent: 'Claude Code', model: 'sonnet-4', effort: 'High', efforts: ['Low', 'Medium', 'High'] },
  });
});

test('effort alone applies to the shown model even when it is not the agent\'s default', () => {
  const { context, setEffort } = setup({ effective: { harnessId: 'claude_code', modelId: 'opus-4' } });
  expect(choose({ effort: 'extra high' }, context)).toMatchObject({ ok: true, model: 'opus-4', effort: 'Extra high' });
  expect(setEffort).toHaveBeenCalledWith('opus-4', 'xhigh');
});
