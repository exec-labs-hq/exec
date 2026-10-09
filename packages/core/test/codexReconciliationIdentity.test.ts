import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AdapterSession } from '../src/harness-host/adapter.js';
import type { CodexSession } from '../src/harness-host/packs/codex/adapter.js';
import { reconcileCodexSession } from '../src/harness-host/packs/codex/reconcile.js';
import type { HarnessEvent } from '../src/harness-host/protocol.js';

test('reopened Codex cannot assign latest historical output to an unmapped Exec turn', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'exec-codex-reconcile-identity-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'sessions'));
  writeFileSync(join(home, 'sessions', 'rollout-native-session.jsonl'), JSON.stringify({
    type: 'event_msg', payload: {
      type: 'item_completed', thread_id: 'native-session', turn_id: 'native-old-turn',
      item: {
        id: 'old-approved-command', type: 'CommandExecution',
        command: 'write-approved-plan', status: 'completed', stdout: '', exitCode: 0,
      },
    },
  }) + '\n');
  const session: AdapterSession = {
    sessionId: 'exec-conversation', bindingGeneration: 2,
    nativeSessionId: 'native-session', worktreePath: home,
    modelId: null, transcriptProtocol: 'v2',
  };
  // A reopened adapter has no process-local mapping for the unsent Exec turn.
  const bound = { ...session, turnIdMap: new Map(), activeTurnId: null } as CodexSession;
  const recovered: HarnessEvent[] = [];
  await assert.rejects(reconcileCodexSession(
    session, bound, 'exec-unsent-followup', 'host_restart', undefined,
    async (_nativeTurn, _eventId, event) => { recovered.push(event); }, home,
  ));
  assert.deepEqual(recovered, [], 'unproven turn ownership must never emit history');
});

function historyFixture(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), 'exec-codex-exact-turn-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'sessions'));
  const records = ['native-old-turn', 'native-newer-turn'].map((turnId) => ({
    type: 'event_msg', payload: {
      type: 'item_completed', thread_id: 'native-session', turn_id: turnId,
      item: { id: `${turnId}-command`, type: 'CommandExecution', command: 'true',
        status: 'completed', stdout: '', exitCode: 0 },
    },
  }));
  writeFileSync(join(home, 'sessions', 'rollout-native-session.jsonl'),
    records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  const session: AdapterSession = {
    sessionId: 'exec-conversation', bindingGeneration: 2, nativeSessionId: 'native-session',
    worktreePath: home, modelId: null, transcriptProtocol: 'v2',
  };
  const bound = { ...session, turnIdMap: new Map<string, string>(), activeTurnId: null } as CodexSession;
  const recovered: HarnessEvent[] = [];
  const emit = async (_nativeTurn: string, _eventId: string, event: HarnessEvent) => { recovered.push(event); };
  return { home, session, bound, recovered, emit };
}

test('persisted native turn restores the exact old turn after reopen', async (t) => {
  const f = historyFixture(t);
  await reconcileCodexSession(f.session, f.bound, 'exec-old', 'host_restart',
    undefined, f.emit, f.home, 'native-old-turn');
  assert.equal(f.recovered.length, 1);
  const event = f.recovered[0];
  assert.equal(event?.kind, 'item_upsert');
  if (event?.kind === 'item_upsert') {
    assert.equal(event.canonicalKey, 'turn/native-old-turn/item/native-old-turn-command');
  }
});

test('conflicting persisted and live native mappings refuse all history', async (t) => {
  const f = historyFixture(t);
  f.bound.turnIdMap.set('exec-old', 'native-old-turn');
  await assert.rejects(reconcileCodexSession(f.session, f.bound, 'exec-old', 'host_restart',
    undefined, f.emit, f.home, 'native-newer-turn'));
  assert.deepEqual(f.recovered, []);
});

test('a live native turn without an Exec correspondence cannot stand in for history', async (t) => {
  const f = historyFixture(t);
  f.bound.activeTurnId = 'native-old-turn';
  await assert.rejects(reconcileCodexSession(f.session, f.bound, 'exec-unmapped', 'missing_output',
    undefined, f.emit, f.home));
  assert.deepEqual(f.recovered, []);
});

test('a mapped native turn missing from history fails without fabricating completion', async (t) => {
  const f = historyFixture(t);
  await assert.rejects(reconcileCodexSession(f.session, f.bound, 'exec-old', 'host_restart',
    undefined, f.emit, f.home, 'native-missing-turn'));
  assert.deepEqual(f.recovered, []);
});
