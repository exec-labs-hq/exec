import { applyStoryboardEdit, sceneStatus, type Timeline } from 'exec-video/model';
import { expect, it } from 'vitest';
import { buildAskAgentScenePrompt } from '../model/storyboard-prompt.js';

const tl: Timeline = { settings: { width: 1920, height: 1080, fps: 30 }, tracks: [{ id: 't', kind: 'motion', name: 'M', order: 0, muted: false, locked: false, gainDb: 0 }], clips: [] };
function prompt(clipIds: string[], types: Record<string, string>) {
  const board = applyStoryboardEdit(undefined, { kind: 'add', id: 's1', beat: 'Demo', plannedDurF: 90, clipIds }, tl, () => 'x');
  const scene = board.scenes[0]!;
  return buildAskAgentScenePrompt({ projectId: 'cp_1', scene, status: sceneStatus(scene, tl), clipTypes: new Map(Object.entries(types)), frame: 10, fps: 30, note: 'Slower' });
}

it('routes a plan-only scene to the plan procedure, with no clip tools', () => {
  const text = prompt([], {});
  expect(text).toContain('Revise a plan-only scene');
  expect(text).not.toMatch(/video_motion_write|replace_source|video_timeline_look/);
});

it('routes a motion scene to the motion procedure with the version guard', () => {
  const text = prompt(['c1'], { c1: 'motion' });
  expect(text).toContain('Revise a motion clip');
  expect(text).toContain('expected_version');
  expect(text).toContain('ask before using allow_discard');
  expect(text).not.toContain('Revise a media clip');
});

it('routes a media scene to the media procedure, and a mixed scene to both', () => {
  const media = prompt(['m1'], { m1: 'media' });
  expect(media).toContain('Revise a media clip');
  expect(media).toContain('replace_source');
  expect(media).not.toContain('Revise a motion clip');
  const mixed = prompt(['c1', 'm1'], { c1: 'motion', m1: 'media' });
  expect(mixed).toContain('Revise a motion clip');
  expect(mixed).toContain('Revise a media clip');
  expect(mixed).toContain('Do not approve');
});
