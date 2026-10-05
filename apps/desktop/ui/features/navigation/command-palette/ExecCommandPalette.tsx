import { CommandPalette } from '@astryxdesign/core/CommandPalette';
import { createStaticSource } from '@astryxdesign/core/Typeahead';
import { useMemo } from 'react';

interface Command {
  id: string;
  label: string;
  target: string;
  auxiliaryData: { group: string };
}

const COMMANDS: readonly Command[] = [
  { id: 'home', label: 'Home', target: 'home', auxiliaryData: { group: 'Navigate' } },
  { id: 'new', label: 'New work', target: 'new', auxiliaryData: { group: 'Actions' } },
  { id: 'memory', label: 'Memory', target: 'memory', auxiliaryData: { group: 'Navigate' } },
  { id: 'plans', label: 'Plans', target: 'plans', auxiliaryData: { group: 'Navigate' } },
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

/** The navigation rail's curated command destinations. */
export function ExecCommandPalette({ isOpen, onOpenChange, onNavigate }: ExecCommandPaletteProps): React.JSX.Element {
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
