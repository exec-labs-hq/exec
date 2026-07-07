/**
 * ModelPicker — choose a brain model (capable) and a narration model (fast)
 * from the provider's model list (impl guide §10 step 3). Arrow keys + enter.
 */

import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import type { ModelInfo } from '../providers/Provider.js';
import { COLOR, GLYPH } from '../cli/shared/theme.js';

export function ModelPicker({
  models,
  onDone,
}: {
  models: ModelInfo[];
  onDone: (sel: { brainModel: string; narrationModel: string }) => void;
}) {
  const [phase, setPhase] = useState<'brain' | 'narration'>('brain');
  const [idx, setIdx] = useState(0);
  const [brain, setBrain] = useState('');

  useInput((_input, k) => {
    if (models.length === 0) return;
    if (k.upArrow) setIdx((i) => (i - 1 + models.length) % models.length);
    else if (k.downArrow) setIdx((i) => (i + 1) % models.length);
    else if (k.return) {
      const chosen = models[idx]?.id ?? '';
      if (phase === 'brain') {
        setBrain(chosen);
        setPhase('narration');
        setIdx(models.length - 1); // default narration to the fastest (last)
      } else {
        onDone({ brainModel: brain, narrationModel: chosen });
      }
    }
  });

  return (
    <Box flexDirection="column">
      <Text color={COLOR.accent} bold>
        VOX setup · choose your {phase === 'brain' ? 'brain model' : 'narration model'}
      </Text>
      <Box flexDirection="column" marginTop={1}>
        {models.length === 0 && <Text color={COLOR.dim}> loading models...</Text>}
        {models.map((m, i) => {
          const active = i === idx;
          return (
            <Text key={m.id} color={active ? COLOR.accent : COLOR.primary}>
              {active ? `${GLYPH.reasoningClosed} ` : '  '}
              {m.label ?? m.id}
              <Text color={COLOR.dim}> {modelNote(m.label ?? m.id, i)}</Text>
            </Text>
          );
        })}
      </Box>
      <Text color={COLOR.dim}>↑/↓ move enter continue</Text>
    </Box>
  );
}

function modelNote(label: string, index: number): string {
  const normalized = label.toLowerCase();
  if (normalized.includes('sonnet') || index === 1) return 'balanced';
  if (normalized.includes('opus')) return 'most capable';
  if (normalized.includes('haiku') || normalized.includes('mini')) return 'fastest';
  return '';
}
