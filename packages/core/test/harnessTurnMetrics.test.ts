import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { HarnessHost } from '../src/harness-host/host.js';
import { close, openSession, send, setup, SilentAdapter, turnEvents } from './support/harnessTurnFixture.js';

const directory = mkdtempSync(join(tmpdir(), 'exec-turn-metrics-'));
process.env.EXEC_METRICS_DIR = directory;
delete process.env.DO_NOT_TRACK;
delete process.env.EXEC_METRICS;

// Dynamic import: EXEC_METRICS_DIR must be set before metrics initializes.
const { createProcessMetrics, metrics } = await import('../src/metrics/index.js');

after(() => rmSync(directory, { recursive: true, force: true }));

function turnCounts(): Map<string, number> {
  metrics.flush();
  const spool = join(directory, 'spool');
  const counts = new Map<string, number>();
  for (const file of readdirSync(spool)) {
    for (const sample of JSON.parse(readFileSync(join(spool, file), 'utf8')).samples) {
      if (sample.n === 'exec_agent_turns_total') counts.set(sample.l.outcome, (counts.get(sample.l.outcome) ?? 0) + sample.v);
    }
  }
  return counts;
}

test('each admitted turn is counted once, by how it settled', async () => {
  createProcessMetrics('harness-host');
  const harness = setup();
  await openSession(harness);

  await send(harness, 'turn-1');
  harness.host.emit('conversation-1', 'turn-1:completed', { kind: 'turn', nativeTurnId: 'n1', status: 'completed' });
  await send(harness, 'turn-2');
  harness.host.emit('conversation-1', 'turn-2:failed', { kind: 'turn', nativeTurnId: 'n2', status: 'failed' });
  await send(harness, 'turn-3');
  await close(harness);

  const counts = turnCounts();
  assert.deepEqual([counts.get('completed'), counts.get('failed'), counts.get('interrupted')], [1, 1, 1]);
});

test('a refused durable adapter terminal records failed to match the fallback ledger settlement', async () => {
  const before = turnCounts();
  const frames: Parameters<typeof turnEvents>[0]['frames'] = [];
  let seq = 0;
  let refusedNativeCompleted = false;
  const adapter = new SilentAdapter();
  const host = new HarnessHost({
    hostVersion: 'harness-host/test',
    adapters: [adapter],
    now: () => 1_700_000_000_000,
    transport: {
      send: (frame) => { frames.push(frame); },
      sendEvent: async (_deliveryClass, _sessionId, _coalescedKey, createLine) => {
        const parsed = JSON.parse(createLine(++seq));
        if (
          !refusedNativeCompleted
          && parsed.t === 'event'
          && parsed.envelope.event.kind === 'turn'
          && parsed.envelope.event.status === 'completed'
        ) {
          refusedNativeCompleted = true;
          return false;
        }
        frames.push(parsed);
        return true;
      },
      log: () => {},
    },
  });
  const harness = { host, adapter, frames };
  await openSession(harness, 'conversation-refused');
  await send(harness, 'turn-refused', 'conversation-refused');

  await assert.rejects(() =>
    host.flowControlledEventSink().emitDurable('conversation-refused', {
      eventId: 'turn-refused:completed',
      bindingGeneration: 1,
      event: { kind: 'turn', nativeTurnId: 'n-refused', status: 'completed' },
    }),
  );

  const ledgerTurns = turnEvents(harness);
  assert.deepEqual(
    ledgerTurns.map((entry) => entry.event.status),
    ['failed'],
    'ledger received the host-synthesized failed fallback settlement',
  );

  const afterCounts = turnCounts();
  assert.equal((afterCounts.get('completed') ?? 0) - (before.get('completed') ?? 0), 0);
  assert.equal((afterCounts.get('failed') ?? 0) - (before.get('failed') ?? 0), 1);
});
