import { Popover } from '@astryxdesign/core/Popover';
import { Coffee } from 'lucide-react';
import { useState } from 'react';

import { KEEP_AWAKE_OPTIONS } from '../model/keep-awake.js';
import { useKeepAwake } from '../runtime/useKeepAwake.js';

/** Lets the person keep the computer from sleeping, always or only while agents work. */
export function KeepAwakeChip({ workingAgents }: { workingAgents: number }): React.JSX.Element | null {
  const { supported, mode, active, setMode } = useKeepAwake(workingAgents);
  const [open, setOpen] = useState(false);
  if (!supported) return null;
  return (
    <Popover label="Keep computer awake" isOpen={open} onOpenChange={setOpen} isModal={false}
      width="15rem" placement="below" alignment="end" hasCloseButton={false} style={{ padding: 0 }}
      className="overflow-hidden rounded-card border border-border-strong bg-floating-panel shadow-floating"
      content={(
        <div role="radiogroup" aria-label="Keep computer awake" className="flex flex-col p-1">
          {KEEP_AWAKE_OPTIONS.map((option) => (
            <button key={option.mode} type="button" role="radio" aria-checked={mode === option.mode}
              onClick={() => { setMode(option.mode); setOpen(false); }}
              className="flex flex-col items-start rounded-sm px-2 py-1.5 text-left interactive-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
              <span className={`type-caption font-medium ${mode === option.mode ? 'text-primary' : 'text-foreground'}`}>{option.label}</span>
              <span className="type-hint normal-case tracking-normal text-muted-foreground">{option.hint}</span>
            </button>
          ))}
        </div>
      )}>
      <button type="button" title={`Keep computer awake: ${active ? 'on' : 'off'}. Closing the lid still sleeps the Mac.`}
        aria-label={active ? 'Keep computer awake, active' : 'Keep computer awake'}
        className={`relative flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${open ? 'bg-muted text-foreground' : active ? 'text-foreground' : 'text-muted-foreground'}`}>
        <Coffee className="size-3.5" aria-hidden="true" />
        {active && <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />}
      </button>
    </Popover>
  );
}
