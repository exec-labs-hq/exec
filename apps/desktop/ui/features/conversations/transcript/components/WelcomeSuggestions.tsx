import { Icon } from '@astryxdesign/core/Icon';
import { ArtifactsGlyph, BrowserGlyph, CanvasGlyph, RecoveryGlyph } from '../../../../components/icons/index.js';

const SUGGESTIONS = [
  { label: 'Plan a project', icon: RecoveryGlyph,
    prompt: 'Help me plan a project. Ask what I want to build or accomplish, then suggest a practical approach and clear next steps.' },
  { label: 'Design in Canvas', icon: CanvasGlyph,
    prompt: 'Help me design something in Canvas. Ask what I want to create and who it is for, then build an editable first draft.' },
  { label: 'Research in Browser', icon: BrowserGlyph,
    prompt: 'Help me research a topic using the built-in Browser. Ask what I want to learn, then find relevant sources and summarize the findings with links.' },
  { label: 'Create an Artifact', icon: ArtifactsGlyph,
    prompt: 'Help me create an interactive Artifact beside the chat. Ask what I want to explain or track, then make a clear, useful first version.' },
] as const;

/** Suggestions only fill the draft; the person decides when to send. */
export function WelcomeSuggestions({ onSelect }: { onSelect: (prompt: string) => void }): React.JSX.Element {
  return (
    <ul aria-label="Suggested tasks" className="flex w-full min-w-0 flex-col gap-0.5 text-left">
      {SUGGESTIONS.map(({ label, prompt, icon }) => (
        <li key={label} className="min-w-0">
          <button type="button" onClick={() => onSelect(prompt)} title={label} className="interactive-surface flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-2 text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">
            <span aria-hidden="true" className="flex shrink-0"><Icon icon={icon} size="sm" color="inherit" /></span>
            <span className="min-w-0 truncate">{label}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
