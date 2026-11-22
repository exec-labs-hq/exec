/** Runs one function the delegate model called: start a task, or ask the desktop. Counted as pending work. */

import type { DesktopTools } from './DesktopTools.js';
import type { LiveCall } from './LiveCall.js';
import { taskAdmissionOutput } from './taskAdmission.js';
import type { ToolInvocation } from './ToolCalls.js';
import { CONFIG_TOOLS, GATED_TOOLS, ToolOrder } from './ToolOrder.js';
import { CONSOLE_TOOLS, START_TASK } from './tools.js';
import type { TurnActivity } from './TurnActivity.js';

export interface LiveToolContext {
  call: LiveCall;
  /** Still the current call: a stale call neither counts nor is counted. */
  isCurrent(): boolean;
  activity: TurnActivity;
  desktop: DesktopTools;
  recent(): string[];
  order?: ToolOrder;
  onToolCall?(call: { callId: string; name: string; args: Record<string, unknown> }): void;
}

const defaultOrders = new WeakMap<LiveCall, ToolOrder>();

function orderFor(ctx: LiveToolContext): ToolOrder {
  if (ctx.order) return ctx.order;
  let order = defaultOrders.get(ctx.call);
  if (!order) {
    order = new ToolOrder();
    defaultOrders.set(ctx.call, order);
  }
  return order;
}

export async function runLiveTool(ctx: LiveToolContext, invocation: ToolInvocation, signal: AbortSignal): Promise<unknown> {
  const counted = ctx.isCurrent();
  const epoch = ctx.activity.speechEpoch;
  const order = orderFor(ctx);
  if (counted) ctx.activity.toolStarted();
  try {
    if (CONFIG_TOOLS.has(invocation.name)) {
      return await order.runConfig(invocation.name, epoch, signal, () => ctx.desktop.ask(
        invocation.callId,
        () => ctx.onToolCall?.({ callId: invocation.callId, name: invocation.name, args: invocation.args }),
        signal,
      ));
    }
    if (GATED_TOOLS.has(invocation.name)) {
      if (order.hasPendingConfig && !(await order.waitForConfig(signal))) {
        return { ok: false, error: 'The call was cancelled.' };
      }
      if (signal.aborted) return { ok: false, error: 'The call was cancelled.' };
      const blocked = order.blockingError(invocation.name, epoch);
      if (blocked !== null) return { ok: false, error: blocked };
    }
    if (invocation.name === START_TASK) {
      const request = typeof invocation.args.request === 'string' ? invocation.args.request.trim() : '';
      if (request === '') return taskAdmissionOutput('empty');
      const delegation = { id: invocation.callId, offsetMs: 0, request, context: ctx.recent() };
      return taskAdmissionOutput(ctx.call.handleToolRequest(delegation, epoch));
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
