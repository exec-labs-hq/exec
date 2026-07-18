/**
 * Live Host frame contract.
 *
 * The Live Host model authors user-facing speech and proposes one structured
 * control action. Runtime code validates and executes the control action, but
 * does not invent spoken wording.
 */

import {
  LIVE_HOST_INTENTS,
  type LiveHostDecision,
  type LiveHostIntent,
} from './intent.js';

export interface LiveHostControlFrame {
  intent: LiveHostIntent;
  confidence: number;
  taskId?: string;
  workerInstruction?: string;
  permissionApproved?: boolean;
  needsWorker?: boolean;
  needsQuickAction?: boolean;
}

export interface LiveHostFrameResult {
  control: LiveHostControlFrame;
  speech: string | null;
}

/** Convert a validated frame result into the existing decision shape. */
export function frameControlToDecision(frame: LiveHostControlFrame): LiveHostDecision {
  const decision: LiveHostDecision = {
    intent: frame.intent,
    confidence: frame.confidence,
  };
  if (frame.taskId) decision.taskId = frame.taskId;
  if (frame.workerInstruction) decision.workerInstruction = frame.workerInstruction;
  if (typeof frame.permissionApproved === 'boolean') {
    decision.permissionApproved = frame.permissionApproved;
  }
  if (typeof frame.needsWorker === 'boolean') decision.needsWorker = frame.needsWorker;
  if (typeof frame.needsQuickAction === 'boolean') {
    decision.needsQuickAction = frame.needsQuickAction;
  }
  return decision;
}

/** Parse model text into a speech/control result. */
export function parseLiveHostFrameText(text: string): LiveHostFrameResult | null {
  const trimmed = stripFence(text.trim());
  if (!trimmed) return null;

  const parsed = parseJson(trimmed);
  if (parsed !== null) return parseLiveHostFrameValue(parsed);

  const frames = parseJsonLines(trimmed);
  return frames.length > 0 ? parseLiveHostFrameValue(frames) : null;
}

/** Validate unknown JSON into the runtime-safe frame shape. */
export function parseLiveHostFrameValue(value: unknown): LiveHostFrameResult | null {
  if (Array.isArray(value)) return parseFrameArray(value);
  if (!isRecord(value)) return null;

  const controlValue = isRecord(value.control) ? value.control : value;
  const control = parseControl(controlValue);
  if (!control) return null;

  const speech = parseSpeech(value.speech);
  return { control, speech };
}

function parseFrameArray(value: readonly unknown[]): LiveHostFrameResult | null {
  let control: LiveHostControlFrame | null = null;
  let speech: string | null = null;

  for (const item of value) {
    if (!isRecord(item)) continue;
    if (item.type === 'control') {
      control = parseControl(item);
      continue;
    }
    if (item.type === 'speech') {
      speech = parseSpeech(item.text ?? item.speech) ?? speech;
    }
  }

  return control ? { control, speech } : null;
}

function parseControl(value: Record<string, unknown>): LiveHostControlFrame | null {
  if (!isLiveHostIntent(value.intent)) return null;
  const confidence = confidenceOf(value.confidence);
  const control: LiveHostControlFrame = {
    intent: value.intent,
    confidence,
  };

  if (typeof value.taskId === 'string' && value.taskId.trim()) {
    control.taskId = compactLine(value.taskId, 120);
  }
  if (typeof value.workerInstruction === 'string' && value.workerInstruction.trim()) {
    control.workerInstruction = compactLine(value.workerInstruction, 1000);
  }
  if (typeof value.permissionApproved === 'boolean') {
    control.permissionApproved = value.permissionApproved;
  }
  if (typeof value.needsWorker === 'boolean') control.needsWorker = value.needsWorker;
  if (typeof value.needsQuickAction === 'boolean') {
    control.needsQuickAction = value.needsQuickAction;
  }

  return normalizeControl(control);
}

function normalizeControl(control: LiveHostControlFrame): LiveHostControlFrame {
  const normalized = { ...control };
  if (normalized.intent === 'new_task' || normalized.intent === 'modify_task') {
    normalized.needsWorker = true;
  }
  if (normalized.intent === 'quick_action') {
    normalized.needsWorker = false;
    normalized.needsQuickAction = true;
  }
  if (
    normalized.intent === 'direct_answer' ||
    normalized.intent === 'answer_permission' ||
    normalized.intent === 'cancel_task' ||
    normalized.intent === 'clarify' ||
    normalized.intent === 'side_question' ||
    normalized.intent === 'keep_listening' ||
    normalized.intent === 'stop_speaking'
  ) {
    normalized.needsWorker = false;
  }
  return normalized;
}

function parseSpeech(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const line = compactLine(value, 320);
  return line || null;
}

function parseJson(value: string): unknown | null {
  try {
    return JSON.parse(value);
  } catch {
    const start = value.indexOf('{');
    const end = value.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(value.slice(start, end + 1));
    } catch {
      return null;
    }
  }
}

function parseJsonLines(value: string): unknown[] {
  const frames: unknown[] = [];
  for (const line of value.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = parseJson(trimmed);
    if (parsed !== null) frames.push(parsed);
  }
  return frames;
}

function stripFence(value: string): string {
  return value.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
}

function confidenceOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0.75;
  return Math.max(0, Math.min(1, value));
}

function isLiveHostIntent(value: unknown): value is LiveHostIntent {
  return typeof value === 'string' && LIVE_HOST_INTENTS.includes(value as LiveHostIntent);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function compactLine(value: string, max: number): string {
  const line = value.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, Math.max(0, max - 3))}...` : line;
}
