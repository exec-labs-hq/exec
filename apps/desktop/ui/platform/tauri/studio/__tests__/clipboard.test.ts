import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn(), emit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ emit: native.emit }));

const original = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
afterEach(() => {
  vi.resetModules();
  native.invoke.mockReset();
  if (original) Object.defineProperty(window, '__TAURI_INTERNALS__', original);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

test('copy and paste call the two finite commands with exactly their snake_case arguments', async () => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
  const { studioClipboardCopy, studioClipboardPaste } = await import('../clipboard.js');
  native.invoke.mockResolvedValueOnce({}).mockResolvedValueOnce({ kind: 'image' });
  await studioClipboardCopy({ project_id: 'cp_1', client_id: 'c', node_ids: ['1:2'] });
  expect(await studioClipboardPaste({ project_id: 'cp_1', client_id: 'c', state_vector: 'AA==', at: { x: 1, y: 2 } }))
    .toEqual({ kind: 'image' });
  expect(native.invoke.mock.calls.map(([command, args]) => [command, args])).toEqual([
    ['studio_clipboard_copy', { project_id: 'cp_1', client_id: 'c', node_ids: ['1:2'] }],
    ['studio_clipboard_paste', { project_id: 'cp_1', client_id: 'c', state_vector: 'AA==', at: { x: 1, y: 2 } }],
  ]);
});

test('the browser preview refuses with the existing unavailable copy and calls nothing', async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const { studioClipboardCopy, studioClipboardPaste } = await import('../clipboard.js');
  await expect(studioClipboardCopy({ project_id: 'p', client_id: 'c', node_ids: ['1:1'] }))
    .rejects.toThrow('Canvases are unavailable in the browser preview.');
  await expect(studioClipboardPaste({ project_id: 'p', client_id: 'c' })).rejects.toThrow();
  expect(native.invoke).not.toHaveBeenCalled();
});
