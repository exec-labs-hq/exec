/** Compact, insertion-ordered tool activity shown above the overlay cluster. */
import type { JSX } from 'react';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import type { AgentToolPayload, ToolStatus } from '../shared/events.js';

/** Latest payload plus the animation delay assigned on first arrival. */
export interface ToolRowData {
  tool: AgentToolPayload;
  delayMs: number;
}

const ICONS: Record<ToolStatus, string> = { running: '▸', ok: '✓', error: '⚠' };
const ICON_COLOR: Record<ToolStatus, string> = {
  running: 'text-act',
  ok: 'text-success',
  error: 'text-danger',
};

function fmtElapsed(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Render tool rows without owning event state. */
export function ToolRows({ rows }: { rows: ToolRowData[] }): JSX.Element {
  return (
    <VStack gap={1} className="min-w-0">
      {rows.map(({ tool, delayMs }) => (
        <HStack
          key={tool.id}
          gap={2}
          align="center"
          className="tool-row min-w-0"
          style={{ animationDelay: `${delayMs}ms` }}
        >
          <Text as="span" type="supporting" className={`w-3.5 shrink-0 text-center ${ICON_COLOR[tool.status]}`}>
            {ICONS[tool.status]}
          </Text>
          <Text type="body" color="secondary" maxLines={1} className="min-w-0 flex-1">
            {tool.summary || tool.name}
          </Text>
          <Text type="supporting" color="secondary" hasTabularNumbers className="shrink-0">
            {fmtElapsed(tool.elapsed_ms)}
          </Text>
        </HStack>
      ))}
    </VStack>
  );
}
