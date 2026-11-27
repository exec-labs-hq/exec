import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { Aggregator } from '../src/metrics/aggregator.js';
import { MAX_BATCH_SAMPLES, METRIC_DEFINITIONS } from '../src/metrics/catalog.generated.js';
import { createMetrics, createProcessMetrics, defaultMetricsDirectory } from '../src/metrics/index.js';
import { chunk, collectionAllowed, writeSpoolFile } from '../src/metrics/spool.js';

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('Aggregator', () => {
  it('sums counters per label set and empties on drain', () => {
    const a = new Aggregator();
    a.add('exec_agent_unknown_vendor_events_total', 2, { harness: 'codex' });
    a.add('exec_agent_unknown_vendor_events_total', 1, { harness: 'codex' });
    a.add('exec_agent_unknown_vendor_events_total', 1, { harness: 'pi' });
    const samples = a.drain();
    assert.deepEqual(
      samples.map((s) => [s.l?.harness, s.v]).sort(),
      [['codex', 3], ['pi', 1]],
    );
    assert.ok(a.isEmpty);
  });

  it('refuses names, labels, kinds, and values that break the catalog, and stores nothing', () => {
    const a = new Aggregator();
    assert.equal(a.add('exec_not_real_total', 1, {}), false);
    assert.equal(a.add('exec_agent_unknown_vendor_events_total', 1, { harness: 'made_up' }), false);
    assert.equal(a.add('exec_agent_unknown_vendor_events_total', 1, {}), false);
    assert.equal(a.add('exec_agent_unknown_vendor_events_total', 1, { harness: 'codex', user: 'alice' }), false);
    assert.equal(a.add('exec_agent_unknown_vendor_events_total', -1, { harness: 'codex' }), false);
    assert.equal(a.add('exec_agent_unknown_vendor_events_total', Number.NaN, { harness: 'codex' }), false);
    assert.equal(a.observe('exec_agent_unknown_vendor_events_total', 1, { harness: 'codex' }), false, 'a counter is not a histogram');
    assert.equal(a.add('exec_agent_session_operation_duration_seconds', 1, { harness: 'codex' }), false, 'a histogram is not a counter');
    assert.equal(a.observe('exec_agent_session_operation_duration_seconds', -1, { harness: 'codex' }), false);
    assert.equal(a.refused, 9, 'each refused record is counted exactly once');
    assert.ok(a.isEmpty, 'a refused record must not leave an empty series behind');
  });

  it('silently skips a zero counter delta without creating a series or counting a refusal', () => {
    const a = new Aggregator();
    assert.equal(a.add('exec_app_ipc_timeouts_total', 0, {}), false);
    assert.equal(a.refused, 0);
    assert.equal(a.isEmpty, true);
    assert.deepEqual(a.drain(), []);
  });

  it('saturates a counter below what the API accepts', () => {
    const a = new Aggregator();
    a.add('exec_app_ipc_timeouts_total', 1_000_000, {});
    a.add('exec_app_ipc_timeouts_total', 5, {});
    assert.equal(a.drain()[0]?.v, 1_000_000);
  });

  it('puts a histogram sample in the first bucket that holds it, bounds inclusive', () => {
    const definition = METRIC_DEFINITIONS.find((d) => d.name === 'exec_agent_session_operation_duration_seconds');
    assert.ok(definition);
    const bounds = definition.buckets;
    const a = new Aggregator();
    const labels = { harness: 'codex' } as const;
    a.observe('exec_agent_session_operation_duration_seconds', 0, labels);
    a.observe('exec_agent_session_operation_duration_seconds', bounds[1] as number, labels);
    a.observe('exec_agent_session_operation_duration_seconds', (bounds.at(-1) as number) + 1, labels);
    const sample = a.drain()[0];
    assert.equal(sample?.b?.length, bounds.length + 1);
    assert.deepEqual([sample?.b?.[0], sample?.b?.[1], sample?.b?.[bounds.length]], [1, 1, 1]);
  });
});

