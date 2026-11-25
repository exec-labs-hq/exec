import { Buffer } from 'node:buffer';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { onToastDispatchedForTest } from '../../../../../components/toast.js';
import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import type { HarnessArtifactRange } from '../../../../../entities/harness/model/artifacts.js';
import { readHarnessArtifactRange } from '../../../../../platform/tauri/harness/artifacts.js';
import type { ToolIoSection } from '../../model/tool-presentation/io.js';
import { ToolPayloadSection } from '../ToolPayloadSection.js';

vi.mock('../../../../../platform/tauri/harness/artifacts.js', () => ({ readHarnessArtifactRange: vi.fn() }));
const read = vi.mocked(readHarnessArtifactRange);
const writeText = vi.fn(async (_text: string) => {});
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const clipboardItemDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
const base: HarnessContentBlock = {
  id: 'result', blockKey: 'output', ordinal: 0, contentModelVersion: 1,
  semanticType: 'tool.output', relation: 'result', label: null, mediaType: 'text/plain',
  revision: 1, storage: { kind: 'inline_text', text: 'original' }, metadata: null,
  complete: true, contentSha256: null, byteCount: null,
};
const artifact = (id = 'saved'): HarnessContentBlock => ({ ...base, storage: { kind: 'artifact', artifactId: id } });
const inline = (text: string, id = 'inline'): HarnessContentBlock => ({
  ...base, id, blockKey: id, storage: { kind: 'inline_text', text },
});
function range(text: string, id = 'saved', offset = 0, length = 65536): HarnessArtifactRange {
  const bytes = Buffer.from(text, 'utf8');
  const selected = bytes.subarray(offset, offset + length);
  return { artifactId: id, offset, byteCount: selected.length, totalBytes: bytes.length,
    dataBase64: selected.toString('base64') };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let mounted: boolean;
const show = async (blocks: readonly HarnessContentBlock[], title: ToolIoSection['title'] = 'Output') => {
  await act(async () => root.render(createElement(ToolPayloadSection, {
    section: { title, blocks }, failed: true, onOpenOutput: () => {},
  })));
};
const copyButton = (title = 'output'): HTMLButtonElement => {
  const button = host.querySelector<HTMLButtonElement>(`button[aria-label="Copy ${title}"]`);
  expect(button, `persistent Copy ${title} control`).not.toBeNull();
  return button!;
};
const clickCopy = async (title = 'output') => { await act(async () => copyButton(title).click()); };

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: undefined });
  writeText.mockClear();
  read.mockReset();
  read.mockImplementation(async (id, offset, length) => range('preview text', id, offset, length));
  host = document.createElement('div'); document.body.append(host);
  root = createRoot(host); mounted = true;
});
afterEach(async () => {
  if (mounted) await act(async () => root.unmount());
  host.remove();
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (clipboardItemDescriptor) Object.defineProperty(globalThis, 'ClipboardItem', clipboardItemDescriptor);
  else Reflect.deleteProperty(globalThis, 'ClipboardItem');
});

const shapes: readonly { name: string; storage: HarnessContentBlock['storage']; expected: string }[] = [
  { name: 'JSON arguments', storage: { kind: 'inline_json', value: { text: 'value', output: 'a field' } },
    expected: JSON.stringify({ text: 'value', output: 'a field' }, null, 2) },
  { name: 'null', storage: { kind: 'inline_json', value: null }, expected: 'null' },
  { name: 'error result', storage: { kind: 'inline_json', value: { isError: true, message: 'Failed', code: 7 } },
    expected: JSON.stringify({ isError: true, message: 'Failed', code: 7 }, null, 2) },
  { name: 'array', storage: { kind: 'inline_json', value: ['one', { two: 2 }] },
    expected: JSON.stringify(['one', { two: 2 }], null, 2) },
  { name: 'reference', storage: { kind: 'reference', target: { kind: 'file', path: '/workspace/result.txt' } },
    expected: '/workspace/result.txt' },
];
test.each(shapes.flatMap((shape) => (['Input', 'Output'] as const).map((title) => ({ ...shape, title }))))(
  '$title retains the same top-right Copy control for $name', async ({ title, storage, expected }) => {
    await show([{ ...base, semanticType: title === 'Input' ? 'tool.input' : 'tool.output', storage }], title);
    expect(copyButton(title.toLowerCase()).closest('header')).not.toBeNull();
    expect(host.querySelectorAll('button[aria-label^="Copy "]')).toHaveLength(1);
    await clickCopy(title.toLowerCase());
    expect(writeText).toHaveBeenCalledExactlyOnceWith(expected);
    expect(read).not.toHaveBeenCalled();
  },
);

