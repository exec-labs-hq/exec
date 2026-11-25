import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { onToastDispatchedForTest } from '../../../../../components/toast.js';
import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { useTranscriptActions, type TranscriptOutput } from '../useTranscriptActions.js';

const mocks = vi.hoisted(() => ({
  getHarnessItemArtifacts: vi.fn(),
  readWorkspaceFile: vi.fn(),
  respondToHarnessRequest: vi.fn(),
}));

vi.mock('../../../../../platform/tauri/harness/artifacts.js', () => ({
  getHarnessItemArtifacts: mocks.getHarnessItemArtifacts,
}));
vi.mock('../../../../../platform/tauri/harness/sessions.js', () => ({
  respondToHarnessRequest: mocks.respondToHarnessRequest,
}));
vi.mock('../../../../../platform/tauri/files/content.js', () => ({
  readWorkspaceFile: mocks.readWorkspaceFile,
}));

let host: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useTranscriptActions> | null = null;
let outputs: TranscriptOutput[];
let notifications: string[];
let sessionState: {
  incompleteTurns: Set<string>;
  persistenceFault: boolean;
  error: string | null;
  state: string;
};

const contentBlock = (overrides: Partial<HarnessContentBlock> = {}): HarnessContentBlock => ({
  id: 'block_1',
  blockKey: 'saved.output',
  ordinal: 0,
  contentModelVersion: 1,
  semanticType: 'tool.output',
  relation: null,
  label: 'Saved output',
  mediaType: 'text/plain',
  revision: 1,
  storage: { kind: 'inline_text', text: 'fallback text' },
  metadata: null,
  complete: true,
  contentSha256: null,
  byteCount: 13,
  ...overrides,
});

const item = (contentBlocks: HarnessContentBlock[] = []): HarnessLedgerItem => ({
  id: 'item_1',
  sequence: 1,
  source: 'user',
  kind: 'user_message',
  turnId: null,
  parentItemId: null,
  textContent: 'Attached 1 file',
  payloadJson: null,
  contentSha256: null,
  createdAt: 1,
  contentBlocks,
  contentBlocksTruncated: false,
});

function Probe({
  conversationId = 'conversation_1',
  onReconnect,
}: {
  conversationId?: string;
  onReconnect?: () => Promise<void>;
}): React.JSX.Element {
  const [incompleteTurns, setIncompleteTurns] = useState<Set<string>>(() => new Set(['turn_1']));
  const [persistenceFault, setPersistenceFault] = useState(true);
  const [error, setError] = useState<string | null>('Previous failure');
  const [state, setState] = useState('failed');
  sessionState = { incompleteTurns, persistenceFault, error, state };
  current = useTranscriptActions({
    conversationId,
    onOpenOutput: (output) => { outputs.push(output); },
    onReconnect,
    setIncompleteTurns,
    clearPersistenceFault: () => setPersistenceFault(false),
    setError,
    setState,
    notifyStateChange: (nextState) => { notifications.push(nextState); },
  });
  return <span />;
}

async function render(props: React.ComponentProps<typeof Probe> = {}): Promise<void> {
  await act(async () => {
    root.render(<Probe {...props} />);
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  outputs = [];
  notifications = [];
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('keeps attachment identity by item and pasted-text position before falling back to that item only', async () => {
  await render();
  mocks.getHarnessItemArtifacts.mockResolvedValueOnce([
    { artifactId: 'artifact_1', byteCount: 1, mediaType: 'text/plain', storagePath: '/one' },
    { artifactId: 'artifact_2', byteCount: 2, mediaType: 'image/png', storagePath: '/two' },
  ]);
  await act(async () => current?.openAttachment(item(), [
    { name: 'path.ts', path: '/repo/path.ts', isPastedText: false },
    { name: 'Pasted text.txt', isPastedText: true },
    { name: 'Pasted text.txt', isPastedText: true },
  ], 2));
  expect(mocks.getHarnessItemArtifacts).toHaveBeenCalledWith('item_1');
  expect(outputs).toEqual([{
    blockId: 'attachment-item_1-2',
    title: 'Pasted text.txt',
    body: null,
    artifactId: 'artifact_2',
    mediaType: 'image/png',
    byteCount: 2,
  }]);

  mocks.readWorkspaceFile.mockRejectedValueOnce(new Error('not available'));
  await act(async () => current?.openAttachment(
    item([contentBlock({ storage: { kind: 'inline_text', text: 'fallback text' } })]),
    [{ name: 'path.ts', path: '/repo/path.ts', isPastedText: false }],
    0,
  ));
  expect(outputs.at(-1)).toEqual({
    blockId: 'attachment-item_1-0',
    title: 'path.ts',
    body: 'fallback text',
    artifactId: null,
    mediaType: 'text/plain',
    byteCount: 13,
  });

  const beforeFailureCount = outputs.length;
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.uniqueID));
  mocks.readWorkspaceFile.mockRejectedValueOnce(new Error('not available'));
  await act(async () => current?.openAttachment(
    item([]),
    [{ name: 'missing.ts', path: '/repo/missing.ts', isPastedText: false }],
    0,
  ));
  off();
  expect(outputs).toHaveLength(beforeFailureCount);
  expect(toasts).toEqual(['transcript:attachment']);
});

test('records one successful decision response and retains the existing failure and reconnect recovery semantics', async () => {
  const reconnect = vi.fn().mockResolvedValue(undefined);
  await render({ onReconnect: reconnect });
  mocks.respondToHarnessRequest.mockResolvedValueOnce({ op: 'acknowledged' });

  await act(async () => current?.respond('request_1', { answer: 'yes' }));
  expect(mocks.respondToHarnessRequest).toHaveBeenCalledWith('conversation_1', 'request_1', { answer: 'yes' });
  expect(current?.answeredRequests.has('request_1')).toBe(true);

  mocks.respondToHarnessRequest.mockRejectedValueOnce(new Error('offline'));
  await act(async () => current?.respond('request_2', { answer: 'no' }));
  expect(current?.answeredRequests.has('request_2')).toBe(false);
  expect(current?.decisionError).toBe('Could not send your response. Try again.');

  await act(async () => current?.reconnect());
  expect(reconnect).toHaveBeenCalledTimes(1);
  expect(sessionState).toEqual({
    incompleteTurns: new Set(),
    persistenceFault: false,
    error: null,
    state: 'ready',
  });
  expect(notifications).toEqual(['ready']);
});
