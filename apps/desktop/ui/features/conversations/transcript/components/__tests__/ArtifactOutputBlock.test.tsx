import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { ArtifactOutputBlock } from '../ArtifactOutputBlock.js';

const mocks = vi.hoisted(() => ({
  openHarnessArtifactLocal: vi.fn(),
  readHarnessArtifactRange: vi.fn(),
  saveHarnessArtifactCopy: vi.fn(),
}));

vi.mock('../../../../../platform/tauri/harness/artifacts.js', () => ({
  openHarnessArtifactLocal: mocks.openHarnessArtifactLocal,
  readHarnessArtifactRange: mocks.readHarnessArtifactRange,
  saveHarnessArtifactCopy: mocks.saveHarnessArtifactCopy,
}));

let host: HTMLDivElement;
let root: Root;
let writeText: ReturnType<typeof vi.fn>;
let originalClipboard: PropertyDescriptor | undefined;
let originalConfirm: PropertyDescriptor | undefined;

function button(label: string): HTMLButtonElement {
  const control = [...host.querySelectorAll('button')].find((candidate) => candidate.textContent === label);
  expect(control, `${label} control is available by its visible accessible name`).toBeDefined();
  return control!;
}

async function click(label: string): Promise<void> {
  await act(async () => {
    button(label).click();
    await Promise.resolve();
  });
}

async function render(props: Partial<React.ComponentProps<typeof ArtifactOutputBlock>> = {}): Promise<void> {
  await act(async () => root.render(
    <ArtifactOutputBlock
      artifactId="artifact_1"
      label="Transcript"
      mediaType="text/plain"
      byteCount={8}
      complete
      {...props}
    />,
  ));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  writeText = vi.fn().mockResolvedValue(undefined);
  originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  originalConfirm = Object.getOwnPropertyDescriptor(window, 'confirm');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (originalConfirm) Object.defineProperty(window, 'confirm', originalConfirm);
  else Reflect.deleteProperty(window, 'confirm');
  vi.restoreAllMocks();
});

test('text inspection pages artifact ranges in 64 KiB bounds', async () => {
  mocks.readHarnessArtifactRange
    .mockResolvedValueOnce({ dataBase64: 'Zmlyc3Q=', offset: 0, byteCount: 5, totalBytes: 8 })
    .mockResolvedValueOnce({ dataBase64: 'bGF0', offset: 5, byteCount: 3, totalBytes: 8 });
  await render();

  await click('Inspect');
  expect(mocks.readHarnessArtifactRange).toHaveBeenCalledWith('artifact_1', 0, 64 * 1024);
  expect(host.textContent).toContain('first');
  expect(host.textContent).toContain('Bytes 0-4');

  await click('Load more');
  expect(mocks.readHarnessArtifactRange).toHaveBeenLastCalledWith('artifact_1', 5, 64 * 1024);
  expect(host.textContent).toContain('lat');
  expect(button('Previous').disabled).toBe(false);
});

test('copy keeps the 10 MiB confirmation boundary and saves through the typed client', async () => {
  const confirm = vi.fn(() => false);
  Object.defineProperty(window, 'confirm', { configurable: true, value: confirm });
  await render({ byteCount: 10 * 1024 * 1024 + 1 });

  await click('Copy');
  expect(confirm).toHaveBeenCalledWith('Copy more than 10 MiB of saved output to the clipboard?');
  expect(mocks.readHarnessArtifactRange).not.toHaveBeenCalled();
  expect(writeText).not.toHaveBeenCalled();

  mocks.saveHarnessArtifactCopy.mockResolvedValueOnce(true);
  await click('Save a copy');
  expect(mocks.saveHarnessArtifactCopy).toHaveBeenCalledWith('artifact_1', 'Transcript.txt');
  expect(host.textContent).toContain('Copy saved');
});

test('copy reads the complete bounded artifact and announces completion', async () => {
  mocks.readHarnessArtifactRange.mockResolvedValueOnce({
    dataBase64: 'Y29weQ==', offset: 0, byteCount: 4, totalBytes: 4,
  });
  await render({ byteCount: 4 });

  await click('Copy');
  expect(mocks.readHarnessArtifactRange).toHaveBeenCalledWith('artifact_1', 0, 64 * 1024);
  expect(writeText).toHaveBeenCalledWith('copy');
  expect(host.textContent).toContain('Copied');
});

test('a complete image previews at its 256 KiB bound and can be opened locally', async () => {
  mocks.readHarnessArtifactRange.mockResolvedValueOnce({
    dataBase64: 'aW1hZ2U=', offset: 0, byteCount: 5, totalBytes: 256 * 1024,
  });
  mocks.openHarnessArtifactLocal.mockResolvedValueOnce(undefined);
  await render({ mediaType: 'image/png', byteCount: 256 * 1024 });

  await click('Preview');
  expect(mocks.readHarnessArtifactRange).toHaveBeenCalledWith('artifact_1', 0, 256 * 1024);
  const preview = host.querySelector('img');
  expect(preview?.getAttribute('src')).toBe('data:image/png;base64,aW1hZ2U=');
  expect(preview?.getAttribute('alt')).toBe('Transcript');

  await click('Open');
  expect(mocks.openHarnessArtifactLocal).toHaveBeenCalledWith('artifact_1');
});

test('failed range reads surface toast and render zero inline alert', async () => {
  mocks.readHarnessArtifactRange.mockRejectedValueOnce(new Error('unavailable'));
  await render();

  await click('Inspect');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast] [role="alert"]')?.textContent).toContain('Could not load this saved output.');
});
