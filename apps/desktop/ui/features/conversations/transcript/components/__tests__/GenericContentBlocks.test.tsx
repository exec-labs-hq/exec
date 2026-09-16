import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { GenericContentBlocks } from '../GenericContentBlocks.js';

const mocks = vi.hoisted(() => ({ getHarnessItemContentBlocks: vi.fn() }));

vi.mock('../../../../../platform/tauri/harness/snapshots.js', () => ({
  getHarnessItemContentBlocks: mocks.getHarnessItemContentBlocks,
}));

let host: HTMLDivElement;
let root: Root;

const block = (overrides: Partial<HarnessContentBlock> = {}): HarnessContentBlock => ({
  id: 'block_1',
  blockKey: 'vendor.output',
  ordinal: 4,
  contentModelVersion: 1,
  semanticType: 'vendor.output',
  relation: null,
  label: 'Saved output',
  mediaType: 'text/plain',
  revision: 1,
  storage: { kind: 'inline_text', text: 'Initial output' },
  metadata: null,
  complete: true,
  contentSha256: null,
  byteCount: 14,
  ...overrides,
});

const item = (overrides: Partial<HarnessLedgerItem> = {}): HarnessLedgerItem => ({
  id: 'item_1',
  sequence: 1,
  kind: 'assistant_message',
  source: 'harness',
  turnId: null,
  parentItemId: null,
  textContent: null,
  payloadJson: null,
  contentSha256: null,
  createdAt: 1,
  contentBlocks: [block()],
  contentBlocksTruncated: true,
  ...overrides,
});

function ArtifactBlock({ artifactId }: { artifactId: string }): React.JSX.Element {
  return <p>{`Saved artifact ${artifactId}`}</p>;
}

async function render(value: HarnessLedgerItem): Promise<void> {
  await act(async () => root.render(<GenericContentBlocks item={value} ArtifactBlock={ArtifactBlock} />));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('pages from the final content client after the final saved ordinal and renders artifacts through its owner', async () => {
  mocks.getHarnessItemContentBlocks.mockResolvedValueOnce({
    blocks: [block({
      id: 'block_2',
      ordinal: 5,
      storage: { kind: 'artifact', artifactId: 'artifact_2' },
    })],
    hasMore: false,
  });
  await render(item());

  const loadMore = host.querySelector('button');
  expect(loadMore?.textContent).toContain('Load more saved content');
  await act(async () => {
    loadMore?.click();
    await Promise.resolve();
  });

  expect(mocks.getHarnessItemContentBlocks).toHaveBeenCalledWith('item_1', 4);
  expect(host.textContent).toContain('Saved artifact artifact_2');
  expect(host.textContent).not.toContain('Load more saved content');
});

test('a failed content page is announced and cleared when the ledger item changes', async () => {
  mocks.getHarnessItemContentBlocks.mockRejectedValueOnce(new Error('not available'));
  await render(item({ contentBlocks: [], contentBlocksTruncated: true }));

  const loadMore = host.querySelector('button');
  expect(loadMore?.textContent).toContain('Load more saved content');
  await act(async () => {
    loadMore?.click();
    await Promise.resolve();
  });
  expect(host.textContent).toContain('Additional saved content could not be loaded.');

  await render(item({
    id: 'item_2',
    contentBlocks: [block({ storage: { kind: 'inline_text', text: 'Replacement output' } })],
    contentBlocksTruncated: false,
  }));
  expect(host.textContent).toContain('Replacement output');
  expect(host.textContent).not.toContain('Additional saved content could not be loaded.');
});
