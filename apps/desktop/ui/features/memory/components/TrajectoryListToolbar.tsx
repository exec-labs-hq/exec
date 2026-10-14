import type { ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { SearchGlyph, XGlyph } from '../../../components/icons/index.js';

const AGENTS = [
  { value: 'all', label: 'All agents' },
  { value: 'claude_code', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
  { value: 'pi', label: 'Pi' },
  { value: 'opencode', label: 'OpenCode' },
  { value: 'antigravity', label: 'Antigravity' },
  { value: 'copilot', label: 'Copilot' },
  { value: 'cursor', label: 'Cursor' },
  { value: 'droid', label: 'Droid' },
  { value: 'command_code', label: 'Command Code' },
  { value: 'grok_build', label: 'Grok Build' },
  { value: 'hermes', label: 'Hermes' },
  { value: 'kimi_code', label: 'Kimi Code' },
  { value: 'prime_agent', label: 'Prime Agent' },
  { value: 'qwen_code', label: 'Qwen Code' },
] as const;

export interface TrajectoryListToolbarProps {
  projectSelector?: ReactNode;
  query: string;
  onQueryChange: (query: string) => void;
  agentFilter: string;
  onAgentFilterChange: (agent: string) => void;
}

export function TrajectoryListToolbar({
  projectSelector,
  query,
  onQueryChange,
  agentFilter,
  onAgentFilterChange,
}: TrajectoryListToolbarProps): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {projectSelector}
        <select
          value={agentFilter}
          onChange={(event) => onAgentFilterChange(event.target.value)}
          aria-label="Filter by agent"
          className="h-9 cursor-pointer rounded-sm border border-border bg-card px-3 type-caption font-medium text-foreground shadow-panel outline-none transition-colors interactive-surface focus-visible:ring-2 focus-visible:ring-ring"
        >
          {AGENTS.map((agent) => <option key={agent.value} value={agent.value}>{agent.label}</option>)}
        </select>
      </div>
      <div className="relative flex w-full items-center">
        <span className="pointer-events-none absolute left-3 text-muted-foreground">
          <Icon icon={SearchGlyph} size="xsm" color="inherit" />
        </span>
        <input
          type="search"
          aria-label="Search trajectories"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Search session titles, errors, or commands..."
          spellCheck={false}
          className="h-9 w-full appearance-none rounded-sm border border-border bg-card pl-9 pr-8 [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden type-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
        {query && (
          <button
            type="button"
            onClick={() => onQueryChange('')}
            aria-label="Clear search"
            className="absolute right-2 rounded-sm p-1 text-muted-foreground interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon icon={XGlyph} size="xsm" color="inherit" />
          </button>
        )}
      </div>
    </div>
  );
}
