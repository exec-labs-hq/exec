import React from 'react';
import { Box, Text } from 'ink';
import type { CurrentTurn } from '../../protocol/client.js';
import { COLOR, GLYPH } from '../shared/theme.js';

export function Reasoning({ turn, show }: { turn: CurrentTurn | null; show: boolean }) {
  if (!show || !turn || turn.reasoning.length === 0) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      {turn.reasoning.slice(-4).map((r, i) => (
        <Text key={`${turn.turnId}-${i}`} color={COLOR.dim}>
          {GLYPH.pending} {r.slice(0, 120)}
        </Text>
      ))}
    </Box>
  );
}
