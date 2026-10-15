#!/usr/bin/env node
// scripts/agents/canvas-trajectory-audit.mjs
// Measures one agent session that used the Exec Canvas tools, from a Codex rollout (.jsonl).
// Usage: canvas-trajectory-audit.mjs <rollout.jsonl>   (exit 1 when a criterion fails)
// It reads the session log that already exists, so no telemetry is added to the app.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Acceptance for the canvas flow: no wasted calls, a visible first render soon, and a short session. */
export const CRITERIA = { maxFailures: 0, maxSecondsToFirstRender: 30, maxCanvasCalls: 40 };

const CALL_TYPES = new Set(['function_call', 'custom_tool_call']);
const OUTPUT_TYPES = new Set(['function_call_output', 'custom_tool_call_output']);
const CANVAS_CALL = /mcp__exec__(canvas_[a-z_]+)\(/g;
const FAILURE = /"code":"([a-z_]+)","message":"((?:[^"\\]|\\.)*)"/g; // a JSON string, escapes included
const IS_ERROR = /"isError":\s*true/g;

/** The message as the agent read it, not as it sits escaped in the log. */
function unescapeJson(text) {
  try {
    return JSON.parse(`"${text}"`);
  } catch {
    return text;
  }
}

const textOf = (output) =>
  typeof output === 'string'
    ? output
    : (output ?? []).map((item) => (item?.type === 'input_text' ? item.text : '')).join('\n');

/** @param {string[]} lines rollout lines. @returns the session's canvas metrics. */
export function auditRollout(lines) {
  const calls = {};
  const failures = {};
  let failed = 0;
  let largestOutput = 0;
  let openedAt;
  let firstRenderAt;
  for (const line of lines) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    const payload = entry.payload ?? {};
    const at = Date.parse(entry.timestamp ?? '') || undefined;
    if (CALL_TYPES.has(payload.type)) {
      for (const [, name] of (payload.arguments ?? payload.input ?? '').matchAll(CANVAS_CALL)) {
        calls[name] = (calls[name] ?? 0) + 1;
        if (name === 'canvas_open') openedAt ??= at;
        if (name === 'canvas_render_jsx') firstRenderAt ??= at;
      }
    } else if (OUTPUT_TYPES.has(payload.type)) {
      const text = textOf(payload.output);
      largestOutput = Math.max(largestOutput, text.length);
      failed += (text.match(IS_ERROR) ?? []).length;
      for (const [, code, message] of text.matchAll(FAILURE)) {
        const key = `${code}: ${unescapeJson(message).slice(0, 90)}`;
        failures[key] = (failures[key] ?? 0) + 1;
      }
    }
  }
  const canvasCalls = Object.values(calls).reduce((sum, count) => sum + count, 0);
  const secondsToFirstRender =
    openedAt && firstRenderAt ? Math.round((firstRenderAt - openedAt) / 100) / 10 : undefined;
  return { canvasCalls, schemaCalls: calls.canvas_tool_schema ?? 0, failed, failures, secondsToFirstRender, largestOutput, calls };
}

/** Each criterion with whether this session meets it. A missing timing is a failure, never a pass. */
export function verdict(metrics, criteria = CRITERIA) {
  return [
    ['failed calls', metrics.failed, metrics.failed <= criteria.maxFailures],
    ['seconds from open to first render call', metrics.secondsToFirstRender, metrics.secondsToFirstRender !== undefined && metrics.secondsToFirstRender <= criteria.maxSecondsToFirstRender],
    ['canvas calls', metrics.canvasCalls, metrics.canvasCalls <= criteria.maxCanvasCalls],
  ];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: canvas-trajectory-audit.mjs <rollout.jsonl>');
    process.exit(2);
  }
  const metrics = auditRollout(readFileSync(file, 'utf8').split('\n'));
  const rows = verdict(metrics);
  for (const [label, value, ok] of rows) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}: ${value ?? 'n/a'}`);
  console.log(`tool_schema calls: ${metrics.schemaCalls}   largest output: ${metrics.largestOutput} chars`);
  for (const [key, count] of Object.entries(metrics.failures).sort((a, b) => b[1] - a[1])) console.log(`  x${count} ${key}`);
  process.exit(rows.every(([, , ok]) => ok) ? 0 : 1);
}
