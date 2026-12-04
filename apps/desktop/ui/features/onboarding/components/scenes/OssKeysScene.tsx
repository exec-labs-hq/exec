import { Icon, type IconType } from '@astryxdesign/core/Icon';

import { CheckGlyph, MemoryGlyph, MicGlyph } from '../../../../components/icons/index.js';
import { SettingsStatus } from '../../../settings/public.js';
import type { OssProviderId } from '../../../../platform/oss/oss-providers.js';
import { WindowControls } from './SceneWindow.js';

export interface OssKeysSceneProps {
  geminiConfigured: boolean;
  openrouterConfigured: boolean;
  geminiDrafted: boolean;
  openrouterDrafted: boolean;
  focusedProvider: OssProviderId | null;
}

interface Capability {
  title: string;
  description: string;
  shortcut?: string;
}

const OPENROUTER_CAPABILITIES: readonly Capability[] = [
  { title: 'Dictation', description: 'Hold to speak, then release to turn your words into text. Used when there is no Gemini key.', shortcut: '⌃ Left Control' },
  { title: 'Memory', description: 'Recall important details across chats.' },
  { title: 'Studio AI', description: 'Generate images, music, narration, and captions.' },
];

const GEMINI_CAPABILITIES: readonly Capability[] = [
  { title: 'Live voice', description: 'Talk to Exec, go hands-free, or ask about your screen.', shortcut: '⌥ Left Option' },
  { title: 'Streaming dictation', description: 'Exec transcribes as you speak when a Gemini key is configured.' },
];

function CapabilityCard({ provider, icon, title, configured, drafted, focused, capabilities }: {
  provider: OssProviderId;
  icon: IconType;
  title: string;
  configured: boolean;
  drafted: boolean;
  focused: boolean;
  capabilities: readonly Capability[];
}): React.JSX.Element {
  const highlighted = focused || drafted;
  return (
    <div
      data-provider={provider}
      data-highlighted={highlighted ? 'true' : 'false'}
      className={`overflow-hidden rounded-card border transition-colors duration-(--duration-fast) ${
        highlighted ? 'border-border-strong bg-card shadow-panel' : 'border-border bg-card/50'
      }`}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3.5 py-2">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-sm border border-border bg-background text-foreground">
          <Icon icon={icon} size="xsm" color="inherit" />
        </span>
        <h2 className="min-w-0 flex-1 type-caption font-medium text-foreground">{title}</h2>
        <SettingsStatus
          label={drafted ? 'Ready to save' : configured ? 'Configured' : 'Key needed'}
          tone={drafted ? 'attention' : configured ? 'success' : 'neutral'}
          icon={configured && !drafted ? CheckGlyph : undefined}
        />
      </div>
      <ul className="divide-rows px-3.5">
        {capabilities.map(({ title: capability, description, shortcut }) => (
          <li key={capability} className="flex flex-col gap-0.5 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="type-caption font-medium text-foreground">{capability}</span>
              {shortcut && (
                <kbd className="shrink-0 rounded-compact-control border border-border/60 bg-muted/55 px-1.5 py-0.5 type-mono text-muted-foreground">
                  {shortcut}
                </kbd>
              )}
            </div>
            <p className="type-hint normal-case tracking-normal text-muted-foreground">{description}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Explains which features each key enables. Drafts are visibly distinct from saved keys. */
export function OssKeysScene({
  geminiConfigured,
  openrouterConfigured,
  geminiDrafted,
  openrouterDrafted,
  focusedProvider,
}: OssKeysSceneProps): React.JSX.Element {
  return (
    <div className="flex min-h-full flex-col">
      <section
        aria-label="Open-source mode capabilities"
        className="mx-auto my-auto flex w-full max-w-[688px] flex-col overflow-hidden rounded-card border border-border-strong bg-background shadow-panel"
      >
        <header className="flex h-9 items-center gap-2 border-b border-border bg-sidebar pr-3">
          <WindowControls active />
          <span className="min-w-0 flex-1 truncate type-button text-foreground">What keys enable</span>
        </header>
        <div className="flex flex-col gap-3 p-4">
          <CapabilityCard
            provider="openrouter"
            icon={MemoryGlyph}
            title="OpenRouter"
            configured={openrouterConfigured}
            drafted={openrouterDrafted}
            focused={focusedProvider === 'openrouter'}
            capabilities={OPENROUTER_CAPABILITIES}
          />
          <CapabilityCard
            provider="gemini"
            icon={MicGlyph}
            title="Google Gemini"
            configured={geminiConfigured}
            drafted={geminiDrafted}
            focused={focusedProvider === 'gemini'}
            capabilities={GEMINI_CAPABILITIES}
          />
        </div>
        <footer className="flex items-center gap-2 border-t border-border bg-sidebar px-4 py-2.5">
          <span className="flex shrink-0 text-success">
            <Icon icon={CheckGlyph} size="xsm" color="inherit" />
          </span>
          <span className="min-w-0 type-caption text-muted-foreground">
            Coding agents, projects, and terminals are available without these keys.
          </span>
        </footer>
      </section>
    </div>
  );
}
