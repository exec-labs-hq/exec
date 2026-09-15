/**
 * Starts the real Voice Input Host and separately verifies the real audio
 * binary through its hardware-independent loopback mode. The protocol version
 * is imported so this check cannot drift from the generated wire contract.
 */

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { EngineClient } from '../src/audio/engineClient.js';
import { VOICE_INPUT_PROTOCOL_VERSION } from '../src/voice-input/protocol.js';

const coreRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const timeoutMs = 20_000;
let ready = false;
let requestedShutdown = false;
let verdict = null;
let stderr = '';

const child = spawn(process.execPath, ['--import', 'tsx', 'src/voice-input/main.ts'], {
  cwd: coreRoot,
  env: process.env,
  stdio: ['pipe', 'pipe', 'pipe'],
  detached: process.platform !== 'win32',
});

const timer = setTimeout(() => {
  fail(`timed out after ${timeoutMs} ms`);
}, timeoutMs);
let forceKillTimer = null;

child.on('error', (error) => fail(`could not start Voice Input Host: ${error.message}`));
child.stderr.on('data', (chunk) => {
  stderr = `${stderr}${chunk}`.slice(-4_000);
});

const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
output.on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    fail(`Voice Input Host emitted invalid JSON: ${line.slice(0, 200)}`);
    return;
  }

  if (message.t === 'fatal') {
    fail(`Voice Input Host reported fatal error: ${String(message.message)}`);
    return;
  }
  if (message.t !== 'ready') return;
  if (ready) {
    fail('Voice Input Host emitted ready more than once');
    return;
  }
  ready = true;
  if (message.v !== VOICE_INPUT_PROTOCOL_VERSION) {
    fail(`Voice Input Host reported protocol v${String(message.v)}`);
    return;
  }
  requestedShutdown = true;
  child.stdin.write('{"t":"shutdown"}\n');
});

child.on('exit', async (code, signal) => {
  clearTimeout(timer);
  clearTimeout(forceKillTimer);
  if (verdict) {
    reportFailure(verdict);
    return;
  }
  if (!ready) {
    reportFailure(`Voice Input Host exited before ready (code ${String(code)}, signal ${String(signal)})`);
    return;
  }
  if (!requestedShutdown || code !== 0 || signal !== null) {
    reportFailure(`Voice Input Host did not stop cleanly (code ${String(code)}, signal ${String(signal)})`);
    return;
  }
  try {
    await verifyLoopbackHandshake();
    console.log('voice-input smoke passed: Voice Input Host and exec-audiod loopback shut down cleanly');
  } catch (error) {
    reportFailure(error instanceof Error ? error.message : String(error));
  }
});

child.stdin.write(`{"t":"hello","v":${VOICE_INPUT_PROTOCOL_VERSION}}\n`);

function fail(message) {
  if (verdict) return;
  verdict = message;
  if (!requestedShutdown && child.exitCode === null) {
    terminate('SIGTERM');
    forceKillTimer = setTimeout(() => terminate('SIGKILL'), 1_000);
    forceKillTimer.unref();
  }
}

function terminate(signal) {
  try {
    if (process.platform !== 'win32' && child.pid !== undefined) {
      process.kill(-child.pid, signal);
      return;
    }
    child.kill(signal);
  } catch {
    // The child may have exited between the state check and termination.
  }
}

function reportFailure(message) {
  const diagnostics = stderr.trim();
  console.error(`voice-input smoke failed: ${message}${diagnostics ? `\n${diagnostics}` : ''}`);
  process.exitCode = 1;
}

async function verifyLoopbackHandshake() {
  const engine = new EngineClient({ args: ['--loopback'], handshakeTimeoutMs: 5_000 });
  if (!engine.available) throw new Error('exec-audiod binary was not resolved');
  try {
    await engine.start();
  } finally {
    await engine.stop();
  }
}
