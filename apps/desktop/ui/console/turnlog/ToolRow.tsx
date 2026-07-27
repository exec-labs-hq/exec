/** Individually expandable tool invocation/result row. */
import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronRightGlyph, ToolGlyph } from '../../shared/icons.js';
import type { AgentToolPayload } from '../../shared/events.js';

export function ToolRow({ tool }: { tool: AgentToolPayload }): React.JSX.Element {
  const [open, setOpen] = useState(tool.status === 'error');
  const tint = tool.status === 'running' ? 'text-act' : tool.status === 'error' ? 'text-danger' : 'text-muted-foreground';
  const glyph = tool.status === 'running' ? '◌' : tool.status === 'error' ? '⊗' : '✓';
  const expandable = Boolean(tool.result);

  return (
    <div className="py-1" data-status={tool.status}>
      <button
        type="button"
        disabled={!expandable}
        onClick={() => setOpen((value) => !value)}
        className="group/toolrow flex w-full items-center gap-2 rounded-sm px-1.5 py-1.5 text-left hover:bg-muted disabled:cursor-default disabled:hover:bg-transparent"
        aria-expanded={expandable ? open : undefined}
      >
        <span className={`w-4 text-center text-[12px] ${tint}`}>{glyph}</span>
        <Icon icon={ToolGlyph} size="xsm" color="secondary" />
        <span className="text-[12.5px] text-foreground">{tool.name}</span>
        <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">{tool.summary}</span>
        <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{(tool.elapsed_ms / 1000).toFixed(1)}s</span>
        {expandable && (
          <span className={`text-muted-foreground transition-[transform,color] duration-(--duration-fast) group-hover/toolrow:text-foreground ${open ? 'rotate-90' : ''}`}>
            <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
        )}
      </button>
      {open && tool.result && (
        <pre className={`mx-7 mt-1 max-h-80 overflow-auto whitespace-pre-wrap rounded-card border px-3 py-2.5 font-mono text-[11.5px] leading-5 [word-break:break-word] ${tool.status === 'error' ? 'border-danger/25 bg-danger/5 text-danger' : 'border-border bg-sidebar text-muted-foreground'}`}>
          {tool.result}
        </pre>
      )}
    </div>
  );
}
