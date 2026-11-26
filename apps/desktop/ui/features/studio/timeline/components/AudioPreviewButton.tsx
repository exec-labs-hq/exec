import { Icon } from '@astryxdesign/core/Icon';
import { Spinner } from '@astryxdesign/core/Spinner';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { PauseGlyph, PlayGlyph } from '../../../../components/icons/index.js';
import type { AudioPreview, AudioPreviewItem } from '../runtime/useAudioPreview.js';

export function AudioPreviewButton({ item, preview }: { readonly item: AudioPreviewItem; readonly preview: AudioPreview }) {
  const active = preview.state?.id === item.id ? preview.state : null;
  const loading = active?.status === 'loading';
  const playing = active?.status === 'playing';
  const action = loading ? 'Cancel preview of' : playing ? 'Pause' : active?.status === 'paused' ? 'Resume' : 'Play';
  const label = `${action} ${item.label}`;
  const duration = active?.duration ?? 0;
  const elapsed = Math.min(active?.elapsed ?? 0, duration);
  const fraction = duration > 0 ? elapsed / duration : 0;

  return (
    <div className="relative grid h-8 w-11 shrink-0 place-items-center">
      {active && duration > 0 && active.status !== 'error' && (
        <svg
          viewBox="0 0 32 32"
          role="progressbar"
          aria-label={`${item.label} preview progress`}
          aria-valuemin={0}
          aria-valuemax={duration}
          aria-valuenow={elapsed}
          className="pointer-events-none absolute size-8 -rotate-90 text-primary"
        >
          <circle cx="16" cy="16" r="14" fill="none" stroke="currentColor" strokeWidth="1.5" className="opacity-25" />
          <circle
            cx="16"
            cy="16"
            r="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            pathLength="1"
            strokeDasharray="1"
            strokeDashoffset={1 - fraction}
            className="motion-safe:transition-all motion-safe:duration-(--duration-fast) motion-safe:ease-linear"
          />
        </svg>
      )}
      <Tooltip content={label} hasHoverIndication={false}>
        <button
          type="button"
          aria-label={label}
          className={`grid size-6 cursor-pointer place-items-center rounded-pill border border-border/60 bg-secondary transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            active ? 'text-primary' : 'text-foreground hover:text-foreground'
          }`}
          onClick={(event) => { void preview.toggle(item, event.currentTarget.ownerDocument); }}
        >
          {loading ? (
            <Spinner size="sm" shade="inherit" aria-hidden="true" />
          ) : (
            <span aria-hidden="true" className="inline-flex">
              <Icon icon={playing ? PauseGlyph : PlayGlyph} size="xsm" color="inherit" />
            </span>
          )}
        </button>
      </Tooltip>
    </div>
  );
}

export function audioPreviewTime(preview: AudioPreview | undefined, id: string, fallback: string): string {
  const state = preview?.state;
  if (state?.id !== id || state.status === 'error' || state.duration <= 0) return fallback;
  return `${formatSeconds(state.elapsed)} / ${formatSeconds(state.duration)}`;
}

function formatSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
