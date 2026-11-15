/** Runs one function the delegate model called: start a task, or ask the desktop. Counted as pending work. */

import type { DesktopTools } from './DesktopTools.js';
import type { LiveCall } from './LiveCall.js';
import { taskAdmissionOutput } from './taskAdmission.js';
import type { ToolInvocation } from './ToolCalls.js';
import { CONSOLE_TOOLS, START_TASK } from './tools.js';
import type { TurnActivity } from './TurnActivity.js';

export interface LiveToolContext {
  call: LiveCall;
  /** Still the current call: a stale call neither counts nor is counted. */
  isCurrent(): boolean;
  activity: TurnActivity;
  desktop: DesktopTools;
  recent(): string[];
  onToolCall?(call: { callId: string; name: string; args: Record<string, unknown> }): void;
}

export async function runLiveTool(ctx: LiveToolContext, invocation: ToolInvocation, signal: AbortSignal): Promise<unknown> {
  const counted = ctx.isCurrent();
  if (counted) ctx.activity.toolStarted();
  try {
    if (invocation.name === START_TASK) {
      const request = typeof invocation.args.request === 'string' ? invocation.args.request.trim() : '';
      if (request === '') return taskAdmissionOutput('empty');
      if (!ctx.call.claimToolRequest(request, ctx.activity.speechEpoch)) return taskAdmissionOutput('duplicate');
      const delegation = { id: invocation.callId, offsetMs: 0, request, context: ctx.recent() };
      return taskAdmissionOutput(ctx.call.handle(delegation));
    }
    if (!CONSOLE_TOOLS.has(invocation.name)) return { ok: false, error: 'There is no such function.' };
    return await ctx.desktop.ask(
      invocation.callId,
      () => ctx.onToolCall?.({ callId: invocation.callId, name: invocation.name, args: invocation.args }),
      signal,
    );
  } finally {
    if (counted && ctx.isCurrent()) ctx.activity.toolEnded();
  }
}
