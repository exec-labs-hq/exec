import { Icon } from '@astryxdesign/core/Icon';
import {
  MemoryGlyph,
  PauseGlyph,
  SettingsGlyph,
} from '../../../components/icons/index.js';
import { SettingsStatus } from '../../settings/public.js';

export interface MemoryOssUnconfiguredStateProps {
  onConfigure: () => void;
}

function MemoryOssPageHeader({ showStatus }: { showStatus: boolean }): React.JSX.Element {
  return (
    <header className="mb-8 flex flex-wrap items-start justify-between gap-3 pb-2 text-left">
      <div className="flex min-w-0 flex-col items-start gap-2">
        <div className="flex items-center gap-2.5">
          <div
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-primary/20 bg-primary/10 text-primary"
          >
            <Icon icon={MemoryGlyph} size="md" color="inherit" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Memory</h1>
        </div>
        <p className="type-caption text-muted-foreground">
          Personal and project knowledge across coding agents
        </p>
      </div>

      {showStatus && (
        <div className="shrink-0 pt-1">
          <SettingsStatus label="Not configured" tone="neutral" />
        </div>
      )}
    </header>
  );
}

export function MemoryOssLoadingState(): React.JSX.Element {
  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="mx-auto flex min-h-full w-full max-w-6xl flex-col px-6 pb-16 pt-8 sm:px-8 md:px-10">
        <MemoryOssPageHeader showStatus={false} />
        <div
          role="status"
          aria-label="Loading memory configuration"
          className="mx-auto my-auto w-full max-w-xl overflow-hidden rounded-card border border-border bg-card shadow-panel animate-pulse"
        >
          <span className="sr-only">Loading memory configuration</span>
          <div aria-hidden="true" className="p-6">
            <div className="size-10 rounded-sm border border-border bg-muted" />
            <div className="mt-4 h-5 w-64 rounded-compact-control bg-muted" />
            <div className="mt-2.5 h-3.5 w-full rounded-compact-control bg-muted" />
            <div className="mt-1.5 h-3.5 w-4/5 rounded-compact-control bg-muted" />
          </div>
          <div aria-hidden="true" className="mx-6 h-28 rounded-sm border border-border bg-background/60" />
          <div aria-hidden="true" className="mt-6 flex items-center justify-between border-t border-border bg-sidebar/60 px-6 py-3.5">
            <div className="h-3 w-48 rounded-compact-control bg-muted" />
            <div className="h-7 w-36 rounded-sm bg-muted" />
          </div>
        </div>
      </main>
    </div>
  );
}

export function MemoryOssUnconfiguredState({
  onConfigure,
}: MemoryOssUnconfiguredStateProps): React.JSX.Element {
  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="mx-auto flex min-h-full w-full max-w-6xl flex-col px-6 pb-16 pt-8 sm:px-8 md:px-10">
        <MemoryOssPageHeader showStatus />

        <section
          aria-labelledby="memory-oss-unconfigured-title"
          className="mx-auto my-auto w-full max-w-xl overflow-hidden rounded-card border border-border bg-card shadow-panel"
        >
          <div className="p-6">
            <div
              aria-hidden="true"
              className="flex size-10 shrink-0 items-center justify-center rounded-sm border border-border bg-muted text-foreground"
            >
              <Icon icon={MemoryGlyph} size="md" color="inherit" />
            </div>
            <h2
              id="memory-oss-unconfigured-title"
              className="mt-4 type-display font-semibold tracking-tight text-foreground"
            >
              Memory has not been configured
            </h2>
            <p className="mt-1.5 type-caption text-muted-foreground">
              In open-source mode, Exec uses your OpenRouter API key to triage sessions, curate lessons, and recall
              context across chats. Until an OpenRouter key is saved, all memory operations are completely stopped.
            </p>
          </div>

          <ul
            aria-label="Memory operational status"
            className="mx-6 overflow-hidden rounded-sm border border-border bg-background/60 divide-rows"
          >
            <li className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
              <span className="min-w-0 truncate type-caption text-foreground">Background session curation</span>
              <SettingsStatus label="Stopped" tone="neutral" icon={PauseGlyph} />
            </li>
            <li className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
              <span className="min-w-0 truncate type-caption text-foreground">Agent history sync &amp; intake</span>
              <SettingsStatus label="Stopped" tone="neutral" icon={PauseGlyph} />
            </li>
            <li className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
              <span className="min-w-0 truncate type-caption text-foreground">Required environment key</span>
              <span className="shrink-0 rounded-sm border border-border bg-muted px-2 py-0.5 type-mono text-muted-foreground">
                OPENROUTER_API_KEY
              </span>
            </li>
          </ul>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-sidebar/60 px-6 py-3.5">
            <p className="min-w-0 type-hint normal-case tracking-normal text-muted-foreground">
              Add or change your key in Settings &gt; General.
            </p>
            <button
              type="button"
              onClick={onConfigure}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm bg-primary px-3.5 type-button text-primary-foreground transition-opacity duration-(--duration-fast) hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Icon icon={SettingsGlyph} size="xsm" color="inherit" />
              Configure in Settings
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
