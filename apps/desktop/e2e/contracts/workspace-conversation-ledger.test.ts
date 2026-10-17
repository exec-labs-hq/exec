import { describe, expect, it } from 'vitest';
import { scheduleAssistantStream } from '../host/workspace-assistant-stream.js';
import {
  beginTurn, newConversation, openWindow, recordHarnessEvent, snapshotWindow, type Conversation,
} from '../host/workspace-conversation-ledger.js';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';

function longConversation(count: number): Conversation {
  const conv = newConversation('c', 'wt', 'Long', 1000, false);
  for (let i = 0; i < count; i += 1) beginTurn(conv, `prompt ${i}`, 1000);
  return conv;
}

describe('workspace conversation ledger', () => {
  it('records the prompt without any assistant answer until message_completed', () => {
    const conv = newConversation('c', 'wt', 'T', 1000, true);
    const { turnId } = beginTurn(conv, 'hello', 1000);
    expect(conv.items.at(-1)).toMatchObject({ kind: 'user_message', textContent: 'hello' });
    expect(conv.turns.at(-1)).toMatchObject({ lifecycleState: 'running', terminalState: null });

    recordHarnessEvent(conv, { sequence: 9, execTurnId: turnId, event: { kind: 'message_completed', itemId: 'a1', text: 'hi' } }, 1000);
    recordHarnessEvent(conv, { execTurnId: turnId, event: { kind: 'turn', status: 'completed' } }, 1000);
    expect(conv.items.at(-1)).toMatchObject({ kind: 'assistant_message', textContent: 'hi', payloadJson: '{"itemId":"a1"}' });
    expect(conv.turns.at(-1)).toMatchObject({ lifecycleState: 'completed', terminalState: 'completed' });
  });

  it('streams deltas strictly before the completed message and turn', async () => {
    const tasks: Array<{ delay: number; task: () => Promise<unknown> }> = [];
    const kinds: string[] = [];
    const host = {
      scheduleTask: (delay: number, task: () => Promise<unknown>) => { tasks.push({ delay, task }); },
      emit: async (_event: string, payload: { event: { kind: string; status?: string } }) => {
        kinds.push(`${payload.event.kind}${payload.event.status ? `:${payload.event.status}` : ''}`);
      },
    } as unknown as PlaywrightTauriHost;
    const conv = newConversation('c', 'wt', 'T', 1000, false);
    const { turnId } = beginTurn(conv, 'q', 1000);
    scheduleAssistantStream(host, conv, turnId, 'q');
    for (const { task } of [...tasks].sort((a, b) => a.delay - b.delay)) await task();
    expect(kinds).toEqual(['turn:started', 'message_delta', 'message_delta', 'message_completed', 'turn:completed']);
  });

  it('open returns the latest 1000 items', () => {
    const open = openWindow(longConversation(1200));
    expect(open.items).toHaveLength(1000);
    expect(open.items.at(-1)?.sequence).toBe(1200);
    expect(open.items[0]?.sequence).toBe(201);
  });

  it('open returns only the latest 1000 of 2400 items and the first page is forward from zero', () => {
    const conv = longConversation(2400);
    const open = openWindow(conv);
    expect(open.items).toHaveLength(1000);
    expect(open.items[0]?.sequence).toBe(1401);
    expect(snapshotWindow(conv, { before_sequence: null }).items[0]?.sequence).toBe(1);
  });

  it('pages through the shared native-paging helper', () => {
    const conv = longConversation(900);
    expect(snapshotWindow(conv, { before_sequence: 800, limit: 9999 }).items).toHaveLength(500);
    expect(snapshotWindow(conv, { before_sequence: 800, limit: 3 }).items.map((item) => item.sequence)).toEqual([797, 798, 799]);
    expect(snapshotWindow(conv, { after_sequence: 897 }).items.map((item) => item.sequence)).toEqual([898, 899, 900]);
    expect(() => snapshotWindow(conv, { after_sequence: 1, before_sequence: 5 })).toThrowError();
  });
});
