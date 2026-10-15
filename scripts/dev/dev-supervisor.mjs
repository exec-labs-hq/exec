#!/usr/bin/env node
/**
 * Foreground owner for the local API and Desktop development processes.
 *
 * The shell launcher keeps responsibility for loading .env and starting each
 * service. This process supplies the missing lifecycle guarantees: direct,
 * labeled output; bounded readiness; and group-wide shutdown on every exit.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_API_PORT = 8080;
const API_READINESS_TIMEOUT_MS = 20_000;
const API_POLL_INTERVAL_MS = 250;
const API_REQUEST_TIMEOUT_MS = 2_000;
const TERM_GRACE_MS = 5_000;
const KILL_GRACE_MS = 2_000;
/** How long a service's last output may take to arrive once its process has exited. */
const EXIT_OUTPUT_GRACE_MS = 500;
const OUTPUT_LINE_LIMIT = 512;
const OUTPUT_TAIL_LIMIT = 64;
const OUTPUT_PENDING_LIMIT = 8 * 1024;

function usage() {
  return 'usage: dev-supervisor.mjs [--api-port PORT]';
}

export function parseArguments(argv) {
  let apiPort = DEFAULT_API_PORT;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== '--api-port') throw new Error(usage());
    const value = Number(argv[index + 1]);
    if (!Number.isInteger(value) || value < 1 || value > 65_535) throw new Error(`invalid API port: ${argv[index + 1] ?? ''}`);
    apiPort = value;
    index += 1;
  }
  return { apiPort };
}

