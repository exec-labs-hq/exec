import { expect, test } from 'vitest';

import type { HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { agentChoices, currentModelId, MAX_EFFORTS, MAX_MODELS, modelChoices } from '../model-choices.js';

const model = (id: string, extra: Partial<HarnessModel> = {}): HarnessModel => ({ id, displayName: id.toUpperCase(), ...extra }) as HarnessModel;
const label = (id: string): string => `L-${id}`;

test('the current model is the one named, else the default, else the first, as the prompt box shows it', () => {
  const list = [model('a'), model('b', { isDefault: true }), model('c')];
  expect(currentModelId(list, { harnessId: 'h', modelId: 'c' })).toBe('c');
  expect(currentModelId(list, { harnessId: 'h', modelId: null })).toBe('b');
  expect(currentModelId(list, { harnessId: 'h', modelId: 'gone' })).toBe('b');
  expect(currentModelId([model('a'), model('b')], { harnessId: 'h', modelId: null })).toBe('a');
  expect(currentModelId([], { harnessId: 'h', modelId: null })).toBeNull();
  expect(currentModelId(list, null)).toBeNull();
});

test('models carry their name, whether they are the default, and their effort ladder with names', () => {
  const [first, second] = modelChoices([
    model('a', { isDefault: true, efforts: [{ id: 'low' }, { id: 'high' }] }),
    model('b', { displayName: '  B two  ' }),
  ], 'a', label);
  expect(first).toEqual({ id: 'a', name: 'A', isDefault: true, efforts: [{ id: 'low', name: 'L-low' }, { id: 'high', name: 'L-high' }] });
  expect(second).toEqual({ id: 'b', name: 'B two' });
  expect('efforts' in (second ?? {})).toBe(false);
});

test('a model whose id or name the shell would refuse is left out, and a repeated id is offered once', () => {
  const bad = [model('x'.repeat(81)), model('two\nlines'), model(''), model('ok'), model('ok'), model('named', { displayName: '\u0000' })];
  expect(modelChoices(bad, null, label).map((entry) => entry.id)).toEqual(['ok', 'named']);
  expect(modelChoices(bad, null, label).at(-1)?.name).toBe('named');
});

test('a rung the shell would refuse is dropped, and a ladder is cut to the most it accepts', () => {
  const rungs = Array.from({ length: MAX_EFFORTS + 3 }, (_, n) => ({ id: `r${n}` }));
  const [entry] = modelChoices([model('a', { efforts: [{ id: 'bad\nid' }, ...rungs] })], null, label);
  expect(entry?.efforts).toHaveLength(MAX_EFFORTS);
  expect(entry?.efforts?.[0]?.id).toBe('r0');
});

test('a long catalog is cut to the limit, except that the current model always keeps a seat', () => {
  const many = Array.from({ length: MAX_MODELS + 10 }, (_, n) => model(`m${n}`));
  expect(modelChoices(many, 'm0', label)).toHaveLength(MAX_MODELS);
  const last = `m${MAX_MODELS + 5}`;
  const kept = modelChoices(many, last, label);
  expect(kept).toHaveLength(MAX_MODELS);
  expect(kept.at(-1)?.id).toBe(last);
});

test('agents are named as the shell accepts them, in order, once each, and the current one is never cut', () => {
  const agents = [
    { harnessId: 'codex', name: 'Codex' },
    { harnessId: 'codex', name: 'Again' },
    { harnessId: 'pi', name: '  ' },
    { harnessId: 'bad\nid', name: 'Bad' },
    { harnessId: 'claude-code', name: 'Claude Code' },
  ];
  expect(agentChoices(agents, 'codex')).toEqual([
    { id: 'codex', name: 'Codex' },
    { id: 'pi', name: 'pi' },
    { id: 'claude-code', name: 'Claude Code' },
  ]);
  const many = Array.from({ length: 40 }, (_, n) => ({ harnessId: `a${n}`, name: `A${n}` }));
  expect(agentChoices(many, 'a39')).toHaveLength(32);
  expect(agentChoices(many, 'a39').at(-1)?.id).toBe('a39');
});
