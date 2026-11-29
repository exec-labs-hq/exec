import { Selector } from '@astryxdesign/core/Selector';

import {
  extractHostIdFromId,
  isRemoteHostId,
  type SshHostSummary,
} from '../../../entities/ssh-host/public.js';
import {
  DEFAULT_SANDBOX_PROFILE,
  defaultLoopSettings,
  effectiveIsolationMode,
  type LoopIsolationMode,
} from '../model/contracts.js';
import { budgetChoices, budgetMaximum, type LoopDraft } from '../model/loop-configuration.js';
import { formatDuration } from '../model/loop-time-formatters.js';
import { Panel, PanelRow } from './LoopSurfaceCards.js';

const ISOLATION_OPTIONS: ReadonlyArray<{ value: LoopIsolationMode; label: string }> = [
  { value: 'project_worktree', label: 'Project worktree' },
  { value: 'sandbox_per_run', label: 'Sandbox per run' },
];

export function LoopConfigurationPolicy({
  draft,
  hostId,
  host,
  disabled = false,
  onUpdate,
  section,
}: {
  section?: 'budget' | 'worktree';
  draft: LoopDraft;
  hostId?: string;
  host?: SshHostSummary | null;
  disabled?: boolean;
  onUpdate: (patch: Partial<LoopDraft>) => void;
}): React.JSX.Element {
  const settings = draft.settings ?? defaultLoopSettings();
  const resolvedHostId = hostId ?? draft.hostId ?? extractHostIdFromId(draft.projectId);
  const isRemote = isRemoteHostId(resolvedHostId);
  const sandboxSupported = isRemote && host?.capabilities?.sandboxAvailable !== false;
  const currentMode: LoopIsolationMode = isRemote
    ? effectiveIsolationMode(settings)
    : 'project_worktree';
  const isolationHint = !isRemote
    ? 'Sandbox per run runs on Linux SSH hosts. Loops on This Mac run in an isolated project worktree.'
    : !sandboxSupported
      ? 'Rootless Podman is not available on this SSH host yet. Runs use an isolated project worktree.'
      : currentMode === 'sandbox_per_run'
        ? 'Each Run executes in a fresh rootless Podman container with a clean Git clone and exports a patch checkpoint.'
        : 'Runs execute in a dedicated Git worktree on the SSH host.';

  const selectIsolation = (nextMode: LoopIsolationMode): void => {
    if (!isRemote && nextMode === 'sandbox_per_run') return;
    if (nextMode === 'sandbox_per_run' && !sandboxSupported) return;
    onUpdate({
      settings: {
        ...settings,
        isolationMode: nextMode,
        sandboxProfile: nextMode === 'sandbox_per_run'
          ? (settings.sandboxProfile ?? host?.capabilities?.sandboxProfile ?? DEFAULT_SANDBOX_PROFILE)
          : null,
      },
    });
  };

  return (
    <>
      {section !== 'worktree' && (
        <Panel
          title="Budget"
          hint="The whole pursuit must finish inside this time, so the next time always starts on a free Loop."
        >
          <PanelRow
            label="Time limit"
            hint={
              budgetMaximum(draft) >= 60
                ? `Up to ${formatDuration(budgetMaximum(draft))} with these times.`
                : 'Space scheduled times at least 15 minutes apart.'
            }
            control={(
              <div className="quiet-selector w-40">
                <Selector
                  label="Time limit per pursuit"
                  isLabelHidden
                  size="sm"
                  isDisabled={disabled}
                  value={String(draft.timeLimitSeconds)}
                  onChange={(value) => onUpdate({ timeLimitSeconds: Number(value) })}
                  options={budgetChoices(draft).map((seconds) => ({
                    value: String(seconds),
                    label: formatDuration(seconds),
                  }))}
                />
              </div>
            )}
          />
          <PanelRow label="Runs" control={<span className="type-caption text-foreground">Up to 100 per pursuit</span>} />
        </Panel>
      )}
      {section !== 'budget' && (
        <Panel title="Isolation and work tree">
          <PanelRow
            label="Isolation"
            hint={isolationHint}
            control={(
              <div
                role="radiogroup"
                aria-label="Isolation"
                className="flex h-7 shrink-0 items-center gap-0.5 rounded-sm border border-border bg-muted/60 p-0.5"
              >
                {ISOLATION_OPTIONS.map((option) => {
                  const active = currentMode === option.value;
                  const optionDisabled = disabled || (option.value === 'sandbox_per_run' && !sandboxSupported);
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={optionDisabled}
                      onClick={() => selectIsolation(option.value)}
                      className={
                        'h-6 rounded-sm px-2 type-button transition-colors duration-(--duration-fast) '
                        + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 '
                        + (active
                          ? 'border border-border-strong bg-card font-medium text-foreground'
                          : 'border border-transparent text-muted-foreground interactive-surface hover:text-foreground')
                      }
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            )}
          />
          <div className="px-3.5 py-3">
            <label className="flex items-center gap-2 type-caption text-foreground">
              <input
                type="checkbox"
                disabled={disabled}
                checked={settings.deleteWorkspaceOnAchieved}
                onChange={(event) => onUpdate({
                  settings: { ...settings, deleteWorkspaceOnAchieved: event.target.checked },
                })}
                className="accent-primary"
              />
              Delete this work tree after the goal is achieved
            </label>
            <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">
              Archived safely and restorable. Kept if you turn this off, and shown in the sidebar with a Loop icon.
            </p>
          </div>
        </Panel>
      )}
    </>
  );
}