function timestamp(now = new Date()) {
  return [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

function boundedText(value, limit = OUTPUT_LINE_LIMIT) {
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length <= limit) return value;
  return `${bytes.subarray(0, limit).toString('utf8')} [truncated]`;
}

/** Keep development output useful without turning it into a secret sink. */
export function redactDevelopmentOutput(value, root = ROOT) {
  let text = boundedText(value);
  for (const directory of [root, process.env.HOME, homedir()]) {
    if (directory) text = text.split(directory).join(directory === root ? '$WORKSPACE' : '~');
  }
  return text
    .replace(/(authorization|bearer|token|api[_-]?key|secret|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/\b(?:sk|rk|pk)_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{8,}\b/g, '[REDACTED]')
    .replace(/:\/\/[^\s/@]+@/g, '://[REDACTED]@');
}

export class OutputTail {
  #lines = [];

  push(line) {
    if (this.#lines.length === OUTPUT_TAIL_LIMIT) this.#lines.shift();
    this.#lines.push(line);
  }

  snapshot() {
    return [...this.#lines];
  }
}

export class OutputMultiplexer {
  #pending = '';

  constructor({ label, tail, write }) {
    this.label = label;
    this.tail = tail;
    this.write = write;
  }

  append(chunk) {
    this.#pending += Buffer.from(chunk).toString('utf8');
    const parts = this.#pending.split(/\r?\n|\r/);
    this.#pending = parts.pop() ?? '';
    for (const part of parts) this.#emit(part);
    if (Buffer.byteLength(this.#pending, 'utf8') > OUTPUT_PENDING_LIMIT) {
      this.#emit(this.#pending);
      this.#pending = '';
    }
  }

  flush() {
    if (this.#pending !== '') this.#emit(this.#pending);
    this.#pending = '';
  }

  #emit(line) {
    const safe = redactDevelopmentOutput(line).replace(/^\[dev\]\s+/, '');
    this.tail.push(safe);
    this.write(this.label, safe);
  }
}

function healthProbe(port) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (healthy) => {
      if (settled) return;
      settled = true;
      resolve(healthy);
    };
    const request = globalThis.fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
    });
    request.then(
      (response) => settle(response.status >= 200 && response.status < 300),
      () => settle(false),
    );
  });
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function describeExit(result) {
  if (result.error) return `could not start (${result.error})`;
  if (result.signal) return `stopped by ${result.signal}`;
  if (result.code !== null) return `exited with code ${result.code}`;
  return 'ended without an exit status';
}

function exitCode(result, fallback = 1) {
  return result.code === 0 ? fallback : (result.code ?? fallback);
}

function signalExitCode(signal) {
  return signal === 'SIGINT' ? 130 : 143;
}

function writeLine(label, message, output = process.stdout) {
  output.write(`${timestamp()} [${label}] ${redactDevelopmentOutput(message)}\n`);
}

function startService({ label, args, cwd, env, write, spawnProcess = spawn }) {
  const tail = new OutputTail();
  const child = spawnProcess('bash', args, {
    cwd,
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const service = {
    label,
    child,
    pid: Number.isSafeInteger(child.pid) ? child.pid : null,
    tail,
    result: null,
    startedAt: Date.now(),
  };
  const multiplexer = new OutputMultiplexer({ label, tail, write });
  child.stdout?.on('data', (chunk) => multiplexer.append(chunk));
  child.stderr?.on('data', (chunk) => multiplexer.append(chunk));
  service.completion = new Promise((resolve) => {
    let exitTimer = null;
    const settle = (result) => {
      if (service.result) return;
      clearTimeout(exitTimer);
      multiplexer.flush();
      service.result = result;
      resolve(result);
    };
    child.once('error', (error) => settle({ code: null, signal: null, error: redactDevelopmentOutput(error.message) }));
    child.once('close', (code, signal) => settle({ code, signal, error: null }));
    // `close` waits for every holder of the output pipes, and a descendant that outlives the service
    // leader (tauri dev dying while its beforeDevCommand lives on) holds them forever. The leader's exit
    // is what ends the service: its group is stopped with it, and `close` only gets a moment to deliver
    // the last output.
    child.once('exit', (code, signal) => {
      signalService(service, 'SIGTERM', write);
      exitTimer = setTimeout(() => settle({ code, signal, error: null }), EXIT_OUTPUT_GRACE_MS);
    });
  });
  return service;
}

function signalService(service, signal, write) {
  if (!service || service.result) return;
  try {
    if (process.platform !== 'win32' && service.pid !== null) process.kill(-service.pid, signal);
    else service.child.kill(signal);
  } catch (error) {
    if (error?.code !== 'ESRCH') write('dev', `could not send ${signal} to ${service.label}: ${error.message}`, process.stderr);
  }
}

async function terminateService(service, write) {
  if (!service || service.result) return;
  write('dev', `stopping ${service.label}${service.pid === null ? '' : ` [pid ${service.pid}]`}`);
  signalService(service, 'SIGTERM', write);
  await Promise.race([service.completion, sleep(TERM_GRACE_MS)]);
  if (service.result) return;
  write('dev', `${service.label} did not stop within ${TERM_GRACE_MS}ms; sending SIGKILL`, process.stderr);
  signalService(service, 'SIGKILL', write);
  await Promise.race([service.completion, sleep(KILL_GRACE_MS)]);
}

function createInterruption() {
  let resolve;
  const promise = new Promise((next) => { resolve = next; });
  let signal = null;
  return {
    promise,
    get signal() { return signal; },
    interrupt(nextSignal) {
      if (signal !== null) return;
      signal = nextSignal;
      resolve(nextSignal);
    },
  };
}

async function waitForApi({ api, port, interruption, write, healthProbeFn }) {
  const startedAt = Date.now();
  let nextProgressAt = startedAt + 5_000;
  while (Date.now() - startedAt < API_READINESS_TIMEOUT_MS) {
    if (interruption.signal) return { kind: 'signal', signal: interruption.signal };
    if (api.result) return { kind: 'exit', result: api.result };
    if (await healthProbeFn(port)) return { kind: 'ready' };
    if (Date.now() >= nextProgressAt) {
      write('dev', `waiting for API health at http://127.0.0.1:${port}/health`);
      nextProgressAt += 5_000;
    }
    await Promise.race([sleep(API_POLL_INTERVAL_MS), interruption.promise]);
  }
  return { kind: 'timeout' };
}

async function waitForServiceOrSignal(services, interruption) {
  const candidates = services.map((service) => service.completion.then((result) => ({ kind: 'exit', service, result })));
  candidates.push(interruption.promise.then((signal) => ({ kind: 'signal', signal })));
  return Promise.race(candidates);
}

async function reportFailure({ phase, failedService, postgresHealthy, port, write, healthProbeFn, reason }) {
  const detail = reason ?? (failedService?.result ? describeExit(failedService.result) : 'did not become ready before its deadline');
  const identity = failedService?.pid === null || !failedService ? '' : ` [pid ${failedService.pid}]`;
  write('dev', `FAILED during ${phase}${failedService ? `: ${failedService.label}${identity} ${detail}` : `: ${detail}`}`, process.stderr);
  write('dev', `Postgres was ${postgresHealthy ? 'healthy before startup' : 'not confirmed healthy'}`, process.stderr);
  const apiHealthy = await healthProbeFn(port);
  write('dev', `API health is ${apiHealthy ? 'responding' : 'not responding'} at http://127.0.0.1:${port}/health`, process.stderr);
  const tail = failedService?.tail.snapshot() ?? [];
  if (tail.length > 0) {
    write('dev', `recent ${failedService.label} output follows`, process.stderr);
    for (const line of tail) write(failedService.label, `tail: ${line}`, process.stderr);
  }
}

export async function runForegroundDev({
  root = ROOT,
  launcher = path.join(ROOT, 'scripts', 'dev', 'dev-stack.sh'),
  apiPort = DEFAULT_API_PORT,
  env = process.env,
  write = writeLine,
  spawnProcess = spawn,
  healthProbeFn = healthProbe,
  signalSource = process,
} = {}) {
  const interruption = createInterruption();
  const onInterrupt = () => interruption.interrupt('SIGINT');
  const onTerminate = () => interruption.interrupt('SIGTERM');
  signalSource.once('SIGINT', onInterrupt);
  signalSource.once('SIGTERM', onTerminate);

  let preflight;
  let api;
  let desktop;
  let postgresHealthy = false;
  let phase = 'preflight';
  try {
    write('dev', 'foreground supervisor started');
    write('dev', 'Postgres is Docker-managed; Ctrl-C stops API and Desktop only');

    preflight = startService({ label: 'dev', args: [launcher, 'preflight'], cwd: root, env, write, spawnProcess });
    const preflightOutcome = await waitForServiceOrSignal([preflight], interruption);
    if (preflightOutcome.kind === 'signal') {
      await terminateService(preflight, write);
      write('dev', `received ${preflightOutcome.signal}; local stack stopped`);
      return signalExitCode(preflightOutcome.signal);
    }
    if (preflightOutcome.result.code !== 0 || preflightOutcome.result.signal || preflightOutcome.result.error) {
      await reportFailure({ phase, failedService: preflight, postgresHealthy, port: apiPort, write, healthProbeFn });
      return exitCode(preflightOutcome.result);
    }
    postgresHealthy = true;

    phase = 'starting API';
    write('dev', 'starting API');
    api = startService({ label: 'api', args: [launcher, 'api'], cwd: root, env, write, spawnProcess });
    phase = 'waiting for API health';
    const apiOutcome = await waitForApi({ api, port: apiPort, interruption, write, healthProbeFn });
    if (apiOutcome.kind !== 'ready') {
      await terminateService(api, write);
      if (apiOutcome.kind === 'signal') {
        write('dev', `received ${apiOutcome.signal}; local stack stopped`);
        return signalExitCode(apiOutcome.signal);
      }
      await reportFailure({
        phase,
        failedService: api,
        postgresHealthy,
        port: apiPort,
        write,
        healthProbeFn,
        reason: apiOutcome.kind === 'timeout' ? `API readiness deadline exceeded after ${API_READINESS_TIMEOUT_MS}ms` : undefined,
      });
      return exitCode(api.result ?? { code: 1, signal: null, error: null });
    }

    phase = 'starting Desktop';
    write('dev', 'API ready; starting Desktop');
    desktop = startService({ label: 'desktop', args: [launcher, 'desktop'], cwd: root, env, write, spawnProcess });
    phase = 'running';
    const outcome = await waitForServiceOrSignal([api, desktop], interruption);
    if (outcome.kind === 'signal') {
      await Promise.all([terminateService(desktop, write), terminateService(api, write)]);
      write('dev', `received ${outcome.signal}; local stack stopped`);
      return signalExitCode(outcome.signal);
    }

    const other = outcome.service === api ? desktop : api;
    await terminateService(other, write);
    if (outcome.service === desktop && outcome.result.code === 0 && outcome.result.signal === null && outcome.result.error === null) {
      write('dev', 'Desktop exited; local stack stopped');
      return 0;
    }
    await reportFailure({ phase, failedService: outcome.service, postgresHealthy, port: apiPort, write, healthProbeFn });
    return exitCode(outcome.result);
  } catch (error) {
    await Promise.all([terminateService(desktop, write), terminateService(api, write), terminateService(preflight, write)]);
    const message = error instanceof Error ? error.message : String(error);
    write('dev', `FAILED during ${phase}: ${message}`, process.stderr);
    return 1;
  } finally {
    signalSource.off('SIGINT', onInterrupt);
    signalSource.off('SIGTERM', onTerminate);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
  if (options) {
    runForegroundDev(options).then(
      (code) => { process.exitCode = code; },
      (error) => {
        process.stderr.write(`${redactDevelopmentOutput(error instanceof Error ? error.message : String(error))}\n`);
        process.exitCode = 1;
      },
    );
  }
}