test('saved output keeps Copy while its preview is loading or unavailable', async () => {
  const pending = deferred<HarnessArtifactRange>();
  read.mockReturnValueOnce(pending.promise);
  await show([artifact()]);
  expect(copyButton().closest('header')).not.toBeNull();
  await act(async () => pending.resolve(range('preview')));
  read.mockRejectedValueOnce(new Error('Preview unavailable'));
  await show([artifact('missing')]);
  expect(copyButton().closest('header')).not.toBeNull();
});

test('paired preview/full output copies full UTF-8 exactly once across range boundaries', async () => {
  const text = 'x'.repeat(65535) + '😀' + '\nlast line\n';
  const full = { ...artifact(), id: 'full', blockKey: 'output.full', ordinal: 10000 };
  const preview = { ...inline('DO NOT COPY PREVIEW'), id: 'preview', blockKey: 'output',
    semanticType: 'tool.output.preview' };
  await show([preview, full]);
  read.mockClear();
  read.mockImplementation(async (id, offset, length) => range(text, id, offset, length));
  await clickCopy();
  expect(read.mock.calls).toEqual([['saved', 0, 65536], ['saved', 65536, 65536]]);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
});

test('genuine multipart output copies original parts in order without its stored preview', async () => {
  const full = { ...artifact('middle'), id: 'full', blockKey: 'output.full', ordinal: 10000 };
  const preview = { ...inline('PREVIEW ONLY'), id: 'preview', blockKey: 'output',
    semanticType: 'tool.output.preview', ordinal: 1 };
  await show([inline('prefix\n', 'first'), preview, inline('\nsuffix', 'last'), full]);
  read.mockClear();
  read.mockImplementation(async (id, offset, length) => range('complete middle', id, offset, length));
  await clickCopy();
  expect(writeText).toHaveBeenCalledExactlyOnceWith('prefix\n\n\ncomplete middle\n\n\nsuffix');
  expect(read.mock.calls).toEqual([['middle', 0, 65536]]);
});

test.each(['Input', 'Output'] as const)('%s copy failure dispatches error toast without inline alert and retries from zero', async (title) => {
  const text = 'a'.repeat(65536) + 'complete';
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.uniqueID));
  await show([artifact()], title);
  read.mockClear();
  read.mockResolvedValueOnce(range(text)).mockRejectedValueOnce(new Error('Cannot read saved output'));
  await clickCopy(title.toLowerCase());
  expect(writeText).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(copyButton(title.toLowerCase()).textContent).toBe('Copy');
  expect(toasts).toEqual(['clipboard:copy']);
  off();
  read.mockClear();
  read.mockImplementation(async (id, offset, length) => range(text, id, offset, length));
  await clickCopy(title.toLowerCase());
  expect(read.mock.calls[0]).toEqual(['saved', 0, 65536]);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(copyButton(title.toLowerCase()).textContent).toBe('Copied');
});

test('rapid repeated clicks issue one complete-content read and one clipboard write', async () => {
  await show([artifact()]);
  read.mockClear();
  const pending = deferred<HarnessArtifactRange>();
  read.mockReturnValueOnce(pending.promise);
  await act(async () => { const button = copyButton(); button.click(); button.click(); });
  expect(read).toHaveBeenCalledTimes(1);
  expect(writeText).not.toHaveBeenCalled();
  await act(async () => pending.resolve(range('complete')));
  expect(writeText).toHaveBeenCalledExactlyOnceWith('complete');
});

test.each(['unmount', 'replace sources'] as const)('stale copy after %s never writes clipboard', async (change) => {
  await show([artifact()]);
  read.mockClear();
  const pending = deferred<HarnessArtifactRange>();
  read.mockReturnValueOnce(pending.promise);
  await clickCopy();
  if (change === 'unmount') {
    await act(async () => root.unmount()); mounted = false;
  } else {
    await show([inline('replacement')]);
  }
  await act(async () => pending.resolve(range('stale full result')));
  expect(writeText).not.toHaveBeenCalled();
  if (change === 'replace sources') {
    await clickCopy();
    expect(writeText).toHaveBeenCalledExactlyOnceWith('replacement');
  }
});

test('a storage preview alone keeps Copy visible but waits for its canonical full result', async () => {
  const preview = { ...inline('prefix only\n\n[100 bytes omitted. Full output: file]\n\ntail'),
    id: 'preview', blockKey: 'output', semanticType: 'tool.output.preview' };
  await show([preview]);
  expect(copyButton().disabled).toBe(true);
  expect(host.textContent).toContain('Complete content is not available yet.');
  await clickCopy();
  expect(writeText).not.toHaveBeenCalled();
  await show([preview, { ...artifact(), id: 'full', blockKey: 'output.full' }]);
  expect(copyButton().disabled).toBe(false);
  await clickCopy();
  expect(writeText).toHaveBeenCalledExactlyOnceWith('preview text');
});
