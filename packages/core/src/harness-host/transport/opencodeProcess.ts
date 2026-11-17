import type { ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { OpenCodeTransportError } from './opencodeErrors.js';

const PREFIX = 'opencode server listening on ';
const MAX_STARTUP_LINE_BYTES = 8192;

/** Own stdout is the vendor's bind acknowledgement; never probe a guessed port.
 * Matches OpenCode 1's CLI and official SDK startup contract:
 * https://github.com/anomalyco/opencode/blob/v1.18.32/packages/sdk/js/src/server.ts
 */
export class OpenCodeStartup {
  readonly controller = new AbortController();
  readonly endpoint: Promise<string>;
  readonly deadline: number;
  private resolve!: (url: string) => void;
  private reject!: (error: Error) => void;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private announced = false;
  private disposed = false;
  private buffer = '';
  private discardingLine = false;
  private readonly decoder = new StringDecoder('utf8');

  constructor(private readonly child: ChildProcess, timeoutMs: number) {
    this.deadline = Date.now() + timeoutMs;
    this.endpoint = new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
    this.timer = setTimeout(() => this.fail('OpenCode did not become ready.'), timeoutMs);
    this.timer.unref?.();
    child.stdout?.on('data', this.output);
    child.once('exit', this.exited);
    child.on('error', this.exited);
    if (hasExited(child)) this.exited();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.timer);
    this.child.stdout?.off('data', this.output);
    this.child.off('exit', this.exited);
    this.child.off('error', this.exited);
    this.buffer = '';
  }

  private readonly exited = (): void => this.fail('OpenCode stopped before becoming ready.');
  private readonly output = (chunk: Buffer | string): void => {
    if (this.announced || this.disposed) return;
    this.buffer += this.decoder.write(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    if (this.discardingLine) {
      const newline = this.buffer.indexOf('\n');
      if (newline < 0) { this.buffer = ''; return; }
      this.buffer = this.buffer.slice(newline + 1);
      this.discardingLine = false;
    }
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line.startsWith(PREFIX)) continue;
      if (Buffer.byteLength(line) > MAX_STARTUP_LINE_BYTES) {
        this.fail('OpenCode startup output was too large.'); return;
      }
      const match = /^opencode server listening on (http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4}))$/.exec(line);
      if (!match || Number(match[2]) > 65535) {
        this.fail('OpenCode did not report a valid local server address.'); return;
      }
      this.announced = true;
      this.child.stdout?.off('data', this.output);
      this.buffer = '';
      this.resolve(match[1]);
      return;
    }
    if (Buffer.byteLength(this.buffer) > MAX_STARTUP_LINE_BYTES) {
      if (this.buffer.trimStart().startsWith(PREFIX)) this.fail('OpenCode startup output was too large.');
      else { this.buffer = ''; this.discardingLine = true; }
    }
  };

  private fail(message: string): void {
    if (this.disposed) return;
    const error = new OpenCodeTransportError(message);
    if (!this.announced) this.reject(error);
    this.controller.abort(error);
    this.dispose();
  }
}

export function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (hasExited(child)) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      child.off('exit', finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    child.once('exit', finish);
  });
}

export function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}
