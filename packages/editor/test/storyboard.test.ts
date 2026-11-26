import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyStoryboardEdit, sceneStatus, StoryboardError, validate, type Clip, type Timeline } from '../src/model/index.js';

const clip = (id: string, start: number, hash: string): Clip => ({
  id, type: 'motion', track: 't', start, dur: 30, blockId: null, source: { hash, ext: 'html' }, revision: 1, params: {}, paramDefs: [], assets: {}, scope: 'overlay',
}) as Clip;
const tl = (clips: Clip[]): Timeline => ({ settings: { width: 1920, height: 1080, fps: 30 }, tracks: [{ id: 't', kind: 'motion', name: 'M', order: 0, muted: false, locked: false, gainDb: 0 }], clips });
const h = (c: string) => c.repeat(40);
const id = () => 'gen';

test('approval is bound to the reviewed revision and goes stale when content or timing changes', () => {
  const a = tl([clip('c1', 0, h('a'))]);
  let board = applyStoryboardEdit(undefined, { kind: 'add', id: 's1', beat: 'Hook', plannedDurF: 30, clipIds: ['c1'] }, a, id);
  const rev = sceneStatus(board.scenes[0]!, a).revision;
  board = applyStoryboardEdit(board, { kind: 'approve', id: 's1', reviewed: rev }, a, id);
  assert.equal(sceneStatus(board.scenes[0]!, a).approval, 'approved');
  assert.equal(sceneStatus(board.scenes[0]!, tl([clip('c1', 0, h('b'))])).approval, 'stale');
  assert.equal(sceneStatus(board.scenes[0]!, tl([clip('c1', 10, h('a'))])).approval, 'stale');
  assert.throws(() => applyStoryboardEdit(board, { kind: 'approve', id: 's1', reviewed: 'sr1:old' }, a, id), (e) => e instanceof StoryboardError && e.code === 'stale');
});

test('edits never mutate their input and reject malformed changes', () => {
  const a = tl([]);
  const board = applyStoryboardEdit(undefined, { kind: 'add', id: 's1', beat: 'One', plannedDurF: 30 }, a, id);
  const frozen = JSON.stringify(board);
  const two = applyStoryboardEdit(board, { kind: 'add', id: 's2', beat: 'Two', plannedDurF: 30 }, a, id);
  assert.equal(JSON.stringify(board), frozen);
  assert.deepEqual(applyStoryboardEdit(two, { kind: 'reorder', ids: ['s2', 's1'] }, a, id).scenes.map((s) => s.id), ['s2', 's1']);
  assert.throws(() => applyStoryboardEdit(two, { kind: 'reorder', ids: ['s2'] }, a, id), StoryboardError);
  assert.throws(() => applyStoryboardEdit(two, { kind: 'add', id: 's1', beat: 'dup', plannedDurF: 30 }, a, id), StoryboardError);
  assert.throws(() => applyStoryboardEdit(two, { kind: 'add', beat: '', plannedDurF: 30 }, a, id), StoryboardError);
  assert.throws(() => applyStoryboardEdit(two, { kind: 'add', beat: 'x', plannedDurF: 1.5 }, a, id), StoryboardError);
  assert.throws(() => applyStoryboardEdit(two, { kind: 'update', id: 'nope', patch: {} }, a, id), (e) => e instanceof StoryboardError && e.code === 'not_found');
  assert.deepEqual(validate({ ...a, storyboard: two }), []);
  assert.equal(validate({ ...a, storyboard: { scenes: [two.scenes[0]!, two.scenes[0]!] } }).length, 1);
});

test('feedback records the revision it was written against and survives later changes', () => {
  const a = tl([clip('c1', 0, h('a'))]);
  let board = applyStoryboardEdit(undefined, { kind: 'add', id: 's1', beat: 'Hook', plannedDurF: 30, clipIds: ['c1'] }, a, id);
  const rev = sceneStatus(board.scenes[0]!, a).revision;
  board = applyStoryboardEdit(board, { kind: 'comment', id: 's1', by: 'person', text: 'Slower', reviewed: rev }, a, id);
  const changed = sceneStatus(board.scenes[0]!, tl([clip('c1', 0, h('b'))]));
  assert.equal(changed.feedback[0]!.outdated, true);
  assert.equal(sceneStatus(board.scenes[0]!, a).feedback[0]!.outdated, false);
});

test('a plan and a rendered scene have different revisions, and an unlinked overlay changes only the rendered one', () => {
  const a = tl([clip('c1', 0, h('a'))]);
  const plan = applyStoryboardEdit(undefined, { kind: 'add', id: 'p', beat: 'Plan', plannedDurF: 30 }, a, id).scenes[0]!;
  assert.match(sceneStatus(plan, a).revision, /^pr1:/);
  const scene = applyStoryboardEdit(undefined, { kind: 'add', id: 's', beat: 'Hook', plannedDurF: 30, clipIds: ['c1'] }, a, id).scenes[0]!;
  const base = sceneStatus(scene, a);
  assert.equal(base.kind, 'visual');
  const overlay = { ...clip('o', 5, h('b')), track: 't2' } as Clip;
  const withOverlay = { ...a, tracks: [...a.tracks, { ...a.tracks[0]!, id: 't2' }], clips: [...a.clips, overlay] };
  assert.notEqual(sceneStatus(scene, withOverlay).revision, base.revision);
  const outside = { ...withOverlay, clips: [...a.clips, { ...overlay, start: 100 } as Clip] };
  assert.equal(sceneStatus(scene, outside).revision, base.revision);
  assert.notEqual(sceneStatus(scene, { ...a, settings: { ...a.settings, width: 1280, height: 720 } }).revision, base.revision);
});

test('an edit that would make the board too large is refused with the size, and shrinking edits still work', () => {
  const a = tl([]);
  let board = applyStoryboardEdit(undefined, { kind: 'add', id: 's1', beat: 'One', plannedDurF: 30 }, a, id);
  for (const sid of ['s2', 's3', 's4']) board = applyStoryboardEdit(board, { kind: 'add', id: sid, beat: sid, plannedDurF: 30 }, a, id);
  let n = 0;
  assert.throws(() => {
    for (;; n++) board = applyStoryboardEdit(board, { kind: 'comment', id: `s${(n % 4) + 1}`, feedbackId: `f${n}`, by: 'person', text: 'x'.repeat(1900), reviewed: 'pr1:0123456789abcdef' }, a, id);
  }, (e) => e instanceof StoryboardError && /too large \(\d+ of 256 KiB\)/.test(e.message));
  assert.ok(n > 50);
  assert.equal(applyStoryboardEdit(board, { kind: 'remove', id: 's1' }, a, id).scenes.length, 3);
});
