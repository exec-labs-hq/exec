import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HarnessConversationSnapshot } from '../../../../../entities/harness/model/conversation.js';
import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../../../entities/harness/model/ledger.js';
import { HarnessThreadView } from '../HarnessThreadView.js';

const mocks = vi.hoisted(() => ({ snapshot: vi.fn(), page: vi.fn(), event: vi.fn(), failure: vi.fn(), resync: vi.fn() }));
vi.mock('../../../../../platform/tauri/harness/events.js', () => ({
  onHarnessEvent: mocks.event, onHarnessPersistenceFailure: mocks.failure, onHarnessResynchronise: mocks.resync,
}));
vi.mock('../../../../../platform/tauri/harness/snapshots.js', () => ({
  getHarnessConversationSnapshot: mocks.snapshot, getHarnessConversationPageBefore: mocks.page,
  getHarnessItemContentBlocks: vi.fn(),
}));
vi.mock('../../hooks/useCompletionSummary.js', () => ({ useCompletionSummary: () => ({ completionSummary: null, latestCompletedTurn: null }) }));
vi.mock('../../hooks/useTaskMarkers.js', () => ({ useTaskMarkers: () => ({ leadingMarkers: [], markersAfterEntry: new Map() }) }));
vi.mock('../../hooks/useTranscriptLiveTail.js', () => ({ useTranscriptLiveTail: () => ({
  scrollRef: { current: null }, isAtLatest: true, onScroll: vi.fn(), scrollToBottom: vi.fn(), markAtLatest: vi.fn(),
}) }));
vi.mock('../../hooks/useTranscriptActions.js', () => ({ useTranscriptActions: () => ({
  answeredRequests: new Set(), openAttachment: vi.fn(), respond: vi.fn(), reconnect: vi.fn(), reconnecting: false, decisionError: null,
}) }));

const turn = (id: string, ordinal: number, terminalState: 'failed' | 'completed'): HarnessLedgerTurn => ({
  id, userItemId: `user:${id}`, ordinal, lifecycleState: 'settled', terminalState,
  terminalAssistantContract: 'required', outputDisposition: 'present', integrityState: null, integrityCode: null,
  integrityCategory: terminalState === 'failed' ? 'event_persistence' : null,
  integrityEventId: null, integrityDetail: null, settledAt: 1791478549, completedAt: 1791478549,
});
const old = turn('old-failed', 2, 'failed');
const fresh = turn('new-completed', 3, 'completed');
const item = (entry: HarnessLedgerTurn, kind: 'user_message' | 'assistant_message', sequence: number): HarnessLedgerItem => ({
  id: `${kind === 'user_message' ? 'user' : 'assistant'}:${entry.id}`, sequence,
  source: kind === 'user_message' ? 'user' : 'harness', kind, turnId: entry.id, parentItemId: null,
  textContent: kind === 'user_message' ? `Request ${entry.id}` : `Saved ${entry.id}`,
  payloadJson: null, contentSha256: null, createdAt: 1791478534, contentBlocks: [], contentBlocksTruncated: false,
});
function snapshot(turns: HarnessLedgerTurn[]): HarnessConversationSnapshot {
  const items = turns.flatMap((entry, index) => [item(entry, 'user_message', index * 2 + 1), item(entry, 'assistant_message', index * 2 + 2)]);
  return { binding: { id: 'qa', threadId: 'thread', title: 'QA', harnessId: 'codex', nativeSessionId: 'native',
    selectedModelId: null, adapterVersion: '1', state: 'idle', lastSequence: items.length, createdAt: 1, updatedAt: 1 },
  items, turns, tasks: [] };
}
let host: HTMLDivElement;
let root: Root;
let current: HarnessConversationSnapshot;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  current = snapshot([old]);
  mocks.snapshot.mockImplementation(async () => current);
  mocks.page.mockImplementation(async () => current);
  for (const listen of [mocks.event, mocks.failure, mocks.resync]) listen.mockResolvedValue(vi.fn());
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });
async function render() {
  await act(async () => root.render(<HarnessThreadView conversationId="qa" initialSnapshot={current} onReconnect={async () => undefined} />));
}
async function fail(scope: 'turn' | 'session' | 'global', execTurnId: string | null = old.id) {
  await act(async () => mocks.failure.mock.calls[0]?.[0]({ conversationId: 'qa', execTurnId, category: 'event_persistence', scope }));
}
async function refresh(turns: HarnessLedgerTurn[]) {
  current = snapshot(turns);
  await act(async () => mocks.resync.mock.calls[0]?.[0]('qa'));
}
const toastText = () => [...document.body.querySelectorAll('[data-exec-standalone-toast]')].map(node => node.textContent ?? '').join(' ');
const reconnect = () => [...document.body.querySelectorAll<HTMLButtonElement>('[data-exec-standalone-toast] button')]
  .find(button => button.textContent === 'Reconnect and continue');
it('connects an unavailable conversation to its owner close action', async () => {
  mocks.page.mockRejectedValueOnce({ code: 'conversation_unavailable' });
  const onClose = vi.fn();
  await act(async () => root.render(<HarnessThreadView conversationId="qa"
    initialSnapshot={current} onCloseConversation={onClose} />));
  expect(toastText()).toContain('This conversation is no longer available.');
  const close = [...host.querySelectorAll('button')].find(button => button.textContent === 'Close tab');
  expect(close).toBeDefined();
  await act(async () => close?.click());
  expect(onClose).toHaveBeenCalledOnce();
});
it('removes historical recovery below a newer completed turn while preserving both turn records', async () => {
  await render(); await fail('turn');
  expect(reconnect()).toBeDefined();
  await refresh([old, fresh]);
  expect(reconnect()).toBeUndefined();
  expect(toastText()).not.toContain('This turn did not finish.');
  expect(host.textContent).toContain('Saved old-failed');
  expect(host.textContent).toContain('Saved new-completed');
  await fail('turn'); // A delayed historical event cannot make the newest turn fail.
  expect(reconnect()).toBeUndefined();
});
it('keeps recovery for the latest affected turn, including after an older event arrives', async () => {
  current = snapshot([old, fresh]); await render(); await fail('turn', fresh.id);
  expect(reconnect()).toBeDefined();
  await fail('turn', old.id);
  expect(reconnect()).toBeDefined();
});
it.each(['session', 'global'] as const)('retains unresolved %s recovery even when newer history is healthy', async scope => {
  await render(); await fail(scope); await refresh([old, fresh]);
  expect(toastText()).toContain('Your saved history is available.');
  await fail('turn', old.id);
  expect(toastText()).toContain('Your saved history is available.');
});
it('retains a turn fault without an attributable turn ID', async () => {
  current = snapshot([old, fresh]); await render(); await fail('turn', null);
  expect(reconnect()).toBeDefined();
});
it('keeps a turn failure visible before its ledger projection arrives', async () => {
  await render(); await fail('turn', 'not-yet-projected');
  expect(reconnect()).toBeDefined();
});
