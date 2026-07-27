import React from 'react';
import { Box, Text } from 'ink';
import type { CurrentTurn, ToolLine, ExecState } from '../../protocol/client.js';
import { COLOR, GLYPH } from '../shared/theme.js';
import { clipText } from '../shared/text.js';

type FlowKind = 'you' | 'tool' | 'result' | 'exec' | 'system';

interface FlowLine {
  kind: FlowKind;
  label: string;
  text: string;
}

export function caption(turn: CurrentTurn | null, partial: string, state: ExecState): string {
  if (state === 'listening') return partial || 'listening';
  const lastSpoken = turn?.spoken.at(-1)?.text;
  if (state === 'narrating' && lastSpoken) return `“${lastSpoken}”`;
  if ((state === 'thinking' || state === 'acting') && turn?.utterance)
    return `working on “${turn.utterance}”`;
  if (turn) return 'latest turn';
  return 'tap [space] and speak';
}

export function TurnFlow({
  turn,
  state,
  partial,
  width,
  maxRows,
}: {
  turn: CurrentTurn | null;
  state: ExecState;
  partial: string;
  width: number;
  maxRows: number;
}) {
  const lines = buildFlow(turn, state, partial, maxRows);
  const contentWidth = Math.max(20, width - 14);
  if (!hasTurnFlow(turn, state)) {
    return (
      <Box width={width} marginTop={1} justifyContent="center">
        <Text color={COLOR.dim}>{clipText(lines[0]?.text ?? '', width)}</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" width={width} marginTop={1}>
      {lines.map((line, i) => (
        <Text key={`${line.kind}-${line.label}-${i}`}>
          <Text color={flowColor(line.kind)} bold>
            {flowGlyph(line.kind)} {line.label.padEnd(6)}
          </Text>
          <Text color={COLOR.dim}>│ </Text>
          <Text color={line.kind === 'system' ? COLOR.dim : COLOR.primary}>
            {clipText(line.text, contentWidth)}
          </Text>
        </Text>
      ))}
    </Box>
  );
}

function buildFlow(
  turn: CurrentTurn | null,
  state: ExecState,
  partial: string,
  maxRows: number,
): FlowLine[] {
  if (state === 'listening') {
    return [{ kind: 'you', label: 'you', text: partial || 'listening...' }];
  }
  if (!turn) {
    return [
      {
        kind: 'system',
        label: 'ready',
        text: 'press [space], speak, then press [space] again to send',
      },
    ];
  }

  const lines: FlowLine[] = [{ kind: 'you', label: 'you', text: turn.utterance }];
  for (const tool of turn.tools) {
    lines.push({ kind: 'tool', label: 'tool', text: formatToolCall(tool) });
    lines.push({
      kind: tool.status === 'failed' ? 'tool' : 'result',
      label: tool.status,
      text: toolSummary(tool),
    });
    for (const detail of toolDetails(tool).slice(0, 2)) {
      lines.push({ kind: 'system', label: 'out', text: detail });
    }
  }
  for (const spoken of turn.spoken) {
    lines.push({ kind: 'exec', label: 'exec', text: spoken.text });
  }
  if (lines.length <= maxRows) return lines;
  return [lines[0], ...lines.slice(-(maxRows - 1))];
}

function hasTurnFlow(turn: CurrentTurn | null, state: ExecState): boolean {
  return state === 'listening' || turn !== null;
}

function flowColor(kind: FlowKind): string | undefined {
  switch (kind) {
    case 'you':
      return COLOR.accent;
    case 'tool':
      return COLOR.warn;
    case 'result':
      return COLOR.success;
    case 'exec':
      return COLOR.primary;
    case 'system':
      return COLOR.dim;
  }
}

function flowGlyph(kind: FlowKind): string {
  switch (kind) {
    case 'you':
      return GLYPH.you;
    case 'tool':
      return GLYPH.tool;
    case 'result':
      return GLYPH.ok;
    case 'exec':
      return GLYPH.narration;
    case 'system':
      return GLYPH.pending;
  }
}

function formatToolCall(tool: ToolLine): string {
  const args = Object.entries(tool.args)
    .slice(0, 3)
    .map(([key, value]) => `${key}: ${formatValue(value)}`)
    .join(', ');
  return args ? `${tool.name || 'tool'}  ${args}` : tool.name || 'tool';
}

function toolSummary(tool: ToolLine): string {
  if (tool.status === 'pending') return `${tool.name || 'tool'} is running`;
  if (tool.summary) return tool.summary;
  return tool.status === 'ok'
    ? `${tool.name || 'tool'} completed`
    : `${tool.name || 'tool'} failed`;
}

function toolDetails(tool: ToolLine): string[] {
  return rawText(tool.raw)
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .filter((line) => line !== tool.summary)
    .slice(0, 4);
}

function rawText(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw)) {
    return raw
      .map((block) => {
        if (typeof block === 'string') return block;
        if (block && typeof block === 'object' && 'text' in block) return String(block.text ?? '');
        return '';
      })
      .filter(Boolean)
      .join('\n')
      .trim();
  }
  if (raw && typeof raw === 'object') return JSON.stringify(raw);
  return '';
}

function formatValue(value: unknown): string {
  if (typeof value === 'string')
    return JSON.stringify(value.length > 80 ? `${value.slice(0, 79)}…` : value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value == null) return 'null';
  return JSON.stringify(value);
}
