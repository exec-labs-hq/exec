/**
 * HubCommandPalette — the rail's search launcher.
 * Opened by the search icon beside the Work/Code switcher, it lists the hub's
 * navigable destinations in labeled groups and routes the chosen one upstream.
 * How it fits: Sidebar owns the open state and passes onNavigate; this component
 * only maps a selected command id back to a navigation target and closes.
 */
import { CommandPalette } from '@astryxdesign/core/CommandPalette';
import { createStaticSource } from '@astryxdesign/core/Typeahead';
import { useMemo } from 'react';

interface Command {
  id: string;
  label: string;
  target: string;
  auxiliaryData: { group: string };
}

/** Curated, grouped destinations. `target` is what onNavigate receives. */
const COMMANDS: readonly Command[] = [
  { id: 'new', label: 'New work', target: 'new', auxiliaryData: { group: 'Actions' } },
  { id: 'search', label: 'Search', target: 'search', auxiliaryData: { group: 'Actions' } },
  { id: 'kanban', label: 'Kanban', target: 'kanban', auxiliaryData: { group: 'Navigate' } },
  { id: 'artifacts', label: 'Artifacts', target: 'artifacts', auxiliaryData: { group: 'Navigate' } },
  { id: 'memory', label: 'Memory', target: 'memory', auxiliaryData: { group: 'Navigate' } },
  { id: 'skills', label: 'Skills', target: 'skills', auxiliaryData: { group: 'Navigate' } },
  { id: 'profile', label: 'Profile', target: 'profile', auxiliaryData: { group: 'Navigate' } },
  { id: 'settings', label: 'Settings', target: 'settings', auxiliaryData: { group: 'Navigate' } },
];

export interface HubCommandPaletteProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  onNavigate: (target: string) => void;
}

export function HubCommandPalette({
  isOpen,
  onOpenChange,
  onNavigate,
}: HubCommandPaletteProps): React.JSX.Element {
  const source = useMemo(() => createStaticSource<Command>([...COMMANDS]), []);

  return (
    <CommandPalette
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      searchSource={source}
      label="Search commands"
      onValueChange={(id) => {
        const command = COMMANDS.find((entry) => entry.id === id);
        if (command) onNavigate(command.target);
        onOpenChange(false);
      }}
    />
  );
}
