import { Waypoints, X } from 'lucide-react';

/**
 * Shows that Swarm is on for this chat, and turns it off.
 *
 * At rest it is only the icon, so the picker row stays quiet. On hover or keyboard focus it opens
 * leftwards into the icon, the word Swarm and a close mark, which says that choosing it turns Swarm
 * off. It opens over its neighbours from a fixed slot, so nothing in the row moves when it opens.
 */
export function ComposerSwarmChip({ onDisable, disabledReason }: { onDisable: () => void; disabledReason?: string | null }): React.JSX.Element {
  return (
    <span className="relative size-6 shrink-0">
      <button
        type="button"
        onClick={onDisable}
        disabled={!!disabledReason}
        title={disabledReason ?? undefined}
        aria-label="Turn off Swarm"
        className="group absolute right-0 top-0 z-10 inline-flex h-6 items-center rounded-pill text-primary outline-none hover:bg-card focus-visible:bg-card focus-visible:ring-2 focus-visible:ring-ring/70"
      >
        <span
          aria-hidden="true"
          className="absolute inset-0 rounded-pill bg-primary/15 opacity-0 transition-opacity duration-(--duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100"
        />
        <span aria-hidden="true" className="relative grid size-6 shrink-0 place-items-center">
          <Waypoints className="size-3.5" strokeWidth={1.75} />
        </span>
        <span
          aria-hidden="true"
          className="relative max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-[max-width,opacity] duration-(--duration-fast) type-caption font-medium group-hover:max-w-16 group-hover:opacity-100 group-focus-visible:max-w-16 group-focus-visible:opacity-100"
        >
          Swarm
        </span>
        <span
          aria-hidden="true"
          className="relative grid size-4 max-w-0 shrink-0 place-items-center overflow-hidden rounded-pill bg-primary text-primary-foreground opacity-0 transition-[max-width,margin,opacity] duration-(--duration-fast) group-hover:ml-1.5 group-hover:mr-1.5 group-hover:max-w-4 group-hover:opacity-100 group-focus-visible:ml-1.5 group-focus-visible:mr-1.5 group-focus-visible:max-w-4 group-focus-visible:opacity-100"
        >
          <X className="size-2.5 shrink-0" strokeWidth={3} />
        </span>
      </button>
    </span>
  );
}
