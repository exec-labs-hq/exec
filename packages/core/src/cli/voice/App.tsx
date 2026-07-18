import React, { useEffect, useMemo, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
// The CLI sees the session ONLY through the client protocol (PLAN §3) —
// VoxSession implements SessionClient; no core internals may be reached here.
import type { SessionClient, Snapshot } from '../../protocol/client.js';
import type { DialogueController } from '../../voice/dialogue.js';
import { Orb } from '../orb/Orb.js';
import { PermissionGate } from './PermissionGate.js';
import { buildTranscriptMessages, Message, ReasoningBlock } from './Transcript.js';
import { enterFullscreen, exitFullscreen } from '../shared/fullscreen.js';
import { useTerminalSize } from '../shared/useTerminalSize.js';
import { VoxWordmark } from '../shared/VoxWordmark.js';
import { clipText } from '../shared/text.js';
import { COLOR, GLYPH, stateStyle } from '../shared/theme.js';

const HEADER_ROWS = 2;
const COMPOSER_ROWS = 3;

export function App({
  orch,
  voice,
  onBackToModel,
}: {
  orch: SessionClient;
  voice: DialogueController;
  onBackToModel?: () => void;
}) {
  const { exit } = useApp();
  const [s, setS] = useState<Snapshot>(orch.snapshot());
  const [showReasoning, setShowReasoning] = useState(false);
  const [scroll, setScroll] = useState(0); // message groups scrolled up from newest
  const { cols, rows } = useTerminalSize();
  const width = Math.max(44, cols);
  const bodyRows = Math.max(6, rows - HEADER_ROWS - COMPOSER_ROWS);
  const contentWidth = Math.max(36, width);
  const style = stateStyle(s.state);
  const model = s.model; // from the snapshot — kernel internals stay behind the seam
  const transcriptMessages = useMemo(() => buildTranscriptMessages(s.transcript), [s.transcript]);
  const hasTranscript = transcriptMessages.length > 0;
  const orbMode =
    !hasTranscript && (s.state === 'idle' || s.state === 'locked' || s.state === 'listening');
  const permissionRows = s.state === 'awaiting' && s.permission ? 6 : 0;
  const reasoningRows = s.currentTurn?.reasoning.length ? (showReasoning ? 5 : 1) : 0;
  const visibleTasks = s.tasks
    .filter((task) => task.state !== 'completed' || task.recentEvents.length > 0)
    .slice(-3);
  const taskRows = visibleTasks.length ? Math.min(5, visibleTasks.length * 2 + 1) : 0;
  const visibleMessageCount = Math.max(
    1,
    Math.floor((bodyRows - permissionRows - reasoningRows - taskRows) / 3),
  );
  const maxScroll = Math.max(0, transcriptMessages.length - visibleMessageCount);
  const effectiveScroll = Math.min(scroll, maxScroll);

  useEffect(() => setScroll(0), [s.transcript.length]);
  useEffect(() => {
    setScroll((v) => Math.min(v, maxScroll));
  }, [maxScroll]);

  useEffect(() => orch.subscribe(setS), [orch]);
  useEffect(() => {
    enterFullscreen();
    process.on('exit', exitFullscreen);
    process.on('SIGINT', exitFullscreen);
    return () => {
      process.off('exit', exitFullscreen);
      process.off('SIGINT', exitFullscreen);
      exitFullscreen();
    };
  }, []);

  useInput(
    (input, key) => {
      const working = s.state === 'thinking' || s.state === 'acting' || s.state === 'narrating';

      if (input === 'q' || (key.ctrl && input === 'c')) {
        voice.stop();
        void orch.interrupt();
        exit();
        return;
      }
      if (s.state === 'awaiting') {
        if (input === 'y') orch.respondPermission(true);
        else if (input === 'n') orch.respondPermission(false);
        return;
      }
      if (input === 'b' && !working && s.state !== 'listening' && s.state !== 'locked') {
        voice.stop();
        void orch.interrupt();
        onBackToModel?.();
        exit();
        return;
      }
      if (input === 'l') {
        if (voice.lockEnabled) voice.stopLock();
        else voice.startLock();
        return;
      }
      if (key.upArrow) return setScroll((v) => Math.min(v + 1, maxScroll));
      if (key.downArrow) return setScroll((v) => Math.max(v - 1, 0));
      if (key.pageUp) return setScroll((v) => Math.min(v + visibleMessageCount, maxScroll));
      if (key.pageDown) return setScroll((v) => Math.max(v - visibleMessageCount, 0));
      if (input === 'r') {
        setShowReasoning((v) => !v);
        return;
      }
      if (input === ' ') {
        if (voice.lockEnabled) voice.stopLock();
        else if (working) voice.bargeIn();
        else void voice.onTalkKey();
        return;
      }
      if (working) voice.bargeIn();
    },
    { isActive: Boolean(process.stdin.isTTY) },
  );

  const end = Math.max(0, transcriptMessages.length - effectiveScroll);
  const start = Math.max(0, end - visibleMessageCount);
  const shown = transcriptMessages.slice(start, end);
  const composerLeft = model;
  const hints =
    s.state === 'awaiting'
      ? '[y] yes  [n] no'
      : voice.lockEnabled
        ? '[l/space] unlock'
        : '[space] send  [l] lock';

  return (
    <Box flexDirection="column" width={width} height={Math.max(10, rows)}>
      <Header
        state={s.state}
        stateText={style.word}
        stateGlyph={style.glyph}
        stateColor={style.color}
        width={width}
      />

      <Box flexDirection="column" flexGrow={1} justifyContent="flex-end" overflow="hidden">
        {orbMode ? (
          <OrbBody state={s.state} width={contentWidth} bodyRows={bodyRows} />
        ) : (
          <Box flexDirection="column" width={contentWidth}>
            {start > 0 && (
              <Box marginLeft={2}>
                <Text color={COLOR.dim}>↑ {start} more above</Text>
              </Box>
            )}
            {shown.map((message, index) => (
              <Message
                key={message.id}
                message={message}
                width={contentWidth}
                marginTop={index === 0 && start === 0 ? 0 : 1}
              />
            ))}
            <ReasoningBlock
              lines={s.currentTurn?.reasoning ?? []}
              open={showReasoning}
              width={contentWidth}
            />
            <TaskBlock tasks={visibleTasks} width={contentWidth} />
            {s.state === 'awaiting' && s.permission && (
              <Box marginTop={1} justifyContent="center">
                <PermissionGate req={s.permission} />
              </Box>
            )}
            {effectiveScroll > 0 && (
              <Box marginLeft={2}>
                <Text color={COLOR.dim}>↓ {effectiveScroll} below - end to bottom</Text>
              </Box>
            )}
          </Box>
        )}
      </Box>

      <Composer
        left={composerLeft}
        caption=""
        hints={hints}
        stateColor={style.color}
        width={width}
      />
    </Box>
  );
}

function TaskBlock({ tasks, width }: { tasks: Snapshot['tasks']; width: number }) {
  if (tasks.length === 0) return null;
  const contentWidth = Math.max(16, width - 6);
  return (
    <Box flexDirection="column" width={width} marginTop={1} marginLeft={2}>
      <Text color={COLOR.dim}>tasks</Text>
      {tasks.map((task) => {
        const latest = task.recentEvents.at(-1);
        const icon = taskIcon(task.state);
        const summary = latest?.summary || task.summary;
        const detail = latest?.detail || task.detail || '';
        return (
          <Box key={task.id} flexDirection="column" width={contentWidth} marginTop={0}>
            <Text color={taskColor(task.state)}>
              {icon} {task.state} · {task.phase} · {clipText(summary, Math.max(8, contentWidth - 12))}
            </Text>
            {detail && (
              <Text color={COLOR.dim}>
                {'  '}
                {clipText(detail, Math.max(8, contentWidth - 2))}
              </Text>
            )}
          </Box>
        );
      })}
    </Box>
  );
}

function taskIcon(state: Snapshot['tasks'][number]['state']): string {
  if (state === 'completed') return GLYPH.ok;
  if (state === 'failed' || state === 'blocked') return GLYPH.error;
  if (state === 'cancelled') return '×';
  if (state === 'waiting_for_permission') return GLYPH.permission;
  return '▸';
}

function taskColor(state: Snapshot['tasks'][number]['state']): string | undefined {
  if (state === 'completed') return COLOR.success;
  if (state === 'failed' || state === 'blocked') return COLOR.error;
  if (state === 'waiting_for_permission') return COLOR.warn;
  if (state === 'cancelled') return COLOR.dim;
  return COLOR.accent;
}

function Header({
  state,
  stateText,
  stateGlyph,
  stateColor,
  width,
}: {
  state: Snapshot['state'];
  stateText: string;
  stateGlyph: string;
  stateColor: string | undefined;
  width: number;
}) {
  const canSwitchModel = state === 'idle' || state === 'error';
  const controls = canSwitchModel ? '[b] back  [q] quit' : '[q] quit';
  const leftWidth = Math.min(Math.max(12, controls.length), Math.max(12, Math.floor(width / 2)));
  const rightWidth = Math.max(10, width - leftWidth);
  return (
    <Box flexDirection="column" width={width}>
      <Box width={width}>
        <Box width={leftWidth}>
          <Text color={COLOR.dim}>{controls}</Text>
        </Box>
        <Box width={rightWidth} justifyContent="flex-end">
          <Text color={stateColor} bold>
            {stateGlyph} {stateText}
          </Text>
        </Box>
      </Box>
      <Text color={COLOR.border}>{rule(width)}</Text>
    </Box>
  );
}

function OrbBody({
  state,
  width,
  bodyRows,
}: {
  state: Snapshot['state'];
  width: number;
  bodyRows: number;
}) {
  const orbHeight = clampRows(bodyRows - 8, 8, 17);
  const orbWidth = Math.max(38, Math.min(width, 92));
  return (
    <Box
      flexDirection="column"
      alignItems="center"
      justifyContent="flex-start"
      width={width}
      height={bodyRows}
      paddingTop={2}
    >
      <VoxWordmark width={width} />
      <Box marginTop={2}>
        <Orb state={state} width={orbWidth} height={orbHeight} />
      </Box>
    </Box>
  );
}

function Composer({
  left,
  caption: captionText,
  hints,
  stateColor,
  width,
}: {
  left: string;
  caption: string;
  hints: string;
  stateColor: string | undefined;
  width: number;
}) {
  const leftWidth = Math.min(Math.max(12, left.length), Math.max(12, width - 10));
  const hintsWidth = Math.min(Math.max(10, hints.length), Math.max(10, width - leftWidth - 10));
  const captionWidth = Math.max(8, width - leftWidth - hintsWidth - 4);
  return (
    <Box flexDirection="column" width={width}>
      <Text color={COLOR.border}>{rule(width)}</Text>
      <Box width={width} justifyContent="space-between">
        <Box width={leftWidth}>
          <Text color={stateColor}>{clipText(left, leftWidth)}</Text>
        </Box>
        <Box width={captionWidth}>
          <Text color={COLOR.dim}>{clipText(captionText, captionWidth)}</Text>
        </Box>
        <Text color={COLOR.dim}>{clipText(hints, hintsWidth)}</Text>
      </Box>
      <Box height={1}>
        <Text> </Text>
      </Box>
    </Box>
  );
}

function rule(width: number): string {
  return '─'.repeat(Math.max(1, width));
}

function clampRows(value: number, min: number, max: number): number {
  const safeMax = Math.max(1, max);
  const safeMin = Math.min(min, safeMax);
  return Math.max(safeMin, Math.min(safeMax, value));
}
