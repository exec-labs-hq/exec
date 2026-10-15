import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { OutputContentPart } from '../../../../../entities/workspace-tab/model/output-content.js';
import { readOutputContent } from '../../api/read-output-content.js';
import { useOutputCopy } from '../useOutputCopy.js';

vi.mock('../../api/read-output-content.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../api/read-output-content.js')>(), readOutputContent: vi.fn(),
}));
const read = vi.mocked(readOutputContent);
const write = vi.fn<(items: readonly TestClipboardItem[]) => Promise<void>>();
const writeText = vi.fn<(text: string) => Promise<void>>();
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const itemDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
const originalActEnvironment = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');

class TestClipboardItem {
  constructor(readonly data: Record<string, Promise<Blob> | Blob>) {}
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const original: readonly OutputContentPart[] = [{ body: null, artifactId: 'saved-result' }];
let host: HTMLDivElement;
let root: Root;
let mounted: boolean;
let current: ReturnType<typeof useOutputCopy>;
function Probe({ sources }: { sources: readonly OutputContentPart[] }) {
  current = useOutputCopy(sources);
  return <button onClick={() => void current.copy()}>{current.state}</button>;
}
const show = async (sources = original) => {
  await act(async () => root.render(<Probe sources={sources} />));
};
const click = async () => { await act(async () => host.querySelector('button')!.click()); };
const itemContent = () => Promise.resolve(write.mock.calls[0]![0][0]!.data['text/plain']!);
const unmount = async () => { await act(async () => root.unmount()); mounted = false; };
function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write, writeText } });
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: TestClipboardItem });
  read.mockReset(); read.mockResolvedValue('complete result');
  write.mockReset();
  write.mockImplementation(async (items) => { await items[0]!.data['text/plain']; });
  writeText.mockReset(); writeText.mockResolvedValue();
  host = document.createElement('div'); document.body.append(host);
  root = createRoot(host); mounted = true;
});
afterEach(async () => {
  if (mounted) await unmount();
  host.remove(); vi.useRealTimers();
  if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (itemDescriptor) Object.defineProperty(globalThis, 'ClipboardItem', itemDescriptor);
  else Reflect.deleteProperty(globalThis, 'ClipboardItem');
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', originalActEnvironment);
});

test('starts promised clipboard write during the gesture before full content resolves', async () => {
  const pending = deferred<string>(); read.mockReturnValue(pending.promise);
  await show();
  await act(async () => {
    host.querySelector('button')!.click();
    expect(write).toHaveBeenCalledTimes(1);
  });
  expect(current.state).toBe('copying');
  expect(writeText).not.toHaveBeenCalled();
  expect(read.mock.calls[0]![0]).toBe(original);
  expect(read.mock.calls[0]![1]).toBeInstanceOf(AbortSignal);
  expect(write.mock.calls[0]![0][0]).toBeInstanceOf(TestClipboardItem);
  let settled = false;
  void itemContent().then(() => { settled = true; });
  await act(async () => { await Promise.resolve(); });
  expect(settled).toBe(false);
  await act(async () => pending.resolve('full output\n😀\n'));
  expect(await blobText(await itemContent())).toBe('full output\n😀\n');
  expect(current.state).toBe('copied');
  expect(current.error).toBeNull();
});

test.each(['unmount', 'source change'] as const)('%s aborts pending content and never supplies stale clipboard data', async (change) => {
  const pending = deferred<string>(); read.mockReturnValueOnce(pending.promise);
  await show(); await click();
  const signal = read.mock.calls[0]![1];
  const rejected = itemContent().then(() => null, (error: unknown) => error);
  if (change === 'unmount') await unmount();
  else await show([{ body: 'replacement', artifactId: null }]);
  expect(signal.aborted).toBe(true);
  await act(async () => pending.resolve('STALE CONTENT'));
  expect(await rejected).not.toBeNull();
  expect(writeText).not.toHaveBeenCalled();
  if (change === 'source change') {
    expect(current.state).toBe('idle');
    expect(current.error).toBeNull();
    await click();
    expect(write).toHaveBeenCalledTimes(2);
    expect(current.state).toBe('copied');
  }
});

test('guards rapid double clicks until the complete write settles', async () => {
  const pending = deferred<string>(); read.mockReturnValue(pending.promise);
  await show();
  await act(async () => {
    host.querySelector('button')!.click(); host.querySelector('button')!.click();
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve('result'));
  expect(current.state).toBe('copied');
});

test('failed reads reject promised content, report an error, and permit retry', async () => {
  read.mockRejectedValueOnce(new Error('Saved output could not be read'));
  await show(); await click();
  expect(current.state).toBe('idle');
  expect(current.error).toBeTruthy();
  expect(writeText).not.toHaveBeenCalled();
  await click();
  expect(read).toHaveBeenCalledTimes(2);
  expect(current.state).toBe('copied');
  expect(current.error).toBeNull();
});

test('clipboard permission denial reports an error without announcing success', async () => {
  write.mockRejectedValueOnce(new DOMException('Clipboard permission denied', 'NotAllowedError'));
  await show(); await click();
  expect(current.state).toBe('idle');
  expect(current.error).toBeTruthy();
  expect(writeText).not.toHaveBeenCalled();
});

test.each(['ClipboardItem', 'write'] as const)('falls back to complete writeText when %s is unavailable', async (missing) => {
  if (missing === 'ClipboardItem') {
    Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: undefined });
  } else {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  }
  const pending = deferred<string>(); read.mockReturnValue(pending.promise);
  await show(); await click();
  expect(writeText).not.toHaveBeenCalled();
  await act(async () => pending.resolve('complete fallback output'));
  expect(writeText).toHaveBeenCalledExactlyOnceWith('complete fallback output');
  expect(write).not.toHaveBeenCalled();
  expect(current.state).toBe('copied');
});

test('success resets its announcement and unmount cancels the pending reset timer', async () => {
  vi.useFakeTimers();
  await show(); await click();
  expect(current.state).toBe('copied');
  await act(async () => vi.runAllTimers());
  expect(current.state).toBe('idle');
  await click();
  expect(current.state).toBe('copied');
  await unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test.each(['write', 'writeText'] as const)('a stalled clipboard %s cannot leave Copying active after its deadline', async (method) => {
  vi.useFakeTimers();
  const pending = deferred<void>();
  if (method === 'write') write.mockReturnValue(pending.promise);
  else {
    Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: undefined });
    writeText.mockReturnValue(pending.promise);
  }
  await show(); await click();
  expect(current.state).toBe('copying');
  await act(async () => vi.advanceTimersByTime(30_000));
  expect(current.state).toBe('idle');
  expect(current.error).toMatch(/too long|again/i);
  await act(async () => pending.resolve());
  expect(current.state).toBe('idle');
});
