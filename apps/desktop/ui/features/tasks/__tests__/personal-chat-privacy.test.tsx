import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { HarnessLedgerItem } from '../../../entities/harness/model/ledger.js';
import { LiveTaskChat } from '../components/LiveTaskChat.js';
import { projectPersonalContent, serializePersonalContent } from '../model/personal-projection.js';

const sentinel = 'PRIVATE_TOOL_SENTINEL_43';
const source = vi.hoisted(() => vi.fn());
const copy = vi.hoisted(() => vi.fn());
const copySources = vi.hoisted(() => vi.fn());
vi.mock('../../conversations/transcript/public.js', () => ({
  HarnessThreadView: () => <div>{'PRIVATE_TOOL_SENTINEL_43'}</div>,
  useHarnessThreadView: source,
  ThreadAssistantMessage: ({ content }: { content: string }) => <div>{content}</div>,
  TranscriptViewport: ({ transcriptContent, liveTailContent }: { transcriptContent: React.ReactNode; liveTailContent: React.ReactNode }) => <div>{transcriptContent}{liveTailContent}</div>,
  useOutputCopy: (sources: unknown) => { copySources(sources); return { copy, state: 'idle', error: null }; },
}));
vi.mock('../../orchestration/public.js', () => ({ useRunForParent: () => null }));

const item = (id: string, kind: string, text: string, contentOrigin?: HarnessLedgerItem['contentOrigin']): HarnessLedgerItem => ({
  id, kind, sequence: 1, source: kind === 'user_message' ? 'user' : 'harness',
  turnId: 'turn', parentItemId: null, textContent: text, payloadJson: null, contentSha256: null,
  createdAt: 1, contentOrigin, contentBlocks: [], contentBlocksTruncated: false,
});

test('personal rendering bypasses raw transcript rows and keeps requested code and safe copy', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const visibleRoot = createRoot(host);
  source.mockReturnValue({
    items: [item('u', 'user_message', 'Show a code example.'), item('a', 'assistant_message', '```js\nconst answer = 42;\n```'),
      item('t', 'tool_result', sentinel), item('r', 'reasoning', sentinel), item('i', 'user_message', sentinel, 'system_generated')],
    visibleTails: [{ itemId: 'thinking', reasoning: true, text: sentinel }],
    actions: { reconnecting: false }, liveTail: { scrollRef: { current: null }, onScroll: vi.fn() },
    state: 'idle', error: null, initialLoading: false, pendingItems: [], turns: [], incompleteTurns: new Set(),
    retryLoad: vi.fn(), loadOlder: vi.fn(), jumpToLatest: vi.fn(), isAtLatest: true,
  });
  try {
    await act(async () => visibleRoot.render(<LiveTaskChat conversationId="personal" purpose="personal"
      worktreePath={null} bottomInset={0} onViewChanges={vi.fn()} onReviewChanges={vi.fn()}
      onReconnect={vi.fn()} onStartNewChat={vi.fn()} onStateChange={vi.fn()} />));
    expect(host.textContent).not.toContain(sentinel);
    expect(host.textContent).toContain('const answer = 42;');
    expect(host.textContent).toContain('Show a code example.');
    expect(host.querySelector('button[aria-label="Copy conversation"]')).not.toBeNull();
    expect(JSON.stringify(copySources.mock.lastCall?.[0])).not.toContain(sentinel);
    expect(JSON.stringify(copySources.mock.lastCall?.[0])).toContain('const answer = 42;');
  } finally {
    await act(async () => visibleRoot.unmount());
  }
});

test('the projection drops nested chatter, host injections and every raw block before serialization', () => {
  const requested = item('answer', 'assistant_message', '```json\n{"ok":true}\n```', 'harness_generated');
  requested.contentBlocks = [{ id: 'raw', blockKey: 'raw', ordinal: 0, contentModelVersion: 1,
    semanticType: 'tool_result', relation: null, label: sentinel, mediaType: 'text/plain', revision: 1,
    storage: { kind: 'inline_text', text: sentinel }, metadata: null, complete: true, contentSha256: null, byteCount: 20 }];
  const nested = { ...item('nested', 'assistant_message', sentinel), parentItemId: 'worker-call' };
  const host = { ...item('host', 'assistant_message', sentinel), source: 'host' as const };
  const safe = projectPersonalContent([requested, nested, host,
    item('tool', 'tool_call', sentinel), item('reason', 'reasoning', sentinel),
    item('brief', 'user_message', sentinel, 'system_generated')]);
  expect(safe).toEqual([{ kind: 'message', id: 'answer', role: 'assistant', text: requested.textContent }]);
  expect(serializePersonalContent(safe)).toBe(requested.textContent);
  expect(JSON.stringify(safe)).not.toContain(sentinel);
});
