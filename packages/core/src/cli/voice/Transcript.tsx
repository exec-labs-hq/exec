import React from 'react';
import { Box, Text } from 'ink';
import type { ToolLine, TranscriptItem } from '../../protocol/client.js';
import { COLOR, GLYPH, SPINNER_FRAMES } from '../shared/theme.js';
import { clipText } from '../shared/text.js';

const LEFT_MARGIN = 2;
const ROLE_WIDTH = 4;
const ROLE_GAP = 2;
const TOOL_NAME_WIDTH = 11;

export type ToolRowState = 'pending' | 'running' | 'done' | 'failed' | 'gated';

export interface DisplayTool {
  id: string;
  name: string;
  args: string;
  state: ToolRowState;
  status: string;
}

export interface DisplayMessage {
  id: string;
  role: 'you' | 'vox' | 'system';
  body: string;
  tools: DisplayTool[];
}

export function buildTranscriptMessages(items: TranscriptItem[]): DisplayMessage[] {
  const messages: DisplayMessage[] = [];
  let activeVox: DisplayMessage | null = null;

  for (const item of items) {
    if (item.kind === 'you') {
      const msg: DisplayMessage = { id: item.id, role: 'you', body: item.text, tools: [] };
      messages.push(msg);
      activeVox = null;
      continue;
    }

    if (item.kind === 'vox') {
      const msg: DisplayMessage = { id: item.id, role: 'vox', body: item.text, tools: [] };
      messages.push(msg);
      activeVox = msg;
      continue;
    }

    if (item.kind === 'tool') {
      if (!activeVox) {
        activeVox = { id: `${item.id}:vox`, role: 'vox', body: '', tools: [] };
        messages.push(activeVox);
      }
      activeVox.tools.push(parseTranscriptTool(item));
      continue;
    }

    if (item.kind === 'result' || item.kind === 'error') {
      const lastTool = activeVox?.tools.at(-1);
      if (lastTool && (lastTool.state === 'pending' || lastTool.state === 'running')) {
        lastTool.state = item.kind === 'error' ? 'failed' : 'done';
        lastTool.status =
          item.kind === 'error' ? `${GLYPH.error} ${item.text}` : `${GLYPH.ok} ${item.text}`;
      } else {
        messages.push({
          id: item.id,
          role: 'vox',
          body: item.text,
          tools: [],
        });
        activeVox = messages.at(-1) ?? null;
      }
      continue;
    }

    messages.push({ id: item.id, role: 'system', body: item.text, tools: [] });
    activeVox = null;
  }

  return messages;
}

export function liveTools(tools: ToolLine[]): DisplayTool[] {
  return tools.map((tool) => ({
    id: tool.id,
    name: tool.name || 'tool',
    args: formatArgs(tool.args),
    state: tool.status === 'pending' ? 'running' : tool.status === 'failed' ? 'failed' : 'done',
    status:
      tool.status === 'pending'
        ? `${SPINNER_FRAMES[1]} running`
        : tool.status === 'failed'
          ? `${GLYPH.error} ${tool.summary || 'failed'}`
          : `${GLYPH.ok} ${tool.summary || 'done'}`,
  }));
}

export function Message({
  message,
  width,
  marginTop = 1,
}: {
  message: DisplayMessage;
  width: number;
  marginTop?: number;
}) {
  const isUser = message.role === 'you';
  const isSystem = message.role === 'system';
  const role = isSystem ? '' : message.role;
  const contentWidth = Math.max(12, width - LEFT_MARGIN - ROLE_WIDTH - ROLE_GAP - 2);

  return (
    <Box flexDirection="column" width={width} marginTop={marginTop}>
      <Box width={width}>
        <Box width={ROLE_WIDTH} marginLeft={LEFT_MARGIN} justifyContent="flex-end" flexShrink={0}>
          <Text dimColor={isUser || isSystem} color={isUser || isSystem ? undefined : COLOR.accent}>
            {role}
          </Text>
        </Box>
        <Box width={ROLE_GAP} flexShrink={0}>
          <Text> </Text>
        </Box>
        <Box flexDirection="column" width={contentWidth} flexShrink={1}>
          {message.body ? (
            <Text wrap="wrap" color={isSystem ? COLOR.dim : COLOR.primary}>
              {message.body}
            </Text>
          ) : null}
          {message.tools.map((tool) => (
            <ToolRow key={tool.id} tool={tool} width={contentWidth} />
          ))}
        </Box>
      </Box>
    </Box>
  );
}

