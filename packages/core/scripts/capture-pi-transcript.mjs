/**
 * Capture a verbatim Pi RPC transcript for `test/golden/pi/`.
 *
 * The golden files under `test/golden/pi/stream.ndjson` and
 * `tool-stream.ndjson` are recordings, not fixtures somebody wrote. That
 * distinction is the whole point: the previous hand-written file described a
 * `message_update` frame carrying a `message` object, which real Pi never
 * emits, so the suite certified behaviour that could not happen and the pack
 * silently dropped every streamed delta in production.
 *
 * Nothing here rewrites what Pi emits. Every stdout line is written through
 * unchanged. Pi runs against a throwaway HOME so a capture carries no local
 * paths, no personal settings, and no installed extensions.
 *
 * Re-record after a Pi upgrade, when `piProtocolConformance.test.ts` fails:
 *
 *   node scripts/capture-pi-transcript.mjs test/golden/pi/stream.ndjson \
 *     "Reply with exactly this text and nothing else: The quick brown fox jumps over the lazy dog."
 *   node scripts/capture-pi-transcript.mjs test/golden/pi/tool-stream.ndjson \
 *     "Say the word checking, then run the bash command echo hi, then tell me what it printed."
 *
 * It calls a real model, so it costs money and is never part of a test run.
 */
import { spawn } from 'node:child_process';
import { cpSync, createWriteStream, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [, , outArgument, prompt] = process.argv;
if (!outArgument || !prompt) {
  console.error('usage: capture-pi-transcript.mjs <output.ndjson> <prompt>');
  process.exit(2);
}
const outPath = resolve(outArgument);

// A disposable HOME: credentials only, so the recording cannot leak the local
// environment into a file that gets committed.
const sandbox = join(tmpdir(), `exec-pi-capture-${process.pid}`);
const agentDir = join(sandbox, '.pi', 'agent');
const workDir = join(sandbox, 'work');
rmSync(sandbox, { recursive: true, force: true });
mkdirSync(agentDir, { recursive: true });
mkdirSync(workDir, { recursive: true });
cpSync(join(homedir(), '.pi', 'agent', 'auth.json'), join(agentDir, 'auth.json'));
writeFileSync(
  join(agentDir, 'settings.json'),
  JSON.stringify({ defaultProvider: 'anthropic', defaultModel: 'claude-sonnet-4-5' }),
);

const child = spawn('pi', ['--mode', 'rpc', '--session-dir', join(sandbox, 'sessions')], {
  stdio: ['pipe', 'pipe', 'inherit'],
  cwd: workDir,
  env: { ...process.env, HOME: sandbox },
});
const out = createWriteStream(outPath);
let finished = false;
const finish = (code) => {
  if (finished) return;
  finished = true;
  out.end();
  child.kill();
  rmSync(sandbox, { recursive: true, force: true });
  process.exitCode = code;
};

// Strict JSONL: split on LF only. A generic line reader would also split on
// U+2028 and U+2029, which are legal inside JSON strings.
let buffer = '';
child.stdout.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    out.write(`${line}\n`);
    const frame = JSON.parse(line);
    if (frame.type === 'response' && frame.id === '1') {
      child.stdin.write(`${JSON.stringify({ id: '2', type: 'prompt', message: prompt })}\n`);
    }
    if (frame.type === 'agent_settled') finish(0);
  }
});
child.on('exit', () => finish(0));
child.stdin.write(`${JSON.stringify({ id: '1', type: 'get_state' })}\n`);
setTimeout(() => finish(1), 120_000).unref();
