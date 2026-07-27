/**
 * ExecCommandPalette — the rail's search launcher.
 * Opened by the search icon beside the Work/Code switcher, it lists the console's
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
  { id: 'home', label: 'Home', target: 'home', auxiliaryData: { group: 'Navigate' } },
  { id: 'new', label: 'New work', target: 'new', auxiliaryData: { group: 'Actions' } },
  { id: 'kanban', label: 'Kanban', target: 'kanban', auxiliaryData: { group: 'Navigate' } },
  { id: 'artifacts', label: 'Artifacts', target: 'artifacts', auxiliaryData: { group: 'Navigate' } },
  { id: 'memory', label: 'Memory', target: 'memory', auxiliaryData: { group: 'Navigate' } },
  { id: 'skills', label: 'Skills', target: 'skills', auxiliaryData: { group: 'Navigate' } },
  { id: 'voice', label: 'Voice & Audio', target: 'voice', auxiliaryData: { group: 'Navigate' } },
  { id: 'perms', label: 'Tools & Perms', target: 'perms', auxiliaryData: { group: 'Navigate' } },
  { id: 'profile', label: 'Profile', target: 'profile', auxiliaryData: { group: 'Navigate' } },
  { id: 'settings', label: 'Settings', target: 'settings', auxiliaryData: { group: 'Navigate' } },
];

export interface ExecCommandPaletteProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  onNavigate: (target: string) => void;
}

export function ExecCommandPalette({
  isOpen,
  onOpenChange,
  onNavigate,
}: ExecCommandPaletteProps): React.JSX.Element {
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
