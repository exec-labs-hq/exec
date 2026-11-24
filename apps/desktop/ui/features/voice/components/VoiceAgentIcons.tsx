import type { Ref } from 'react';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { HarnessIcon } from '../../agents/public.js';
import { agentTitle, type PillAgent } from '../model/agent-identity.js';

export interface VoiceAgentIconsProps {
  /** Who does the work. Null while none is known, which only has a mark when it can be changed. */
  agent: PillAgent | null;
  movesWindow?: boolean;
  /** The agent can be changed: the mark becomes a button that opens the list of agents, as in the prompt box. */
  picker?: { open: boolean; onToggle: () => void; triggerRef?: Ref<HTMLButtonElement> } | null;
  /** Show the agent's name beside its mark when there is horizontal room, such as in the sidebar dock. */
  showName?: boolean;
  /** A sidebar's secondary row follows the prompt toolbar's 24px controls. */
  compact?: boolean;
}

const slot = 'flex size-8 shrink-0 items-center justify-center rounded-pill bg-muted';
const namedSlot = 'flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-pill bg-muted px-2.5';
const trigger = 'flex size-8 shrink-0 items-center justify-center rounded-pill';
const namedTrigger = 'flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-pill px-2.5';
const focusRing =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent';

/**
 * One coding-agent mark inside a circular pill control matching Mute and End. The exact model stays
 * in the tooltip and accessible name, without a second provider logo or chevron.
 */
export function VoiceAgentIcons({ agent, movesWindow = false, picker = null, showName = false, compact = false }: VoiceAgentIconsProps): React.JSX.Element | null {
  const title = agent === null ? 'No agent selected' : agentTitle(agent);
  const mark = <HarnessIcon harnessId={agent?.harnessId ?? ''} label="" size="md" />;
  if (picker !== null) {
    return (
      <Tooltip content={`${title}. Change agent.`} hasHoverIndication={false} isEnabled={!movesWindow}>
        <button
          ref={picker.triggerRef}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={picker.open}
          aria-label={`Change agent. Now ${title}.`}
          data-testid="agent-picker"
          onClick={picker.onToggle}
          className={`${showName ? namedTrigger : compact ? 'flex size-6 shrink-0 items-center justify-center rounded-sm' : trigger} transition-colors duration-(--duration-fast) hover:bg-border-strong motion-reduce:transition-none ${picker.open ? 'bg-border-strong text-foreground' : 'bg-muted text-foreground'} ${focusRing}`}
        >
          {mark}
          {showName && agent !== null ? <span className="truncate type-caption">{agent.harnessName}</span> : null}
        </button>
      </Tooltip>
    );
  }
  if (agent === null) return null;
  return (
    <Tooltip content={title} hasHoverIndication={false} isEnabled={!movesWindow}>
      <span
        role="img"
        aria-label={`Agent: ${title}`}
        data-testid="agent-icons"
        // The icon stays hoverable for the tooltip, but the window drags from it: the drag region is this
        // element itself, so its children must not be the pointer target.
        {...(movesWindow ? { 'data-tauri-drag-region': true } : {})}
        className={`${showName ? namedSlot : compact ? 'flex size-6 shrink-0 items-center justify-center rounded-sm bg-muted' : slot} text-foreground ${movesWindow ? '[&_*]:pointer-events-none' : ''}`}
      >
        {mark}
        {showName ? <span className="truncate type-caption">{agent.harnessName}</span> : null}
      </span>
    </Tooltip>
  );
}
