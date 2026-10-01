#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function runBounded({
  command,
  args = [],
  cwd,
  env = process.env,
  timeoutMs = 300_000,
  graceMs = 2_000,
  stdio = 'inherit',
  forwardSignals = false,
}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd, env, stdio,
      detached: process.platform !== 'win32',
    });
    let forcedCode;
    let timeout;
    let killTimer;
    let settled = false;
    const listeners = [];
    const signalTree = (signal) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        if (process.platform === 'win32') child.kill(signal);
        else process.kill(-child.pid, signal);
      } catch (error) {
        if (error?.code !== 'ESRCH') console.error(`[bounded] ${signal} failed: ${error.message}`);
      }
    };
    const stop = (reason, exitCode) => {
      if (forcedCode !== undefined) return;
      forcedCode = exitCode;
      console.error(`[bounded] ${reason}; terminating process group`);
      signalTree('SIGTERM');
      killTimer = setTimeout(() => signalTree('SIGKILL'), graceMs);
      killTimer.unref();
    };
    if (timeoutMs > 0) {
      timeout = setTimeout(() => stop(`deadline exceeded after ${timeoutMs}ms`, 124), timeoutMs);
      timeout.unref();
    }
    if (forwardSignals) {
      for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
        const listener = () => stop(`received ${signal}`, code);
        process.on(signal, listener);
        listeners.push([signal, listener]);
      }
    }
    const finish = (code, signal = null) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      for (const [name, listener] of listeners) process.off(name, listener);
      resolve({ code: forcedCode ?? code ?? 1, signal });
    };
    child.once('error', (error) => {
      console.error(`[bounded] could not start ${command}: ${error.message}`);
      forcedCode = 127;
      finish(127);
    });
    child.once('exit', (code, signal) => finish(code, signal));
  });
}

async function main() {
  const separator = process.argv.indexOf('--');
  if (separator < 0 || separator === process.argv.length - 1) {
    console.error('usage: run-bounded.mjs [--timeout-ms N] [--grace-ms N] -- command [args...]');
    return 2;
  }
  const option = (name, fallback) => {
    const index = process.argv.indexOf(name);
    if (index < 0) return fallback;
    const value = Number(process.argv[index + 1]);
    if (!Number.isFinite(value) || value < 0) throw new Error(`invalid ${name}`);
    return value;
  };
  const [command, ...args] = process.argv.slice(separator + 1);
  const result = await runBounded({
    command, args,
    timeoutMs: option('--timeout-ms', 300_000),
    graceMs: option('--grace-ms', 2_000),
    forwardSignals: true,
  });
  return result.code;
}

const isEntrypoint = () => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return process.argv[1] === fileURLToPath(import.meta.url);
  }
};

if (isEntrypoint()) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(`[bounded] ${error.message}`);
    process.exitCode = 2;
  });
}
