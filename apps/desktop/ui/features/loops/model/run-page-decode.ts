import type { LoopIsolationMode } from './contracts.js';
import type { LoopResumeReceipt, LoopRunSnapshot } from './run-page.js';

const malformed = (): Error => new Error('Run response is malformed.');
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw malformed();
  return value as Record<string, unknown>;
}
function string(value: unknown): string {
  if (typeof value !== 'string') throw malformed();
  return value;
}
function id(value: unknown): string {
  const result = string(value);
  if (!result.trim()) throw malformed();
  return result;
}
function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') throw malformed();
  return value;
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw malformed();
  return value;
}
const optionalString = (value: unknown): string | null => value == null ? null : string(value);
const optionalNumber = (value: unknown): number | null => value == null ? null : number(value);
function optionalIsolation(value: unknown): LoopIsolationMode | undefined {
  if (value === undefined) return undefined;
  if (value === 'project_worktree' || value === 'sandbox_per_run') return value;
  throw malformed();
}

export function decodeLoopRunSnapshot(value: unknown): LoopRunSnapshot {
  const page = record(value), loop = record(page.loop), run = record(page.run), resume = record(page.resume);
  const phase = string(run.phase);
  if (!['queued', 'preparing', 'running', 'needs_human', 'settled'].includes(phase)) throw malformed();
  if (!Array.isArray(page.events) || page.events.length > 200) throw malformed();
  const pause = page.pause == null ? null : record(page.pause);
  const workspace = page.workspace == null ? null : record(page.workspace);
  const loopIsolation = optionalIsolation(loop.isolationMode);
  const runIsolation = optionalIsolation(run.isolationMode);
  return {
    loop: {
      id: id(loop.id), name: string(loop.name), goal: string(loop.goal), schedulePaused: bool(loop.schedulePaused),
      pauseSource: optionalString(loop.pauseSource), pauseReason: optionalString(loop.pauseReason),
      ...(loopIsolation !== undefined ? { isolationMode: loopIsolation } : {}),
      ...(loop.sandboxProfile !== undefined ? { sandboxProfile: optionalString(loop.sandboxProfile) } : {}),
    },
    run: {
      id: id(run.id), number: number(run.number), pursuitId: id(run.pursuitId), phase: phase as LoopRunSnapshot['run']['phase'],
      verdict: optionalString(run.verdict),
      outcome: optionalString(run.outcome), startedAtMs: optionalNumber(run.startedAtMs), endedAtMs: optionalNumber(run.endedAtMs), resumedBy: optionalString(run.resumedBy),
      ...(runIsolation !== undefined ? { isolationMode: runIsolation } : {}),
      ...(run.sandboxProfile !== undefined ? { sandboxProfile: optionalString(run.sandboxProfile) } : {}),
      ...(run.sandboxExportState !== undefined ? { sandboxExportState: optionalString(run.sandboxExportState) } : {}),
      ...(run.sandboxPatchPath !== undefined ? { sandboxPatchPath: optionalString(run.sandboxPatchPath) } : {}),
    },
    pause: pause ? {
      code: string(pause.code), title: string(pause.title), happened: string(pause.happened), issue: string(pause.issue), next: string(pause.next),
      detail: optionalString(pause.detail), occurredAtMs: optionalNumber(pause.occurredAtMs), awaitingInput: bool(pause.awaitingInput), question: optionalString(pause.question),
    } : null,
    events: page.events.map((value) => {
      const event = record(value);
      return { atMs: number(event.atMs), kind: string(event.kind), code: optionalString(event.code), text: string(event.text) };
    }),
    workspace: workspace ? {
      threadId: id(workspace.threadId), branch: string(workspace.branch), archived: bool(workspace.archived),
      conversationId: optionalString(workspace.conversationId),
    } : null,
    resume: { allowed: bool(resume.allowed), refusal: optionalString(resume.refusal), messageRequired: bool(resume.messageRequired) },
    summary: optionalString(page.summary),
    report: optionalString(page.report),
  };
}

export function decodeLoopResumeReceipt(value: unknown): LoopResumeReceipt {
  const receipt = record(value);
  const result = { runId: optionalString(receipt.runId), admitted: bool(receipt.admitted), reasonCode: optionalString(receipt.reasonCode) };
  if (result.admitted && !result.runId?.trim()) throw malformed();
  if (!result.admitted && !result.reasonCode) throw malformed();
  return result;
}
