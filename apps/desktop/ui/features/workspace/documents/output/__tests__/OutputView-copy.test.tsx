import { Buffer } from 'node:buffer';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { onToastDispatchedForTest } from '../../../../../components/toast.js';
import type { HarnessArtifactRange } from '../../../../../entities/harness/model/artifacts.js';
import type { OutputWorkspaceTab } from '../../../../../entities/workspace-tab/model/types.js';
import { readHarnessArtifactRange } from '../../../../../platform/tauri/harness/artifacts.js';
import { OutputView } from '../OutputView.js';

vi.mock('../../../../../platform/tauri/harness/artifacts.js', () => ({ readHarnessArtifactRange: vi.fn() }));
vi.mock('../../../../conversations/transcript/public.js', async () => ({
  formatByteCount: () => null,
  useOutputCopy: (await import('../../../../conversations/transcript/runtime/useOutputCopy.js')).useOutputCopy,
}));
const read = vi.mocked(readHarnessArtifactRange);
const writeText = vi.fn(async (_text: string) => {});
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const clipboardItemDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
const tab: OutputWorkspaceTab = {
  id: 'output', kind: 'output', title: 'Output', blockId: 'block', conversationId: 'chat',
  body: null, artifactId: 'saved', mediaType: 'text/plain', byteCount: null, language: 'plaintext',
};
function range(text: string, id = 'saved', offset = 0, length = 65536): HarnessArtifactRange {
  const bytes = Buffer.from(text, 'utf8');
  const selected = bytes.subarray(offset, offset + length);
  return { artifactId: id, offset, byteCount: selected.length, totalBytes: bytes.length,
    dataBase64: selected.toString('base64') };
}
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const show = async (value = tab) => {
  await act(async () => root.render(createElement(OutputView, { tab: value, bottomInset: 0 })));
};
const copy = async () => {
  const button = host.querySelector<HTMLButtonElement>('button[aria-label="Copy content"]');
  expect(button).not.toBeNull();
  await act(async () => button!.click());
};
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: undefined });
  read.mockReset(); writeText.mockClear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (clipboardItemDescriptor) Object.defineProperty(globalThis, 'ClipboardItem', clipboardItemDescriptor);
  else Reflect.deleteProperty(globalThis, 'ClipboardItem');
});

test('Copy content reads the whole result and preserves UTF-8 beyond the loaded 64KiB', async () => {
  const text = 'x'.repeat(65535) + '😀' + '\nlast line\n';
  read.mockImplementation(async (id, offset, length) => range(text, id, offset, length));
  await show();
  expect(read.mock.calls).toEqual([['saved', 0, 65536]]);
  expect(host.textContent).not.toContain('last line');
  read.mockClear();
  await copy();
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText.mock.calls[0]?.[0] === text).toBe(true);
  expect(read.mock.calls).toEqual([['saved', 0, 65536], ['saved', 65536, 65536]]);
});

test('multipart Copy includes interleaved inline parts and later artifacts not loaded in the viewer', async () => {
  const first = 'a'.repeat(65536) + '\nend of first';
  read.mockImplementation(async (id, offset, length) => range(id === 'first' ? first : 'second result', id, offset, length));
  await show({ ...tab, artifactId: null, parts: [
    { body: 'prefix', artifactId: null }, { body: null, artifactId: 'first' },
    { body: 'middle', artifactId: null }, { body: null, artifactId: 'second' },
    { body: 'suffix\n', artifactId: null },
  ] });
  expect(read.mock.calls).toEqual([['first', 0, 65536]]);
  expect(host.textContent).not.toContain('second result');
  read.mockClear();
  await copy();
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(writeText.mock.calls[0]?.[0] === `prefix\n\n${first}\n\nmiddle\n\nsecond result\n\nsuffix\n`).toBe(true);
  expect(read.mock.calls).toEqual([
    ['first', 0, 65536], ['first', 65536, 65536], ['second', 0, 65536],
  ]);
});

test('failed complete-content Copy dispatches an error toast and never writes the loaded prefix', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  const text = 'x'.repeat(65536) + 'remaining content';
  read.mockImplementation(async (id, offset, length) => range(text, id, offset, length));
  await show();
  read.mockClear();
  read.mockResolvedValueOnce(range(text)).mockRejectedValueOnce(new Error('Cannot read remaining output'));
  await copy();
  off();
  expect(writeText).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(toasts.some((msg) => /copy|read|output/i.test(msg))).toBe(true);
});
