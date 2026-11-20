import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn(), emit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit: native.emit }));

const original = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  native.invoke.mockReset();
  native.emit.mockClear();
  if (original) Object.defineProperty(window, '__TAURI_INTERNALS__', original);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

function desktop() {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
}

test('studioTimelineEdit invokes studio_timeline_edit via invokeFinite with snake_case args and enforces 1..64 ops', async () => {
  desktop();
  const { studioTimelineEdit, STUDIO_TIMELINE_EDIT_MAX_OPS } = await import('../timeline.js');
  const { editTimeline } = await import('../../../../features/studio/api/timeline-edit.js');
  expect(editTimeline).toBe(studioTimelineEdit);

  const projectId = 'cp_11111111-2222-3333-4444-555555555555';
  const expected = { applied: 1, created: ['t_1'], changed: [], durationF: 0, warnings: [] };
  native.invoke.mockResolvedValueOnce(expected);

  const ops = [{ op: 'track_add', kind: 'video', name: 'Shots' }] as const;
  const result = await editTimeline({ project_id: projectId, client_id: 'client-1', ops });
  expect(result).toEqual(expected);
  expect(native.invoke).toHaveBeenCalledExactlyOnceWith('studio_timeline_edit', {
    project_id: projectId,
    client_id: 'client-1',
    ops,
  });

  // Empty ops rejected before calling native.
  await expect(
    studioTimelineEdit({ project_id: projectId, client_id: 'client-1', ops: [] }),
  ).rejects.toThrow('ops');
  expect(native.invoke).toHaveBeenCalledTimes(1);

  // >64 ops rejected before calling native.
  const tooMany = Array.from({ length: STUDIO_TIMELINE_EDIT_MAX_OPS + 1 }, (_, i) => ({
    op: 'track_remove' as const,
    id: `t_${i}`,
  }));
  await expect(
    studioTimelineEdit({ project_id: projectId, client_id: 'client-1', ops: tooMany }),
  ).rejects.toThrow('64');
  expect(native.invoke).toHaveBeenCalledTimes(1);
});

test('studioTimelineEdit refuses in browser preview without calling invoke', async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const { studioTimelineEdit } = await import('../timeline.js');
  await expect(
    studioTimelineEdit({
      project_id: 'cp_11111111-2222-3333-4444-555555555555',
      client_id: 'client-1',
      ops: [{ op: 'track_add', kind: 'video' }],
    }),
  ).rejects.toThrow('browser preview');
  expect(native.invoke).not.toHaveBeenCalled();
});
