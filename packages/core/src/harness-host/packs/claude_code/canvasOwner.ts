import type { ChildProcess } from 'node:child_process';
import type { Query } from '@anthropic-ai/claude-agent-sdk';
import { AdapterError } from '../../adapter.js';

const SETUP_MS = 15_000;
const FIRST_CLOSE_MS = 8_000;
const RETRY_CLOSE_MS = 500;

/** Private MCP setup owns the exact SDK query and its single physical child. */
export class ClaudeCanvasOwner {
  private readonly deadline = Date.now() + SETUP_MS;
  private child: ChildProcess | undefined;
  private query: Query | undefined;
  private spawnClaimed = false;
  private spawnFailed = false;
  private canceled = false;
  private cleanupConfirmed = false;
  private attemptedClose = false;
  private closeAttempt: Promise<void> | undefined;

  constructor(private readonly context: 'canvas' | 'custom' = 'canvas') {}

  private get tools(): string { return this.context === 'canvas' ? 'Canvas tools' : 'configured tools'; }

  assertSpawnAllowed(): void {
    if (this.canceled || this.spawnClaimed || Date.now() >= this.deadline) {
      throw unavailable(this.tools);
    }
    this.spawnClaimed = true;
  }

  captureChild(child: ChildProcess): void {
    if (this.child) throw unavailable(this.tools);
    this.child = child;
    this.cleanupConfirmed = false;
    child.on('error', () => { this.spawnFailed = child.pid === undefined; });
  }

  attachQuery(query: Query): void {
    if (this.query) throw unavailable(this.tools);
    this.query = query;
  }

  async setup<T>(operation: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const remaining = this.deadline - Date.now();
      if (remaining <= 0) throw unavailable(this.tools);
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          this.canceled = true;
          reject(new AdapterError('timeout', `Claude Code did not connect ${this.tools} in time.`, true));
          // The adapter catches the setup failure and awaits this exact attempt.
          void this.close().catch(() => undefined);
        }, remaining);
      });
      const result = await Promise.race([Promise.resolve().then(operation), timeout]);
      if (this.canceled) throw unavailable(this.tools);
      return result;
    } catch (error) {
      this.canceled = true;
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  close(): Promise<void> {
    this.canceled = true;
    if (this.cleanupConfirmed) return Promise.resolve();
    if (this.closeAttempt) return this.closeAttempt;
    const attempt = this.closeChild().finally(() => {
      if (this.closeAttempt === attempt) this.closeAttempt = undefined;
    });
    this.closeAttempt = attempt;
    return attempt;
  }

  private async closeChild(): Promise<void> {
    const retry = this.attemptedClose;
    this.attemptedClose = true;
    let sdkClosed = false;
    try {
      this.query?.close();
      sdkClosed = this.query !== undefined;
    } catch {
      // The physical child remains owned even if SDK cleanup itself throws.
    }
    const child = this.child;
    if (!child || exited(child) || (this.spawnFailed && child.pid === undefined)) {
      this.cleanupConfirmed = true;
      return;
    }
    const fallbackTimers: Array<ReturnType<typeof setTimeout>> = [];
    const signal = (value: NodeJS.Signals) => {
      if (exited(child)) return;
      try { child.kill(value); } catch { /* Exit observation decides cleanup. */ }
    };
    if (retry) {
      signal('SIGKILL');
    } else if (!sdkClosed) {
      // Match the SDK's existing schedule when construction lost its Query.
      fallbackTimers.push(setTimeout(() => signal('SIGTERM'), 2_000));
      fallbackTimers.push(setTimeout(() => signal('SIGKILL'), 7_000));
    }
    try {
      await this.observeExit(child, retry ? RETRY_CLOSE_MS : FIRST_CLOSE_MS);
      this.cleanupConfirmed = true;
    } finally {
      for (const timer of fallbackTimers) clearTimeout(timer);
    }
  }

  private observeExit(child: ChildProcess, budget: number): Promise<void> {
    if (exited(child) || (this.spawnFailed && child.pid === undefined)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        child.off('exit', onExit);
        child.off('error', onError);
      };
      const onExit = () => { finish(); resolve(); };
      const onError = () => {
        if (child.pid === undefined && this.spawnFailed) { finish(); resolve(); }
      };
      const timer = setTimeout(() => {
        finish();
        reject(new AdapterError('native_protocol_error',
          'Exec could not finish closing this Claude Code conversation.', true));
      }, budget);
      child.once('exit', onExit);
      child.on('error', onError);
    });
  }
}

function exited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

function unavailable(tools: string): AdapterError {
  return new AdapterError('native_protocol_error', `Claude Code could not connect ${tools}. Try again.`, true);
}
