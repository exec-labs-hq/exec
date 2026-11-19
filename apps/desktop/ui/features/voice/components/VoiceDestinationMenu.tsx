import { Icon } from '@astryxdesign/core/Icon';
import type { KeyboardEvent } from 'react';

import { CheckGlyph, NewGlyph } from '../../../components/icons/index.js';
import type { CompanionDestination } from '../../../platform/tauri/companion.js';
import { PANEL_MAX_HEIGHT } from './VoicePickerPanels.js';
import { destinationKind, VoiceDestinationIcon } from './VoiceDestinationIcon.js';

export interface VoiceDestinationMenuProps {
  choices: readonly CompanionDestination[];
  /** The id work goes to now. */
  selectedId: string | null;
  onChoose: (id: string) => void;
  onCreateBot?: (() => void) | undefined;
}

const row =
  'flex h-9 w-full shrink-0 items-center gap-2.5 rounded-compact-control px-2.5 text-left type-caption text-foreground '
  + 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent '
  + 'transition-colors duration-(--duration-fast) motion-reduce:transition-none interactive-surface';

function moveBetweenDestinations(event: KeyboardEvent<HTMLDivElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]')];
  if (options.length === 0) return;
  event.preventDefault();
  const active = options.findIndex(option => option === event.currentTarget.ownerDocument.activeElement);
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
    : event.key === 'ArrowDown' ? (active + 1) % options.length : (Math.max(active, 0) - 1 + options.length) % options.length;
  options[index]?.focus();
  options[index]?.scrollIntoView({ block: 'nearest' });
}

/**
 * Where spoken work can go: bots and projects, with the current destination checked.
 * It has no search box on purpose: the floating pill never takes
 * keyboard focus, so it could not be typed into. Picking a row is one click, and a long list scrolls
 * under a thin scrollbar at the same height as the other menus.
 */
export function VoiceDestinationMenu({ choices, selectedId, onChoose, onCreateBot }: VoiceDestinationMenuProps): React.JSX.Element {
  const tasks = choices.find(choice => destinationKind(choice) === 'new_bot');
  const showNewBot = tasks !== undefined && !onCreateBot;
  const bots = choices.filter(choice => destinationKind(choice) === 'bot');
  const projects = choices.filter(choice => destinationKind(choice) === 'project');
  const option = (choice: CompanionDestination): React.JSX.Element => {
    const selected = choice.id === selectedId;
    return (
      <button
        key={choice.id}
        type="button"
        role="option"
        aria-selected={selected}
        title={choice.name}
        className={row}
        onClick={() => onChoose(choice.id)}
      >
        <VoiceDestinationIcon choice={choice} />
        <span className="min-w-0 flex-1 truncate">{choice.name}</span>
        {selected ? <span data-testid="destination-selected"><Icon icon={CheckGlyph} size="sm" color="inherit" /></span> : null}
      </button>
    );
  };
  return (
    <div
      data-testid="destination-menu"
      style={{ maxHeight: PANEL_MAX_HEIGHT }}
      className="flex w-60 max-w-full shrink-0 select-none flex-col overflow-hidden rounded-card border border-border-strong bg-card shadow-floating"
    >
      <p className="shrink-0 border-b border-border px-4 py-2.5 type-hint normal-case tracking-normal text-muted-foreground">Choose destination</p>
      <div role="listbox" aria-label="Choose destination" onKeyDown={moveBetweenDestinations} className="quiet-scrollbar flex min-h-0 flex-col overflow-y-auto overscroll-contain py-1">
        {showNewBot ? <div className="shrink-0 p-1.5">{option(tasks)}</div> : null}
        {bots.length > 0 ? (
          <div role="group" aria-label="Bots" className="flex shrink-0 flex-col p-1.5">
            <p aria-hidden="true" className="px-2.5 pb-1 pt-1 type-hint normal-case tracking-normal text-muted-foreground">Bots</p>
            {bots.map(option)}
          </div>
        ) : null}
        {(showNewBot || bots.length > 0) && projects.length > 0 ? <div role="separator" className="h-px w-full shrink-0 bg-border" /> : null}
        {projects.length > 0 ? (
          <div role="group" aria-label="Projects" className="flex shrink-0 flex-col p-1.5">
            <p aria-hidden="true" className="px-2.5 pb-1 pt-1 type-hint normal-case tracking-normal text-muted-foreground">Projects</p>
            {projects.map(option)}
          </div>
        ) : null}
      </div>
      {onCreateBot ? <div className="shrink-0 border-t border-border p-1.5">
        <button type="button" onClick={onCreateBot} className={row}>
          <Icon icon={NewGlyph} size="sm" color="inherit" />
          <span className="min-w-0 flex-1">Create bot</span>
        </button>
      </div> : null}
    </div>
  );
}