describe('spool', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'exec-metrics-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const spoolFiles = (): string[] => (existsSync(join(directory, 'spool')) ? readdirSync(join(directory, 'spool')) : []);

  it('writes one complete file in the shape the desktop reads, and never a partial one', async () => {
    const m = createMetrics({ service: 'harness-host', directory, env: {}, flushDelayMs: 5, pid: 42 });
    m.inc('exec_agent_unknown_vendor_events_total', { harness: 'codex' });
    await wait(60);
    assert.deepEqual(spoolFiles(), ['harness-host-42-1.json']);
    const body = JSON.parse(readFileSync(join(directory, 'spool', 'harness-host-42-1.json'), 'utf8'));
    assert.deepEqual(body, { v: 1, samples: [{ n: 'exec_agent_unknown_vendor_events_total', l: { harness: 'codex' }, v: 1 }] });
  });

  it('holds no timer while idle: nothing is written until something is recorded', async () => {
    createMetrics({ service: 'idle', directory, env: {}, flushDelayMs: 5 });
    await wait(40);
    assert.deepEqual(spoolFiles(), []);
  });

  it('writes nothing once the person has opted out, even for data recorded before', async () => {
    const m = createMetrics({ service: 'optout', directory, env: {}, flushDelayMs: 40 });
    m.inc('exec_app_ipc_timeouts_total', {});
    writeFileSync(join(directory, 'disabled'), '');
    await wait(120);
    assert.deepEqual(spoolFiles(), []);
    assert.equal(collectionAllowed(directory, {}), false);
  });

  it('honors DO_NOT_TRACK and EXEC_METRICS=0 over everything', async () => {
    for (const env of [{ DO_NOT_TRACK: '1' }, { EXEC_METRICS: '0' }]) {
      const m = createMetrics({ service: 'env', directory, env, flushDelayMs: 5 });
      m.inc('exec_app_ipc_timeouts_total', {});
      m.flush();
    }
    assert.deepEqual(spoolFiles(), []);
  });

  it('flushes on demand, and an unwritable directory degrades silently', () => {
    const blocked = join(directory, 'file-not-dir');
    writeFileSync(blocked, '');
    const m = createMetrics({ service: 'blocked', directory: join(blocked, 'nested'), env: {}, flushDelayMs: 60_000 });
    m.inc('exec_app_ipc_timeouts_total', {});
    assert.doesNotThrow(() => m.flush());
    const ok = createMetrics({ service: 'ok', directory, env: {}, flushDelayMs: 60_000, pid: 1 });
    ok.inc('exec_app_ipc_timeouts_total', {});
    ok.flush();
    assert.equal(spoolFiles().length, 1);
    assert.match(spoolFiles()[0] ?? '', /^ok-1-\d+\.json$/);
  });

  it('splits >256 distinct series into 2 spool files (256 + 44) and enforces the 48 KiB UTF-8 cap', () => {
    const opDef = METRIC_DEFINITIONS.find((d) => d.name === 'exec_agent_session_operations_total');
    assert.ok(opDef);
    const harnesses = opDef.labels[0]?.values ?? [];
    const operations = opDef.labels[1]?.values ?? [];
    const outcomes = opDef.labels[2]?.values ?? [];
    const batch = createMetrics({ service: 'batch300', directory, env: {}, flushDelayMs: 60_000, pid: 55 });
    let recorded = 0;
    for (const harness of harnesses) {
      for (const operation of operations) {
        for (const outcome of outcomes) {
          if (recorded >= 300) break;
          batch.inc('exec_agent_session_operations_total', {
            harness: harness as 'codex',
            operation: operation as 'create',
            outcome: outcome as 'ready',
          });
          recorded += 1;
        }
      }
    }
    assert.equal(recorded, 300);
    batch.flush();
    const files = spoolFiles().sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    assert.equal(files.length, 2);
    const fileLengths = files.map((f) => {
      const raw = readFileSync(join(directory, 'spool', f));
      assert.ok(raw.byteLength <= 48 * 1024);
      return (JSON.parse(raw.toString('utf8')).samples as unknown[]).length;
    });
    assert.deepEqual(fileLengths, [MAX_BATCH_SAMPLES, 44]);

    const wideSample = {
      n: 'exec_agent_session_operation_duration_seconds',
      l: { harness: 'antigravity_cli', extra: 'unsupported_capability' },
      b: [1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000],
      s: 999_999_999_999,
    };
    const byBytes = chunk(Array.from({ length: 250 }, () => wideSample));
    assert.ok(byBytes.length >= 2, '250 wide samples (~55 KiB) must split under 48 KiB even below 256 samples');
    for (const part of byBytes) {
      assert.ok(part.length <= MAX_BATCH_SAMPLES);
      assert.ok(Buffer.byteLength(JSON.stringify({ v: 1, samples: part }), 'utf8') <= 48 * 1024);
    }
  });

  it('creates the spool directory private to the person', () => {
    mkdirSync(join(directory, 'x'));
    const m = createMetrics({ service: 'perm', directory, env: {}, flushDelayMs: 60_000 });
    m.inc('exec_app_ipc_timeouts_total', {});
    m.flush();
    assert.ok(existsSync(join(directory, 'spool')));
  });

  it('writes 0600 spool files and removes temporary files when rename fails', () => {
    writeSpoolFile(directory, 'clean-1', [{ n: 'exec_app_launches_total', v: 1 }]);
    const written = join(directory, 'spool', 'clean-1.json');
    assert.equal(statSync(written).mode & 0o777, 0o600);

    const collidingTarget = join(directory, 'spool', 'collide.json');
    mkdirSync(collidingTarget);
    writeFileSync(join(collidingTarget, 'keep'), 'x');
    assert.throws(() => writeSpoolFile(directory, 'collide', [{ n: 'exec_app_launches_total', v: 1 }]));
    assert.equal(existsSync(join(directory, 'spool', 'collide.tmp')), false, 'failed write must clean up .tmp');
  });

  it('keeps a monotonic sequence across metrics instances in the same process', () => {
    const first = createMetrics({ service: 'same-proc', directory, env: {}, flushDelayMs: 60_000, pid: 77 });
    const second = createMetrics({ service: 'same-proc', directory, env: {}, flushDelayMs: 60_000, pid: 77 });
    first.inc('exec_app_launches_total', {});
    first.flush();
    second.inc('exec_app_ipc_timeouts_total', {});
    second.flush();
    const files = spoolFiles().sort();
    assert.equal(files.length, 2, 'second instance must not overwrite first instance spool file');
    const recorded = files.flatMap((f) => JSON.parse(readFileSync(join(directory, 'spool', f), 'utf8')).samples.map((s: { n: string }) => s.n));
    assert.deepEqual(recorded.sort(), ['exec_app_ipc_timeouts_total', 'exec_app_launches_total']);

    const prevEnv = process.env.EXEC_METRICS_DIR;
    process.env.EXEC_METRICS_DIR = directory;
    try {
      const p1 = createProcessMetrics('proc-seq');
      p1.inc('exec_app_launches_total', {});
      p1.flush();
      const p2 = createProcessMetrics('proc-seq');
      p2.inc('exec_app_unclean_exits_total', {});
      p2.flush();
    } finally {
      if (prevEnv === undefined) delete process.env.EXEC_METRICS_DIR;
      else process.env.EXEC_METRICS_DIR = prevEnv;
    }
    const procFiles = spoolFiles().filter((f) => f.startsWith('proc-seq-'));
    assert.equal(procFiles.length, 2, 'repeated createProcessMetrics calls must not overwrite earlier spool files');
  });
});

describe('defaultMetricsDirectory', () => {
  it('mirrors the Rust adapter: override, macOS support dir, XDG state dir', () => {
    assert.equal(defaultMetricsDirectory({ EXEC_METRICS_DIR: '/m' }, 'darwin', '/h'), '/m');
    assert.equal(defaultMetricsDirectory({}, 'darwin', '/h'), '/h/Library/Application Support/Exec/Metrics');
    assert.equal(defaultMetricsDirectory({}, 'linux', '/h'), '/h/.local/state/exec/metrics');
    assert.equal(defaultMetricsDirectory({ XDG_STATE_HOME: '/s' }, 'linux', '/h'), '/s/exec/metrics');
    assert.equal(defaultMetricsDirectory({}, 'darwin', ''), undefined);
  });
});
