import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { EMPTY_SESSIONS } from '../../../../orchestration/model/sessions.js';
import { useThreadSessions } from '../../../../navigation/public.js';
import { applyDeltaFragments, visibleDeltaTails, type TurnDeltaTail } from '../stream.js';

const sidebarMocks = vi.hoisted(() => ({
  orchestrationThreadSessions: vi.fn(),
  onHarnessEvent: vi.fn(),
  on: vi.fn(),
}));

vi.mock('../../../../orchestration/api/sessions.js', () => ({
  orchestrationThreadSessions: (...args: unknown[]) => sidebarMocks.orchestrationThreadSessions(...args),
}));
vi.mock('../../../../../platform/tauri/events.js', () => ({
  on: (...args: unknown[]) => sidebarMocks.on(...args),
}));
vi.mock('../../../../../platform/tauri/harness/events.js', () => ({
  onHarnessEvent: (...args: unknown[]) => sidebarMocks.onHarnessEvent(...args),
}));

function makeLedgerHistory(count: number): HarnessLedgerItem[] {
  const items: HarnessLedgerItem[] = [];
  for (let i = 1; i <= count; i++) {
    const isReasoning = i % 2 === 0;
    const thought = `Saved thought ${i}`;
    items.push({
      id: `item-${i}`, sequence: i, source: 'harness',
      kind: isReasoning ? 'activity' : 'assistant_message',
      turnId: `turn-${Math.ceil(i / 2)}`, parentItemId: null,
      textContent: isReasoning ? null : `Historical answer ${i}`,
      payloadJson: JSON.stringify(
        isReasoning
          ? { kind: 'item_upsert', itemId: `saved-reason-${i}`, semanticType: 'assistant.reasoning' }
          : { itemId: `saved-msg-${i}` },
      ),
      contentSha256: null, createdAt: i, contentBlocksTruncated: false,
      contentBlocks: isReasoning ? [{
        id: 'block-reasoning', blockKey: 'reasoning', ordinal: 0, contentModelVersion: 1,
        semanticType: 'assistant.reasoning', relation: null, label: null, mediaType: 'text/plain',
        revision: 1, storage: { kind: 'inline_text', text: thought }, metadata: null, complete: true,
        contentSha256: null, byteCount: thought.length,
      }] : [],
    });
  }
  return items;
}

describe('visibleDeltaTails WeakMap memoization', () => {
  it('parses historical ledger payloads at most once across 60fps streaming frames', () => {
    const history = makeLedgerHistory(200);
    const parseSpy = vi.spyOn(JSON, 'parse');

    let tails: TurnDeltaTail[] = [];
    for (let frame = 0; frame < 60; frame++) {
      tails = applyDeltaFragments(
        tails,
        'conv-1',
        [
          { execTurnId: 'turn-live', itemId: 'live-reason', reasoning: true, text: 't' },
          { execTurnId: 'turn-live', itemId: 'live-msg', text: 'a' },
        ],
        () => 200,
      );
      const visible = visibleDeltaTails(tails, history, 'conv-1');
      expect(visible).toHaveLength(2);
      if (frame === 0) {
        expect(parseSpy).toHaveBeenCalledTimes(200);
      }
    }
    expect(parseSpy).toHaveBeenCalledTimes(200);

    const nextHistory: HarnessLedgerItem[] = [
      ...history,
      {
        id: 'item-201', sequence: 201, source: 'harness', kind: 'assistant_message',
        turnId: 'turn-live', parentItemId: null, textContent: 'Settled answer',
        payloadJson: JSON.stringify({ itemId: 'live-msg' }), contentSha256: null,
        createdAt: 201, contentBlocks: [], contentBlocksTruncated: false,
      },
    ];
    const settledVisible = visibleDeltaTails(tails, nextHistory, 'conv-1');
    expect(settledVisible).toEqual([]);
    expect(parseSpy).toHaveBeenCalledTimes(201);
    parseSpy.mockRestore();
  });
});

describe('useThreadSessions transient delta filtering', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    sidebarMocks.orchestrationThreadSessions.mockReset().mockResolvedValue(EMPTY_SESSIONS);
    sidebarMocks.on.mockReset().mockResolvedValue(() => undefined);
    sidebarMocks.onHarnessEvent.mockReset().mockResolvedValue(() => undefined);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it('ignores 60Hz message_delta and reasoning_delta events while refreshing on turn events', async () => {
    function SidebarProbe(): React.JSX.Element {
      useThreadSessions('wt-main');
      return createElement('span');
    }

    await act(async () => {
      root.render(createElement(SidebarProbe));
      await Promise.resolve();
    });
    expect(sidebarMocks.orchestrationThreadSessions).toHaveBeenCalledTimes(1);
    const listener = sidebarMocks.onHarnessEvent.mock.calls[0]?.[0] as ((event: unknown) => void) | undefined;
    expect(listener).toBeTypeOf('function');

    await act(async () => {
      for (let i = 0; i < 60; i++) {
        listener?.({ sessionId: 'conv-1', event: { kind: i % 2 === 0 ? 'message_delta' : 'reasoning_delta', itemId: 'm1', text: 'x' } });
      }
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(sidebarMocks.orchestrationThreadSessions).toHaveBeenCalledTimes(1);

    await act(async () => {
      listener?.({ sessionId: 'conv-1', event: { kind: 'turn', nativeTurnId: 'nt-1', status: 'started' } });
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(sidebarMocks.orchestrationThreadSessions).toHaveBeenCalledTimes(2);
  });
});
