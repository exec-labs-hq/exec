/**
 * BrainPicker — full-screen provider/model picker. Uses the same rule-based
 * shell as the home screen so going back does not feel like a separate boxed app.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { createRequire } from 'node:module';
import { Box, Text, useInput } from 'ink';
import type { BrainKind } from '../../config.js';
import type { ModelInfo } from '../../providers/Provider.js';
import { Orb } from '../orb/Orb.js';
import { VoxWordmark } from '../shared/VoxWordmark.js';
import { clipText } from '../shared/text.js';
import { COLOR, GLYPH } from '../shared/theme.js';
import { useTerminalSize } from '../shared/useTerminalSize.js';

const require = createRequire(import.meta.url);
const CATALOG = require('../../providers/models.json') as ModelCatalog;

export interface BrainSelection {
  brain: BrainKind;
  model: string;
}

interface ModelCatalog {
  providers?: Partial<Record<BrainKind, ProviderEntry>>;
}

interface ProviderEntry {
  label: string;
  note: string;
  models: ModelInfo[];
}

interface ProviderOption {
  id: BrainKind;
  label: string;
  note: string;
}

const PROVIDERS: ProviderOption[] = (
  Object.entries(CATALOG.providers ?? {}) as Array<[BrainKind, ProviderEntry]>
).map(([id, entry]) => ({
  id,
  label: entry.label,
  note: entry.note,
}));

export function BrainPicker({
  onSelect,
  onBack,
}: {
  onSelect: (s: BrainSelection) => void;
  onBack?: () => void;
}) {
  const { cols, rows } = useTerminalSize();
  const width = Math.max(44, cols);
  const bodyRows = Math.max(8, rows - 5);
  const [column, setColumn] = useState<'provider' | 'model'>('provider');
  const [providerIndex, setProviderIndex] = useState(0);
  const [modelIndex, setModelIndex] = useState(0);
  const brain = PROVIDERS[providerIndex]?.id ?? 'anthropic';
  const models = useMemo(() => CATALOG.providers?.[brain]?.models ?? [], [brain]);

  useEffect(() => setModelIndex(0), [brain]);

  useInput((input, key) => {
    const activeCount = column === 'provider' ? PROVIDERS.length : models.length;
    if (input === 'b') {
      onBack?.();
      return;
    }
    if (key.tab || input === '\t') {
      setColumn((value) => (value === 'provider' ? 'model' : 'provider'));
      return;
    }
    if (key.leftArrow) {
      setColumn('provider');
      return;
    }
    if (key.rightArrow) {
      setColumn('model');
      return;
    }
    if (key.upArrow) {
      if (column === 'provider')
        setProviderIndex((i) => (i - 1 + PROVIDERS.length) % PROVIDERS.length);
      else setModelIndex((i) => (activeCount ? (i - 1 + activeCount) % activeCount : 0));
      return;
    }
    if (key.downArrow) {
      if (column === 'provider') setProviderIndex((i) => (i + 1) % PROVIDERS.length);
      else setModelIndex((i) => (activeCount ? (i + 1) % activeCount : 0));
      return;
    }
    if (key.return) {
      if (column === 'provider') {
        setColumn('model');
        return;
      }
      if (models[modelIndex]) onSelect({ brain, model: models[modelIndex].id });
    }
  });

  return (
    <Box flexDirection="column" width={width} height={Math.max(10, rows)}>
      <PickerHeader width={width} />
      <Box
        flexDirection="column"
        flexGrow={1}
        justifyContent="flex-start"
        width={width}
        height={bodyRows}
        paddingTop={2}
      >
        <VoxWordmark width={width} />
        <Box justifyContent="center" marginTop={2}>
          <Orb state="idle" width={Math.min(92, Math.max(44, width - 20))} height={8} />
        </Box>
        <Box justifyContent="center" marginTop={2}>
          <Box width={30} flexDirection="column" marginRight={4}>
            <Text color={COLOR.dim}>provider</Text>
            {PROVIDERS.map((provider, index) => (
              <PickerRow
                key={provider.id}
                active={column === 'provider' && index === providerIndex}
                selected={index === providerIndex}
                label={provider.label}
                note={provider.note}
                width={30}
              />
            ))}
          </Box>
          <Box width={46} flexDirection="column">
            <Text color={COLOR.dim}>model</Text>
            {models.map((model, index) => (
              <PickerRow
                key={model.id}
                active={column === 'model' && index === modelIndex}
                selected={index === modelIndex}
                label={model.label ?? model.id}
                note={modelNote(model)}
                width={46}
              />
            ))}
          </Box>
        </Box>
      </Box>
      <PickerComposer width={width} />
    </Box>
  );
}

function PickerHeader({ width }: { width: number }) {
  const left = '[b] back';
  const right = 'choose model';
  const leftWidth = Math.min(Math.max(12, left.length), Math.max(12, Math.floor(width / 2)));
  const rightWidth = Math.max(10, width - leftWidth);
  return (
    <Box flexDirection="column" width={width}>
      <Box width={width}>
        <Box width={leftWidth}>
          <Text color={COLOR.dim}>{left}</Text>
        </Box>
        <Box width={rightWidth} justifyContent="flex-end">
          <Text color={COLOR.dim}>{right}</Text>
        </Box>
      </Box>
      <Text color={COLOR.border}>{rule(width)}</Text>
    </Box>
  );
}

function PickerComposer({ width }: { width: number }) {
  return (
    <Box flexDirection="column" width={width}>
      <Text color={COLOR.border}>{rule(width)}</Text>
      <Box width={width} justifyContent="space-between">
        <Text color={COLOR.dim}>models.json</Text>
        <Text color={COLOR.dim}>↑/↓ move ←/→ column enter select</Text>
      </Box>
      <Box height={1}>
        <Text> </Text>
      </Box>
    </Box>
  );
}

function PickerRow({
  active,
  selected,
  label,
  note,
  width,
}: {
  active: boolean;
  selected: boolean;
  label: string;
  note: string;
  width: number;
}) {
  const prefix = active ? `${GLYPH.reasoningClosed} ` : selected ? `${GLYPH.pending} ` : '  ';
  const noteWidth = Math.min(18, Math.max(0, note.length));
  const labelWidth = Math.max(8, width - prefix.length - noteWidth - 3);
  return (
    <Box width={width} justifyContent="space-between">
      <Text color={active ? COLOR.accent : COLOR.primary}>
        {prefix}
        {clipText(label, labelWidth)}
      </Text>
      <Text color={COLOR.dim}>{clipText(note, noteWidth)}</Text>
    </Box>
  );
}

function modelNote(model: ModelInfo): string {
  if (model.note) return model.note;
  return model.contextWindow ? `${Math.round(model.contextWindow / 1000)}k ctx` : '';
}

function rule(width: number): string {
  return '─'.repeat(Math.max(1, width));
}
