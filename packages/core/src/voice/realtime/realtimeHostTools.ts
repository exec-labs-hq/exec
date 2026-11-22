/**
 * Tool schemas and usage helpers for `RealtimeHost` adapters over `/v1/voice/live`.
 */

import type { LiveToolSpec } from '../live/protocol.js';
import type { RealtimeToolCall, RealtimeToolName, RealtimeUsage, ToolTicket } from '../realtimeHost.js';

const VALID_TOOLS: Record<RealtimeToolName, true> = {
  start_task: true,
  update_task: true,
  cancel_task: true,
  answer_permission: true,
  wait_for_user: true,
};

export function isRealtimeToolName(name: string): name is RealtimeToolName {
  return Object.hasOwn(VALID_TOOLS, name);
}

export const DEFAULT_REALTIME_HOST_TOOLS: ReadonlyArray<LiveToolSpec> = [
  {
    name: 'start_task',
    description: 'Start a background task.',
    parameters: {
      type: 'object',
      properties: { title: { type: 'string' }, instruction: { type: 'string' } },
      required: ['title', 'instruction'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_task',
    description: 'Send follow-up instructions to a running task.',
    parameters: {
      type: 'object',
      properties: { task_id: { type: 'string' }, instruction: { type: 'string' } },
      required: ['task_id', 'instruction'],
      additionalProperties: false,
    },
  },
  {
    name: 'cancel_task',
    description: 'Cancel a running task.',
    parameters: {
      type: 'object',
      properties: { task_id: { type: 'string' } },
      required: ['task_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'answer_permission',
    description: 'Approve or deny a pending permission prompt.',
    parameters: {
      type: 'object',
      properties: { task_id: { type: 'string' }, approved: { type: 'boolean' } },
      required: ['task_id', 'approved'],
      additionalProperties: false,
    },
  },
  {
    name: 'wait_for_user',
    description: 'Stay silent on background noise.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
];

export function buildGeminiHostStartFrame(
  model: string,
  voice: string,
  instructions: string,
  tools: ReadonlyArray<LiveToolSpec>,
): Record<string, unknown> {
  return {
    type: 'session.start',
    session: {
      model,
      instructions,
      audio: { output: { voice } },
      ...(tools.length > 0 ? { tools: tools.map((tool) => ({ type: 'function', ...tool })) } : {}),
    },
  };
}

export function audioDurationUsage(seconds: number): RealtimeUsage {
  return {
    requestId: 'voice',
    inputTokens: 0,
    outputTokens: 0,
    cachedReadTokens: 0,
    audioInputTokens: 0,
    audioOutputTokens: 0,
    totalTokens: 0,
    audioInputMs: Math.round(seconds * 1000),
  };
}

export type ParsedRealtimeToolFrame =
  | { kind: 'function_call'; callId: string; name: string; rawArgs: string; immediateReply: boolean }
  | { kind: 'batch_completed' };

export function parseRealtimeToolFrame(frame: Record<string, unknown>): ParsedRealtimeToolFrame | null {
  if (frame.type === 'response.event') {
    const event = frame.event as Record<string, unknown> | undefined;
    if (event?.type === 'response.completed') return { kind: 'batch_completed' };
    if (event?.type === 'response.output_item.done') {
      return parseFunctionCallItem(event.item as Record<string, unknown> | undefined, false);
    }
    return null;
  }
  if (frame.type === 'response.output_item.done') {
    return parseFunctionCallItem(frame.item as Record<string, unknown> | undefined, true);
  }
  return null;
}

function parseFunctionCallItem(
  item: Record<string, unknown> | undefined,
  immediateReply: boolean,
): ParsedRealtimeToolFrame | null {
  if (item?.type !== 'function_call' || typeof item.call_id !== 'string' || typeof item.name !== 'string') return null;
  return {
    kind: 'function_call',
    callId: item.call_id,
    name: item.name,
    rawArgs: typeof item.arguments === 'string' ? item.arguments : '{}',
    immediateReply,
  };
}

export async function evaluateRealtimeToolCall(
  callId: string,
  name: string,
  rawArgs: string,
  onToolCall: ((call: RealtimeToolCall) => Promise<ToolTicket> | ToolTicket) | undefined,
): Promise<ToolTicket> {
  if (!isRealtimeToolName(name)) return { callId, accepted: false, reason: `unknown tool: ${name}` };
  let args: unknown;
  try {
    args = rawArgs.trim() ? JSON.parse(rawArgs) : {};
  } catch {
    return { callId, accepted: false, reason: 'invalid tool arguments' };
  }
  if (!onToolCall) return { callId, accepted: false, reason: 'no tool handler' };
  return await onToolCall({ name, callId, args } as RealtimeToolCall);
}
