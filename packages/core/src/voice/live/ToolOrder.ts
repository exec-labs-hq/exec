/**
 * Serializes spoken configuration tools (`switch_destination`, `switch_project`, `choose_agent`)
 * and gates dependent work (`start_task`, `create_loop`, `list_options`, `open`) behind them.
 */

import { isRecord } from './toolArguments.js';
import {
  CHOOSE_AGENT,
  CREATE_LOOP,
  LIST_OPTIONS,
  OPEN,
  START_TASK,
  SWITCH_DESTINATION,
  SWITCH_PROJECT,
} from './tools.js';

const DESTINATION_TOOLS: ReadonlySet<string> = new Set([SWITCH_DESTINATION, SWITCH_PROJECT]);
export const CONFIG_TOOLS: ReadonlySet<string> = new Set([SWITCH_DESTINATION, SWITCH_PROJECT, CHOOSE_AGENT]);
export const GATED_TOOLS: ReadonlySet<string> = new Set([START_TASK, CREATE_LOOP, LIST_OPTIONS, OPEN]);
const DEFAULT_CONFIG_FAILURE = 'The requested destination or agent change did not succeed, so the task was not started.';

interface EpochFailure {
  epoch: number;
  error: string;
}

function failureMessage(result: unknown): string | null {
  if (!isRecord(result) || result.ok !== false) return null;
  return typeof result.error === 'string' && result.error.trim() !== ''
    ? result.error
    : DEFAULT_CONFIG_FAILURE;
}

function waitAbortable(promise: Promise<void>, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  // lib target is ES2023 (no Promise.withResolvers)
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => resolve(false);
    signal.addEventListener('abort', onAbort, { once: true });
    void promise.finally(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(!signal.aborted);
    });
  });
}

export class ToolOrder {
  private chain: Promise<void> | null = null;
  private destinationFailure: EpochFailure | null = null;
  private agentFailure: EpochFailure | null = null;

  get hasPendingConfig(): boolean { return this.chain !== null; }

  waitForConfig(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    if (this.chain === null) return Promise.resolve(true);
    return waitAbortable(this.chain, signal);
  }

  blockingError(name: string, speechEpoch: number): string | null {
    if (name !== START_TASK && name !== CREATE_LOOP) return null;
    if (this.destinationFailure?.epoch === speechEpoch) return this.destinationFailure.error;
    if (this.agentFailure?.epoch === speechEpoch) return this.agentFailure.error;
    return null;
  }

  runConfig(
    name: string,
    speechEpoch: number,
    signal: AbortSignal,
    execute: () => Promise<unknown>,
  ): Promise<unknown> {
    const previous = this.chain;
    let release!: () => void;
    // lib target is ES2023 (no Promise.withResolvers)
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.chain = current;
    return (async () => {
      try {
        if (previous !== null && !(await waitAbortable(previous, signal))) {
          return { ok: false, error: 'The call was cancelled.' };
        }
        if (signal.aborted) return { ok: false, error: 'The call was cancelled.' };
        if (name === CHOOSE_AGENT && this.destinationFailure?.epoch === speechEpoch) {
          return { ok: false, error: this.destinationFailure.error };
        }
        const result = await execute();
        if (signal.aborted) return result;
        const failed = failureMessage(result);
        if (DESTINATION_TOOLS.has(name)) {
          this.destinationFailure = failed === null ? null : { epoch: speechEpoch, error: failed };
          if (failed === null) this.agentFailure = null;
        } else if (name === CHOOSE_AGENT) {
          this.agentFailure = failed === null ? null : { epoch: speechEpoch, error: failed };
        }
        return result;
      } catch (error) {
        if (!signal.aborted) {
          const entry: EpochFailure = { epoch: speechEpoch, error: DEFAULT_CONFIG_FAILURE };
          if (DESTINATION_TOOLS.has(name)) this.destinationFailure = entry;
          else if (name === CHOOSE_AGENT) this.agentFailure = entry;
        }
        throw error;
      } finally {
        if (this.chain === current) this.chain = null;
        release();
      }
    })();
  }
}
