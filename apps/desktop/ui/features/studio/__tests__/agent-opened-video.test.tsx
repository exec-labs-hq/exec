import { act } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { Harness, native, project, root, state } from './support/canvas-tab-commands-harness.js';

const bus = vi.hoisted(() => ({ handlers: new Map<string, (payload: any) => void>() }));
vi.mock('../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (name: string, handler: (payload: unknown) => void) => {
    bus.handlers.set(name, handler);
    return () => bus.handlers.delete(name);
  }),
}));

const emit = (payload: { projectId: string; slug: string; threadId: string; surface?: 'editor' }) =>
  act(async () => { bus.handlers.get('studio://agent-opened')?.(payload); });
const canvases = () => state.tabs.filter((tab) => tab.kind === 'canvas');

beforeEach(() => bus.handlers.clear());

test('a project the agent opened with video_open appears in the video editor', async () => {
  native.list.mockResolvedValue({ projects: [{ ...project('reel'), surface: 'editor' as const }] });
  await act(async () => root.render(<Harness />));
  await emit({ projectId: 'cp_reel', slug: 'reel', threadId: 'thread', surface: 'editor' });
  expect(canvases()).toHaveLength(1);
  expect(canvases()[0]).toMatchObject({ projectId: 'cp_reel', surface: 'editor' });
});

test('a project the agent opened with canvas_open stays a canvas', async () => {
  native.list.mockResolvedValue({ projects: [{ ...project('poster'), surface: 'canvas' as never }] });
  await act(async () => root.render(<Harness />));
  await emit({ projectId: 'cp_poster', slug: 'poster', threadId: 'thread' });
  expect(canvases()).toHaveLength(1);
  expect(canvases()[0]?.surface).toBeUndefined();
});

test('video_open accepts a legacy project without surface and rejects an explicit canvas surface', async () => {
  native.list.mockResolvedValueOnce({ projects: [{ ...project('poster'), surface: 'canvas' as never }] });
  await act(async () => root.render(<Harness />));
  await emit({ projectId: 'cp_poster', slug: 'poster', threadId: 'thread', surface: 'editor' });
  expect(canvases()).toHaveLength(0);
  native.list.mockResolvedValueOnce({ projects: [project('legacy-cut')] });
  await emit({ projectId: 'cp_legacy-cut', slug: 'legacy-cut', threadId: 'thread', surface: 'editor' });
  expect(canvases()).toHaveLength(1);
  expect(canvases()[0]).toMatchObject({ projectId: 'cp_legacy-cut', surface: 'editor' });
});
