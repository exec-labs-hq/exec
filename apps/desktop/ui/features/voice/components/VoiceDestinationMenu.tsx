import { Icon } from '@astryxdesign/core/Icon';

import { CheckGlyph } from '../../../components/icons/index.js';
import type { CompanionChoice } from '../../../platform/tauri/companion.js';
import { PANEL_MAX_HEIGHT } from './VoicePickerPanels.js';

export interface VoiceDestinationMenuProps {
  choices: readonly CompanionChoice[];
  /** The id work goes to now. */
  selectedId: string | null;
  onChoose: (id: string) => void;
}

const row = (selected: boolean): string =>
  'flex h-8 w-full shrink-0 items-center gap-2 rounded-compact-control px-2.5 text-left type-caption text-foreground '
  + 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent '
  + `transition-colors duration-(--duration-fast) motion-reduce:transition-none interactive-surface ${selected ? 'bg-muted' : ''}`;

/**
 * Where spoken work can go, drawn like the prompt box's agent list beside it: Tasks first, then
 * projects, the current one checked. It has no search box on purpose: the floating pill never takes
 * keyboard focus, so it could not be typed into. Picking a row is one click, and a long list scrolls
 * under a thin scrollbar at the same height as the other menus.
 */
export function VoiceDestinationMenu({ choices, selectedId, onChoose }: VoiceDestinationMenuProps): React.JSX.Element {
  const tasks = choices.find(choice => choice.id === 'tasks');
  const projects = choices.filter(choice => choice.id !== 'tasks');
  const option = (choice: CompanionChoice): React.JSX.Element => {
    const selected = choice.id === selectedId;
    return (
      <button
        key={choice.id}
        type="button"
        role="option"
        aria-selected={selected}
        title={choice.name}
        className={row(selected)}
        onClick={() => onChoose(choice.id)}
      >
        <span className="min-w-0 flex-1 truncate">{choice.name}</span>
        {selected ? <Icon icon={CheckGlyph} size="sm" color="inherit" /> : null}
      </button>
    );
  };
  return (
    <div
      role="listbox"
      aria-label="Send work to"
      data-testid="destination-menu"
      style={{ maxHeight: PANEL_MAX_HEIGHT }}
      className="flex w-60 max-w-full shrink-0 select-none flex-col overflow-hidden rounded-card border border-border-strong bg-card shadow-floating"
    >
      <p className="px-3.5 pb-0.5 pt-2 type-hint normal-case tracking-normal text-muted-foreground">Send work to</p>
      <div className="quiet-scrollbar flex min-h-0 flex-col overflow-y-auto overscroll-contain p-2">
        {tasks ? option(tasks) : null}
        {tasks && projects.length > 0 ? <div role="separator" className="mx-2.5 my-1 h-px shrink-0 bg-border-strong" /> : null}
        {projects.length > 0 ? (
          <div role="group" aria-label="Projects" className="flex shrink-0 flex-col">
            <p aria-hidden="true" className="px-2.5 pb-1 pt-1 type-hint normal-case tracking-normal text-muted-foreground">Projects</p>
            {projects.map(option)}
          </div>
        ) : null}
      </div>
    </div>
  );
}
