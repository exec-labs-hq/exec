import { Popover } from '@astryxdesign/core/Popover';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { Coffee } from 'lucide-react';
import { useState } from 'react';

import { KEEP_AWAKE_LID_NOTE, KEEP_AWAKE_OPTIONS, KEEP_AWAKE_TITLE, keepAwakeLabel } from '../model/keep-awake.js';
import { useKeepAwake } from '../runtime/useKeepAwake.js';

/** Keep the computer awake: On, Agent (only while an agent works) or Off. */
export function KeepAwakeChip({ workingAgents }: { workingAgents: number }): React.JSX.Element | null {
  const { supported, mode, active, setMode } = useKeepAwake(workingAgents);
  const [open, setOpen] = useState(false);
  if (!supported) return null;
  const status = `${keepAwakeLabel(mode)} \u00b7 ${active ? 'Active' : 'Inactive'}`;
  const label = `${KEEP_AWAKE_TITLE}, ${status}`;
  return (
    <Popover label={KEEP_AWAKE_TITLE} isOpen={open} onOpenChange={setOpen} isModal={false}
      width="16rem" placement="below" alignment="end" hasCloseButton={false} style={{ padding: 0 }}
      className="overflow-hidden rounded-card border border-border-strong bg-floating-panel shadow-floating"
      content={(
        <div className="flex flex-col">
          <header className="flex items-center justify-between gap-3 border-b border-border px-3 py-2">
            <span className="type-caption font-medium text-foreground">{KEEP_AWAKE_TITLE}</span>
            <span className="type-hint normal-case tracking-normal text-muted-foreground">{status}</span>
          </header>
          <div role="radiogroup" aria-label={KEEP_AWAKE_TITLE} className="flex flex-col p-1">
            {KEEP_AWAKE_OPTIONS.map((option) => (
              <button key={option.mode} type="button" role="radio" aria-checked={mode === option.mode}
                onClick={() => { setMode(option.mode); setOpen(false); }}
                className="flex flex-col items-start rounded-sm px-2 py-1.5 text-left interactive-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                <span className={`type-caption font-medium ${mode === option.mode ? 'text-primary' : 'text-foreground'}`}>{option.label}</span>
                <span className="type-hint normal-case tracking-normal text-muted-foreground">{option.hint}</span>
              </button>
            ))}
          </div>
        </div>
      )}>
      <Tooltip content={`${label}. ${KEEP_AWAKE_LID_NOTE}`} hasHoverIndication={false}>
        <button type="button" aria-label={label}
          className={`flex h-7 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${open ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}>
          <Coffee className={`size-3.5 ${active ? 'text-foreground' : ''}`} aria-hidden="true" />
          <span>{keepAwakeLabel(mode)}</span>
          <span aria-hidden="true" className={`size-1.5 rounded-full ${active ? 'bg-foreground' : 'bg-muted-foreground/40'}`} />
        </button>
      </Tooltip>
    </Popover>
  );
}
