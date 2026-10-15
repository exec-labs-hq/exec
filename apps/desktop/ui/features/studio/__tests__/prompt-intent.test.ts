import { expect, test } from 'vitest';
import { FILL_TARGET_TYPES, PROMPT_DRAFTS, generatingNodeIds, resolveCanvasPromptIntent } from '../composer/model/prompt-intent.js';

const nodes: Record<string, { type: string; fills?: Array<{ type: string }> }> = {
  frame: { type: 'FRAME', fills: [{ type: 'SOLID' }] },
  rect: { type: 'RECTANGLE', fills: [] },
  text: { type: 'TEXT' },
  group: { type: 'GROUP' },
  photo: { type: 'RECTANGLE', fills: [{ type: 'IMAGE' }] },
  busy: { type: 'FRAME', fills: [] },
};
const graph = { getNode: (id: string) => nodes[id] };

test('the fill-target types are exactly the host FILLABLE list', () => {
  expect([...FILL_TARGET_TYPES]).toEqual(['FRAME', 'RECTANGLE', 'ELLIPSE', 'POLYGON', 'STAR', 'VECTOR']);
});

test('selection needs a non-empty selection and adds no chips, placement or text', () => {
  expect(resolveCanvasPromptIntent({ kind: 'selection' }, graph, { selectedIds: new Set(['frame']) }))
    .toEqual({ ok: true, nodeIds: [], placement: null, draft: '' });
  expect(resolveCanvasPromptIntent({ kind: 'selection' }, graph)).toEqual({ ok: false, reason: 'no_selection' });
  expect(resolveCanvasPromptIntent({ kind: 'selection' }, graph, { selectedIds: new Set() })).toEqual({ ok: false, reason: 'no_selection' });
});

test('generate here needs finite document coordinates and carries them as placement', () => {
  expect(resolveCanvasPromptIntent({ kind: 'generate_here', at: { x: 12.5, y: -3 } }, graph))
    .toEqual({ ok: true, nodeIds: [], placement: { at: { x: 12.5, y: -3 } }, draft: PROMPT_DRAFTS.generateHere });
  for (const at of [{ x: NaN, y: 0 }, { x: 0, y: Infinity }, { x: -Infinity, y: 1 }]) {
    expect(resolveCanvasPromptIntent({ kind: 'generate_here', at }, graph)).toEqual({ ok: false, reason: 'bad_point' });
  }
});

test('generate into needs an existing fill-target node without an image fill that is not generating', () => {
  const ok = (nodeId: string, generating = new Set<string>()) =>
    resolveCanvasPromptIntent({ kind: 'generate_into', nodeId }, graph, { generating });
  expect(ok('frame')).toEqual({ ok: true, nodeIds: ['frame'], placement: null, draft: PROMPT_DRAFTS.generateInto });
  expect(ok('rect').ok).toBe(true);
  expect(ok('missing')).toEqual({ ok: false, reason: 'node_missing' });
  expect(ok('text')).toEqual({ ok: false, reason: 'not_fill_target' });
  expect(ok('group')).toEqual({ ok: false, reason: 'not_fill_target' });
  // A node that already has an image is not a place to generate into; New version is its action.
  expect(ok('photo')).toEqual({ ok: false, reason: 'not_fill_target' });
  expect(ok('busy', new Set(['busy']))).toEqual({ ok: false, reason: 'generating' });
});

test('new version needs an existing node with an image fill', () => {
  const go = (nodeId: string) => resolveCanvasPromptIntent({ kind: 'new_version', nodeId }, graph);
  expect(go('photo')).toEqual({ ok: true, nodeIds: ['photo'], placement: null, draft: PROMPT_DRAFTS.newVersion });
  expect(go('frame')).toEqual({ ok: false, reason: 'not_image' });
  expect(go('missing')).toEqual({ ok: false, reason: 'node_missing' });
});

test('the drafts are the contract copy', () => {
  expect(PROMPT_DRAFTS).toEqual({
    generateHere: 'Generate an image here: ',
    generateInto: 'Generate an image for this: ',
    newVersion: 'A new version of this: ',
  });
});

const record = (state: string, placeholders: unknown) => ({ get: (key: string) => (key === 'state' ? state : { placeholders }) });

test('only pending and running generations contribute their placeholder ids', () => {
  const generations = new Map([
    ['g1', record('pending', ['a', 'b'])],
    ['g2', record('running', ['c'])],
    ['g3', record('done', ['d'])],
    ['g4', record('failed', ['e'])],
    ['g5', record('cancelled', ['f'])],
    ['g6', record('pending', 'not-an-array')],
    ['g7', record('running', ['g', 7, null])],
  ]);
  expect([...generatingNodeIds(generations)].sort()).toEqual(['a', 'b', 'c', 'g']);
  expect(generatingNodeIds(undefined).size).toBe(0);
});
