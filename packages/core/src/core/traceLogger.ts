/**
 * Trace logger → NarrateBench record (PRD §6.6, §10; TS UI guide §5.8).
 *
 * One JSONL record per narrated dialogue turn. This IS the dataset. The logger
 * accumulates a turn's canonical events + narration turns + interrupts +
 * permissions + timings, then flushes one record to disk on turn end.
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CanonicalEvent } from './events.js';
import type { Verbosity } from '../config.js';

export interface NarrationTurn {
  text: string;
  refs: number[]; // event seqs this narration covers
  verbosity: Verbosity;
  divergence: number;
  epoch?: number;
}

export interface Interrupt {
  atSeq: number;
  said: string;
}

export interface Permission {
  action: string;
  command: string;
  decision: 'approved' | 'denied';
  via: string;
}

export interface Timings {
  sttMs: number;
  thinkMs: number;
  ttsTtfaMs: number; // time-to-first-audio
  roundTripMs: number;
}

export function emptyTimings(): Timings {
  return { sttMs: 0, thinkMs: 0, ttsTtfaMs: 0, roundTripMs: 0 };
}

export interface NarrateBenchRecord {
  sessionId: string;
  turnId: number;
  userUtterance: string;
  brain: string;
  voiceConfig: Record<string, string>;
  reasoningAvailable: boolean;
  agentEvents: CanonicalEvent[];
  narrationTurns: NarrationTurn[];
  userInterrupts: Interrupt[];
  permissions: Permission[];
  timings: Timings;
}

export interface TraceLoggerOpts {
  sessionId: string;
  brain: string;
  voiceConfig: Record<string, string>;
  reasoningAvailable?: boolean;
}

/**
 * Accumulates one turn, flushes one NarrateBench JSONL record per turn.
 *
 *   log.beginTurn(turnId, utterance)
 *   log.addEvent(ev) ...
 *   log.addNarration(nt) ...
 *   log.endTurn()   // writes one line
 */
export class TraceLogger {
  readonly path: string;
  private sessionId: string;
  private brain: string;
  private voiceConfig: Record<string, string>;
  private reasoningAvailable: boolean;
  private cur: NarrateBenchRecord | null = null;

  constructor(path: string, opts: TraceLoggerOpts) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    this.sessionId = opts.sessionId;
    this.brain = opts.brain;
    this.voiceConfig = opts.voiceConfig;
    this.reasoningAvailable = opts.reasoningAvailable ?? true;
  }

  beginTurn(turnId: number, userUtterance: string): void {
    this.cur = {
      sessionId: this.sessionId,
      turnId,
      userUtterance,
      brain: this.brain,
      voiceConfig: this.voiceConfig,
      reasoningAvailable: this.reasoningAvailable,
      agentEvents: [],
      narrationTurns: [],
      userInterrupts: [],
      permissions: [],
      timings: emptyTimings(),
    };
  }

  /** True while a turn is open. */
  get active(): boolean {
    return this.cur !== null;
  }

  // Adders are defensive no-ops when no turn is open: a late narration or
  // interrupt arriving after a barge-in must never crash the loop.
  addEvent(ev: CanonicalEvent): void {
    this.cur?.agentEvents.push(ev);
  }

  addNarration(nt: NarrationTurn): void {
    this.cur?.narrationTurns.push(nt);
  }

  addInterrupt(it: Interrupt): void {
    this.cur?.userInterrupts.push(it);
  }

  addPermission(p: Permission): void {
    this.cur?.permissions.push(p);
  }

  setTimings(t: Timings): void {
    if (this.cur) this.cur.timings = t;
  }

  endTurn(): NarrateBenchRecord | null {
    const rec = this.cur;
    if (rec === null) return null;
    appendFileSync(this.path, JSON.stringify(rec) + '\n', 'utf-8');
    this.cur = null;
    return rec;
  }

  static read(path: string): NarrateBenchRecord[] {
    const out: NarrateBenchRecord[] = [];
    for (const line of readFileSync(path, 'utf-8').split('\n')) {
      if (line.trim()) out.push(JSON.parse(line) as NarrateBenchRecord);
    }
    return out;
  }
}
