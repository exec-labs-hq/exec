/**
 * ToolRows — the amber tool-step rows of the acting face (S7).
 * Renders one .tool-row per tool id; rows are keyed by id so a running→ok
 * flip re-styles the SAME element in place — overlay.css's row-in slide must
 * play once per row, never replay on a status update.
 * How it fits: ActingFace's reducer (agent:tool upserts) → this list →
 * data-status drives the glyph color, inline animation-delay carries the
 * burst stagger ActingFace computed at insert time.
 */
import type { JSX } from 'react';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import type { AgentToolPayload, ToolStatus } from '../../shared/events.js';

/** One row's render input: the latest payload plus its insert-time stagger. */
export interface ToolRowData {
  tool: AgentToolPayload;
  /** Set once when the row first lands (rows in one burst slide in 40ms
   * apart, report §10); later status updates must not re-stagger. */
  delayMs: number;
}

/** Status glyphs (report §6 S7): running caret, done check, failed warning. */
const ICONS: Record<ToolStatus, string> = { running: '▸', ok: '✓', error: '⚠' };

/** Status → glyph tint (amber while running, green done, red failed) — the
 * old `.tool-row[data-status] .tool-icon` rules, computed where the status
 * already lives instead of routed through an attribute selector. */
const ICON_COLOR: Record<ToolStatus, string> = {
  running: 'text-accent-act',
  ok: 'text-success',
  error: 'text-danger',
};

/** "340ms" under a second, "1.4s" above — rows stay scannable, not precise. */
function fmtElapsed(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** The #tools list; only ActingFace mounts it, so it needs no state gate. */
export function ToolRows({ rows }: { rows: ToolRowData[] }): JSX.Element {
  return (
    <VStack id="tools" gap={1} className="min-w-0">
      {rows.map(({ tool, delayMs }) => (
        // key = tool id: upserts patch the existing element, never remount it —
        // the .tool-row slide-in (kept in overlay.css) must play once per row.
        <HStack
          key={tool.id}
          gap={2}
          align="center"
          className="tool-row min-w-0"
          data-id={tool.id}
          data-status={tool.status}
          style={{ animationDelay: `${delayMs}ms` }}
        >
          {/* Row contract: exactly icon / summary / elapsed — no other spans;
              the name only appears as a fallback when the core sent no
              summary, same as the hub twin. */}
          <Text as="span" type="supporting" className={`pill-tool-icon ${ICON_COLOR[tool.status]}`}>
            {ICONS[tool.status]}
          </Text>
          <Text type="body" color="secondary" maxLines={1} className="pill-tool-summary">
            {tool.summary || tool.name}
          </Text>
          <Text type="supporting" color="secondary" hasTabularNumbers className="pill-tool-time">{fmtElapsed(tool.elapsed_ms)}</Text>
        </HStack>
      ))}
    </VStack>
  );
}
