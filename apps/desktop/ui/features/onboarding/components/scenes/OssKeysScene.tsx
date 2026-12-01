import { Icon, type IconType } from '@astryxdesign/core/Icon';

import {
  CheckGlyph,
  MemoryGlyph,
  MicGlyph,
} from '../../../../components/icons/index.js';
import { SettingsStatus, type SettingsStatusTone } from '../../../settings/public.js';
import type { OssProviderId } from '../../runtime/useOnboardingOssKeys.js';
import { WindowControls } from './SceneWindow.js';

export interface OssKeysSceneProps {
  geminiConfigured: boolean;
  openrouterConfigured: boolean;
  geminiDrafted: boolean;
  openrouterDrafted: boolean;
  focusedProvider: OssProviderId | null;
}

interface CapabilityRow {
  title: string;
  shortcut?: string;
  description: string;
  modelTag?: string;
}

const GEMINI_ROWS: readonly CapabilityRow[] = [
  {
    title: 'Voice calls & commands',
    shortcut: '⌥ Left Option',
    description: 'Push-to-talk, hands-free calls, and screen markup questions',
    modelTag: 'gemini-3.8-live',
  },
  {
    title: 'Anywhere dictation',
    shortcut: '⌃ Left Control',
    description: 'Hold to speak and paste text into any app',
    modelTag: 'gemini-3.5-transcribe-live',
  },
];

const OPENROUTER_ROWS: readonly CapabilityRow[] = [
  {
    title: 'Persistent Memory',
    description: 'Background session triage, lesson extraction, and cross-chat recall.',
  },
  {
    title: 'Canvas & Video AI',
    description: 'Image generation, music/voiceover synthesis, and timeline captions.',
  },
];

function summaryStatus(readyCount: number): { label: string; tone: SettingsStatusTone; hasCheck: boolean } {
  if (readyCount >= 2) return { label: 'All keys ready', tone: 'success', hasCheck: true };
  if (readyCount === 1) return { label: '1 of 2 keys ready', tone: 'attention', hasCheck: false };
  return { label: 'Local core ready', tone: 'neutral', hasCheck: false };
}

interface CapabilityCardProps {
  provider: OssProviderId;
  icon: IconType;
  title: string;
  envName: string;
  ready: boolean;
  highlighted: boolean;
  rows: readonly CapabilityRow[];
}

function CapabilityCard({
  provider,
  icon,
  title,
  envName,
  ready,
  highlighted,
  rows,
}: CapabilityCardProps): React.JSX.Element {
  return (
    <div
      data-provider={provider}
      data-highlighted={highlighted ? 'true' : 'false'}
      className={`overflow-hidden rounded-card border transition-colors duration-(--duration-fast) ${
        highlighted ? 'border-border-strong bg-card shadow-panel' : 'border-border bg-card/50'
      }`}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3.5 py-2.5">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-sm border border-border bg-background text-foreground">
          <Icon icon={icon} size="xsm" color="inherit" />
        </span>
        <h2 className="min-w-0 truncate type-caption font-medium text-foreground">{title}</h2>
        <code className="truncate rounded-compact-control border border-border/60 bg-muted/55 px-1.5 py-0.5 type-mono text-muted-foreground">
          {envName}
        </code>
        <div className="ml-auto">
          <SettingsStatus
            label={ready ? 'Active' : 'Paused without key'}
            tone={ready ? 'success' : 'neutral'}
            icon={ready ? CheckGlyph : undefined}
          />
        </div>
      </div>
      <ul className="divide-rows px-3.5">
        {rows.map((row) => (
          <li key={row.title} className="flex flex-col gap-0.5 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="type-caption font-medium text-foreground">{row.title}</span>
              {row.shortcut && (
                <kbd className="shrink-0 rounded-compact-control border border-border/60 bg-muted/55 px-1.5 py-0.5 type-mono text-muted-foreground">
                  {row.shortcut}
                </kbd>
              )}
            </div>
            <p className="type-hint normal-case tracking-normal text-muted-foreground">
              {row.modelTag ? (
                <>
                  {row.description} (<code className="type-mono text-foreground/80">{row.modelTag}</code>).
                </>
              ) : (
                row.description
              )}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Right-hand showcase for the Open-Source Mode API keys onboarding step.
 * Highlights each provider capability group as the user focuses or enters keys on the left.
 */
export function OssKeysScene({
  geminiConfigured,
  openrouterConfigured,
  geminiDrafted,
  openrouterDrafted,
  focusedProvider,
}: OssKeysSceneProps): React.JSX.Element {
  const geminiReady = geminiConfigured || geminiDrafted;
  const openrouterReady = openrouterConfigured || openrouterDrafted;
  const summary = summaryStatus(Number(geminiReady) + Number(openrouterReady));

  return (
    <div className="flex min-h-full flex-col">
      <section
        aria-label="Open-source mode capabilities"
        className="mx-auto my-auto flex w-full max-w-[688px] flex-col overflow-hidden rounded-card border border-border-strong bg-background shadow-panel"
      >
        <header className="flex h-9 items-center gap-2 border-b border-border bg-sidebar pr-3">
          <WindowControls active />
          <span className="min-w-0 flex-1 truncate type-button text-foreground">Open-source mode</span>
          <SettingsStatus
            label={summary.label}
            tone={summary.tone}
            icon={summary.hasCheck ? CheckGlyph : undefined}
          />
        </header>

        <div className="flex flex-col gap-3.5 p-5">
          <CapabilityCard
            provider="gemini"
            icon={MicGlyph}
            title="Google Gemini"
            envName="GOOGLE_GEMINI_API_KEY"
            ready={geminiReady}
            highlighted={focusedProvider === 'gemini' || geminiDrafted}
            rows={GEMINI_ROWS}
          />
          <CapabilityCard
            provider="openrouter"
            icon={MemoryGlyph}
            title="OpenRouter"
            envName="OPENROUTER_API_KEY"
            ready={openrouterReady}
            highlighted={focusedProvider === 'openrouter' || openrouterDrafted}
            rows={OPENROUTER_ROWS}
          />
        </div>

        <footer className="flex items-center gap-2 border-t border-border bg-sidebar px-5 py-2.5">
          <span className="flex shrink-0 text-success">
            <Icon icon={CheckGlyph} size="xsm" color="inherit" />
          </span>
          <span className="min-w-0 type-caption text-muted-foreground">
            Coding agents, projects, terminals, plans, loops, and manual Canvas/Video editing always run locally.
          </span>
        </footer>
      </section>
    </div>
  );
}
