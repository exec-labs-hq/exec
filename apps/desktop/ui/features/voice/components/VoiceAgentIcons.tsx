import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { ChevronDownGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/public.js';
import { agentTitle, type PillAgent } from '../model/agent-identity.js';

export interface VoiceAgentIconsProps {
  /** Who does the work. Null while none is known, which only has a mark when it can be changed. */
  agent: PillAgent | null;
  movesWindow?: boolean;
  /** The agent can be changed: the mark becomes a button that opens the list of agents, as in the prompt box. */
  picker?: { open: boolean; onToggle: () => void } | null;
  /** Show the agent's name beside its mark when there is horizontal room, such as in the sidebar dock. */
  showName?: boolean;
}

const slot = 'flex size-7 shrink-0 items-center justify-center rounded-pill';
const namedSlot = 'flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-pill px-1.5';
/** The same mark with the chevron the prompt box's agent button has, so it reads as a menu. */
const trigger = 'flex h-7 shrink-0 items-center gap-0.5 rounded-pill pl-2 pr-1.5';
const focusRing =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent';

/**
 * One coding-agent mark, centered in the same 28px slot as Open in Exec. The exact model stays
 * in the tooltip and accessible name, without a second provider or model-family logo. With a picker
 * the mark is a button with a chevron, like the prompt box's agent button: it reads as plain until
 * hovered or open, like the destination beside it.
 */
export function VoiceAgentIcons({ agent, movesWindow = false, picker = null, showName = false }: VoiceAgentIconsProps): React.JSX.Element | null {
  const title = agent === null ? 'No agent selected' : agentTitle(agent);
  const mark = <HarnessIcon harnessId={agent?.harnessId ?? ''} label="" size="md" />;
  if (picker !== null) {
    return (
      <Tooltip content={`${title}. Change agent.`} hasHoverIndication={false} isEnabled={!movesWindow}>
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={picker.open}
          aria-label={`Change agent. Now ${title}.`}
          data-testid="agent-picker"
          onClick={picker.onToggle}
          className={`${trigger} ${showName ? 'min-w-0 max-w-full ' : ''}transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground motion-reduce:transition-none ${picker.open ? 'bg-muted text-foreground' : 'text-muted-foreground'} ${focusRing}`}
        >
          {mark}
          {showName && agent !== null ? <span className="truncate type-caption">{agent.harnessName}</span> : null}
          <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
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
        className={`${showName ? namedSlot : slot} text-muted-foreground ${movesWindow ? '[&_*]:pointer-events-none' : ''}`}
      >
        {mark}
        {showName ? <span className="truncate type-caption">{agent.harnessName}</span> : null}
      </span>
    </Tooltip>
  );
}