export function ToolRow({ tool, width }: { tool: DisplayTool; width: number }) {
  const statusColor = toolStatusColor(tool.state);
  const leftReserve = 2 + TOOL_NAME_WIDTH + 2;
  const statusWidth = Math.min(24, Math.max(8, tool.status.length));
  const argsWidth = Math.max(6, width - leftReserve - statusWidth - 2);

  return (
    <Box width={width} justifyContent="space-between">
      <Box>
        <Text color={tool.state === 'pending' ? COLOR.dim : COLOR.accent}>
          {toolIcon(tool.state)}{' '}
        </Text>
        <Text>{clipText(tool.name, TOOL_NAME_WIDTH).padEnd(TOOL_NAME_WIDTH)}</Text>
        <Text> </Text>
        <Text color={COLOR.dim}>{clipText(tool.args, argsWidth)}</Text>
      </Box>
      <Text color={statusColor}>{clipText(tool.status, statusWidth)}</Text>
    </Box>
  );
}

export function ReasoningBlock({
  lines,
  open,
  width,
}: {
  lines: string[];
  open: boolean;
  width: number;
}) {
  if (lines.length === 0) return null;
  const contentWidth = Math.max(12, width - LEFT_MARGIN - ROLE_WIDTH - ROLE_GAP - 2);
  return (
    <Box flexDirection="column" width={width}>
      <Box
        marginLeft={LEFT_MARGIN + ROLE_WIDTH + ROLE_GAP}
        width={contentWidth}
        justifyContent="space-between"
      >
        <Text color={COLOR.dim}>
          {open ? GLYPH.reasoningOpen : GLYPH.reasoningClosed} reasoning
        </Text>
        <Text color={COLOR.dim}>[r] {open ? 'hide' : 'show'}</Text>
      </Box>
      {open &&
        lines.slice(-4).map((line, index) => (
          <Box
            key={`${index}-${line}`}
            marginLeft={LEFT_MARGIN + ROLE_WIDTH + ROLE_GAP}
            width={contentWidth}
          >
            <Text color={COLOR.dim}>│ {clipText(line, Math.max(8, contentWidth - 2))}</Text>
          </Box>
        ))}
    </Box>
  );
}

function parseTranscriptTool(item: TranscriptItem): DisplayTool {
  const trimmed = item.text.trim();
  const [name = 'tool', ...rest] = trimmed.split(/\s+/);
  return {
    id: item.id,
    name,
    args: rest.join(' '),
    state: 'running',
    status: `${SPINNER_FRAMES[1]} running`,
  };
}

function formatArgs(args: Record<string, unknown>): string {
  return Object.entries(args)
    .slice(0, 3)
    .map(([key, value]) => `${key}: ${formatValue(value)}`)
    .join(', ');
}

function formatValue(value: unknown): string {
  if (typeof value === 'string')
    return JSON.stringify(value.length > 80 ? `${value.slice(0, 79)}...` : value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value == null) return 'null';
  return JSON.stringify(value);
}

function toolIcon(state: ToolRowState): string {
  if (state === 'pending') return GLYPH.pending;
  return GLYPH.tool;
}

function toolStatusColor(state: ToolRowState): string | undefined {
  if (state === 'done') return COLOR.success;
  if (state === 'failed') return COLOR.error;
  if (state === 'gated') return COLOR.warn;
  if (state === 'pending') return COLOR.dim;
  return COLOR.accent;
}
