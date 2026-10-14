import { Icon } from '@astryxdesign/core/Icon';
import { RecoveryGlyph } from '../../../../components/icons/index.js';

const SUGGESTIONS = [
  { label: 'Explore this project', prompt: 'Give me a concise overview of this project, its architecture, and where to start.' },
  { label: 'Find an improvement', prompt: 'Explore this project and suggest one useful improvement. Explain the approach before making changes.' },
  { label: 'Improve agent instructions', prompt: 'Review this project’s agent instructions and suggest focused improvements based on the codebase.' },
] as const;

/** Suggestions only fill the draft; the person decides when to send. */
export function WelcomeSuggestions({ onSelect }: { onSelect: (prompt: string) => void }): React.JSX.Element {
  return (
    <ul aria-label="Suggested tasks" className="flex flex-col gap-0.5 text-left">
      {SUGGESTIONS.map(({ label, prompt }) => (
        <li key={label}>
          <button type="button" onClick={() => onSelect(prompt)} className="interactive-surface flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">
            <Icon icon={RecoveryGlyph} size="sm" color="inherit" />
            <span>{label}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
