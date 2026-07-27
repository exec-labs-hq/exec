import React from 'react';
import { Box, Text } from 'ink';
import { COLOR } from './theme.js';
import { clipText } from './text.js';

const EXEC_WORDMARK = [
  '██╗   ██╗ ██████╗ ██╗  ██╗',
  '██║   ██║██╔═══██╗╚██╗██╔╝',
  '██║   ██║██║   ██║ ╚███╔╝ ',
  '╚██╗ ██╔╝██║   ██║ ██╔██╗ ',
  ' ╚████╔╝ ╚██████╔╝██╔╝ ██╗',
  '  ╚═══╝   ╚═════╝ ╚═╝  ╚═╝',
];

export function VoxWordmark({ width }: { width: number }) {
  return (
    <Box flexDirection="column" width={width}>
      {EXEC_WORDMARK.map((line, i) => (
        <Box key={i} width={width} justifyContent="center">
          <Text color={COLOR.accentDim}>{clipText(line, width)}</Text>
        </Box>
      ))}
    </Box>
  );
}
