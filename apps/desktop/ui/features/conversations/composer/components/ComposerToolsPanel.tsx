import { Check, Paperclip, Waypoints } from 'lucide-react';

import type { ComposerToolsPanelProps } from '../hooks/useComposerTools.js';

const row =
  'flex h-10 w-full items-center gap-2.5 rounded-sm px-2 text-left type-caption text-foreground outline-none ' +
  'transition-colors duration-(--duration-fast) interactive-surface focus-visible:bg-accent';

/**
 * The "+" menu, attached to the top of the prompt box like the other composer surfaces.
 * Two rows only: add files and images, and Swarm.
 */
export function ComposerToolsPanel({
  layout,
  open,
  panelId,
  rootRef,
  swarmOn,
  swarmDisabledReason,
  onAddFiles,
  onToggleSwarm,
}: ComposerToolsPanelProps & { layout: 'home' | 'docked' }) {
  if (!open) return null;
  return (
    <div
      ref={rootRef}
      id={panelId}
      role="menu"
      aria-label="Prompt tools"
      className={'-mb-px flex flex-col self-stretch rounded-t-card border border-b-0 border-border-strong bg-card p-1 shadow-floating '
        + (layout === 'home' ? 'mx-4' : 'mx-3')}
    >
      <button type="button" role="menuitem" onClick={onAddFiles} className={row}>
        <Paperclip aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <span className="shrink-0 font-medium">Add files &amp; images</span>
        <span className="min-w-0 truncate text-muted-foreground">Upload from this computer</span>
      </button>
      {swarmOn !== null && (
        <button type="button" role="menuitemcheckbox" aria-checked={swarmOn} disabled={!!swarmDisabledReason}
          title={swarmDisabledReason ?? undefined} onClick={onToggleSwarm} className={row + ' disabled:cursor-not-allowed disabled:opacity-60'}>
          <Waypoints aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
          <span className="shrink-0 font-medium">Swarm</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{swarmDisabledReason ?? 'Split big tasks across agents'}</span>
          {swarmOn && <Check aria-hidden="true" className="size-4 shrink-0 text-primary" strokeWidth={2} />}
        </button>
      )}
    </div>
  );
}
