import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { HARNESS_PROTOCOL_VERSION } from '../src/harness-host/protocol.js';

const directory = mkdtempSync(join(tmpdir(), 'exec-session-metrics-'));
process.env.EXEC_METRICS_DIR = directory;
delete process.env.DO_NOT_TRACK;
delete process.env.EXEC_METRICS;

// Dynamic imports: EXEC_METRICS_DIR must be set before metrics initializes.
const { createProcessMetrics, metrics } = await import('../src/metrics/index.js');
const { harnessLabel, recordSessionOperationMetrics } = await import('../src/harness-host/sessionMetrics.js');
const { noteUnknownVendorEvent } = await import('../src/harness-host/unknownVendorEvent.js');

after(() => rmSync(directory, { recursive: true, force: true }));

function flushed(): { n: string; l?: Record<string, string>; v?: number; b?: number[] }[] {
  metrics.flush();
  const spool = join(directory, 'spool');
  return readdirSync(spool).flatMap((file) => JSON.parse(readFileSync(join(spool, file), 'utf8')).samples);
}

describe('harness metrics', () => {
  it('maps harness ids onto the catalog, and anything else to other', () => {
    assert.equal(harnessLabel('claude_code'), 'claude_code');
    assert.equal(harnessLabel('some-new-acp-agent'), 'other');
    assert.equal(harnessLabel(''), 'other');
  });

  it('counts a session operation by harness and outcome and times it', () => {
    createProcessMetrics('harness-host');
    recordSessionOperationMetrics('codex', 'session.create', 'ready', 1200);
    recordSessionOperationMetrics('codex', 'session.resume', 'not_installed', 30);
    recordSessionOperationMetrics('brand-new', 'session.create', 'timeout', 90_000);
    const samples = flushed();
    const find = (harness: string, operation: string, outcome: string) =>
      samples.find((s) => s.n === 'exec_agent_session_operations_total'
        && s.l?.harness === harness && s.l.operation === operation && s.l.outcome === outcome);
    assert.equal(find('codex', 'create', 'ready')?.v, 1);
    assert.equal(find('codex', 'resume', 'not_installed')?.v, 1);
    assert.equal(find('other', 'create', 'timeout')?.v, 1);
    const durations = samples.filter((s) => s.n === 'exec_agent_session_operation_duration_seconds');
    assert.equal(durations.reduce((total, s) => total + (s.b ?? []).reduce((a, b) => a + b, 0), 0), 3);
  });

  it('counts an unmapped vendor frame without recording its method name', () => {
    createProcessMetrics('harness-host');
    noteUnknownVendorEvent('codex', 'vendor_notification', 'thread/secret-path/changed');
    const sample = flushed().find((s) => s.n === 'exec_agent_unknown_vendor_events_total');
    assert.deepEqual(sample, { n: 'exec_agent_unknown_vendor_events_total', l: { harness: 'codex' }, v: 1 });
  });

  it('flushes buffered metrics when protocol stdout breaks before stdin closes', async () => {
    const childDir = mkdtempSync(join(tmpdir(), 'exec-harness-stdout-err-'));
    try {
      const mainPath = join(import.meta.dirname, '../src/harness-host/main.ts');
      const child = spawn(process.execPath, ['--import', 'tsx', mainPath], {
        env: { ...process.env, EXEC_METRICS_DIR: childDir },
        stdio: ['pipe', 'pipe', 'ignore'],
      });
      const exited = once(child, 'exit');
      child.stdin.on('error', () => {});
      child.stdin.write(`${JSON.stringify({ t: 'hello', v: HARNESS_PROTOCOL_VERSION })}\n`);
      const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
      for await (const line of reader) {
        const frame = JSON.parse(line);
        if (frame.t === 'ready') {
          child.stdin.write(
            '{"t":"request","id":"req-1","payload":{"op":"session.create","sessionId":"s1","threadId":"t1","harnessId":"unknown-pack","worktreePath":"/tmp"}}\n',
          );
        } else if ((frame.t === 'failure' || frame.t === 'response') && frame.id === 'req-1') {
          reader.close();
          child.stdout.destroy();
          child.stdin.write(`${JSON.stringify({ t: 'hello', v: HARNESS_PROTOCOL_VERSION })}\n`);
          break;
        }
      }
      const [code] = await exited;
      assert.equal(code, 1);
      const spool = join(childDir, 'spool');
      assert.equal(existsSync(spool), true, 'stdout error exit path must flush pending metrics');
      const samples = readdirSync(spool).flatMap((f) => JSON.parse(readFileSync(join(spool, f), 'utf8')).samples);
      assert.ok(samples.some((s: { n: string }) => s.n === 'exec_agent_session_operations_total'));
    } finally {
      rmSync(childDir, { recursive: true, force: true });
    }
  });
});
