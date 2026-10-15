import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { OutputWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import { readHarnessArtifactRange } from '../../../../../platform/tauri/harness/artifacts.js';
import { useOutputContent } from '../useOutputContent.js';

vi.mock('../../../../../platform/tauri/harness/artifacts.js', () => ({ readHarnessArtifactRange: vi.fn() }));
const read = vi.mocked(readHarnessArtifactRange);
const tab: OutputWorkspaceTab = { id: 'output-1', kind: 'output', title: 'Output', blockId: 'block',
  conversationId: 'chat', body: null, artifactId: 'saved', mediaType: 'text/plain', byteCount: null, language: 'plaintext' };
let current: ReturnType<typeof useOutputContent>;
const host = document.createElement('div');
let root: ReturnType<typeof createRoot>;
function Probe({ value }: { value: OutputWorkspaceTab }) { current = useOutputContent(value); return null; }
const show = async (value = tab) => act(async () => root.render(createElement(Probe, { value })));
const chunk = (value: string, offset = 0, length = 65536) => {
  const bytes = new TextEncoder().encode(value);
  const selected = bytes.slice(offset, offset + length);
  return { artifactId: 'saved', offset, byteCount: selected.length, totalBytes: bytes.length,
    dataBase64: btoa(String.fromCharCode(...selected)) };
};
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  read.mockReset(); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); });

test('bounded sequential reads preserve Unicode across a 64KiB boundary', async () => {
  const text = 'x'.repeat(65535) + '😀' + 'done';
  read.mockImplementation(async (_id, offset, length) => chunk(text, offset, length));
  await show();
  expect(read).toHaveBeenLastCalledWith('saved', 0, 65536);
  expect(current.complete).toBe(false);
  await act(async () => { await current.loadMore(); });
  expect(read).toHaveBeenLastCalledWith('saved', 65536, 65536);
  expect(current.body === text).toBe(true);
  expect(current.complete).toBe(true);
});

test('one document preserves genuine inline and artifact parts in order', async () => {
  read.mockImplementation(async (id) => chunk(id === 'a' ? 'first artifact' : 'second artifact'));
  await show({ ...tab, artifactId: null, parts: [
    { body: 'prefix', artifactId: null }, { body: null, artifactId: 'a' },
    { body: 'middle', artifactId: null }, { body: null, artifactId: 'b' }, { body: 'suffix', artifactId: null },
  ] });
  expect(read).toHaveBeenCalledTimes(1);
  expect(current.body).toBe('prefix\n\nfirst artifact\n\nmiddle');
  await act(async () => { await current.loadMore(); });
  expect(current.body).toBe('prefix\n\nfirst artifact\n\nmiddle\n\nsecond artifact\n\nsuffix');
  expect(current.complete).toBe(true);
});

test('an old artifact response cannot replace a newly selected tab', async () => {
  let resolve!: (value: ReturnType<typeof chunk>) => void;
  read.mockImplementation(() => new Promise((done) => { resolve = done; }));
  await show();
  await show({ ...tab, id: 'other', artifactId: null, body: 'new tab' });
  await act(async () => resolve(chunk('stale')));
  expect(current.body).toBe('new tab');
});

test('failed reads can retry at the same offset and concurrent clicks do not duplicate reads', async () => {
  read.mockRejectedValueOnce(new Error('Cannot read output')).mockResolvedValue(chunk('recovered'));
  await show();
  expect(current.error).not.toBeNull();
  await act(async () => { await Promise.all([current.loadMore(), current.loadMore()]); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls.map((call) => call[1])).toEqual([0, 0]);
  expect(current.body).toBe('recovered');
  expect(current.error).toBeNull();
});
