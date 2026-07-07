/** Amber confirm banner for destructive actions (TS UI guide §3B, Flow 4).
 * The one place nesting a box is allowed — it must take over visually. */

import React from 'react';
import { Box, Text } from 'ink';
import type { PermissionView } from '../../protocol/client.js';
import { COLOR, GLYPH } from '../shared/theme.js';

export function PermissionGate({ req }: { req: PermissionView }) {
  return (
    <Box flexDirection="column" paddingX={2} borderStyle="round" borderColor={COLOR.warn}>
      <Text color={COLOR.warn} bold>
        {GLYPH.permission} confirm
      </Text>
      <Box marginTop={1}>
        <Text>
          <Text bold>{req.action}</Text> <Text color={COLOR.warn}>{req.command}</Text>
        </Text>
      </Box>
      <Text color={COLOR.dim}>say "yes" / [y] proceed say "no" / [n] skip</Text>
    </Box>
  );
}
