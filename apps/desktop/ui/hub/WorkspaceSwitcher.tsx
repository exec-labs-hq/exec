/**
 * WorkspaceSwitcher — the Claude-style segmented Work/Code control that sits at
 * the very top of the command-center rail and is the app's primary navigation.
 * Renders: two segments (Work / Code) with a single sliding "indicator" glass
 * pill that animates under the active segment.
 * Why: the redesign makes mode the top-level axis of the app (planning vs
 * execution); the switcher must read as premium and instantly legible, and the
 * indicator must GLIDE (never hard-cut) so switching feels native-macOS.
 * How it fits: Sidebar renders it; `mode` comes from HubApp state and `onChange`
 * flips it. The component holds no state — parent owns `mode` so the workspace
 * content region and the switcher stay in lockstep.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { CodeGlyph, WorkGlyph } from '../shared/icons.js';

/** The two workspace modes. Kept as a string union so HubApp can route on it. */
export type WorkspaceMode = 'work' | 'code';

/** Segment order + labels — index drives the indicator's translateX. Code is
 * first (the app opens into the execution/artifact surface). */
const SEGMENTS: ReadonlyArray<readonly [WorkspaceMode, string, typeof WorkGlyph]> = [
  ['code', 'Code', CodeGlyph],
  ['work', 'Work', WorkGlyph],
];

export interface WorkspaceSwitcherProps {
  mode: WorkspaceMode;
  onChange: (mode: WorkspaceMode) => void;
}

/**
 * The segmented control. The track is one relative flex row; the indicator is
 * an absolutely-positioned half-width glass pill translated to the active
 * segment. Arrow keys move between segments (role=tablist) and the whole track
 * shares one focus-visible ring per segment button.
 */
export function WorkspaceSwitcher({ mode, onChange }: WorkspaceSwitcherProps): React.JSX.Element {
  const activeIndex = SEGMENTS.findIndex(([m]) => m === mode);

  /** Left/Right arrows cycle the segments (tablist keyboard contract). */
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const next = e.key === 'ArrowRight' ? 1 : -1;
    const idx = (activeIndex + next + SEGMENTS.length) % SEGMENTS.length;
    const seg = SEGMENTS[idx];
    if (seg) onChange(seg[0]);
  };

  return (
    <div
      role="tablist"
      aria-label="Workspace mode"
      onKeyDown={onKeyDown}
      className="relative flex rounded-full border border-stroke bg-surface-raised p-[3px]"
    >
      {/* Sliding glass indicator: half the track minus the 3px padding on each
          side; translateX by the active index. --ease-segment gives the gentle
          overshoot so the swap is FELT; reduced-motion zeroes --dur-segment. */}
      <span
        aria-hidden="true"
        className={
          'pointer-events-none absolute inset-y-[3px] left-[3px] w-[calc(50%-3px)] rounded-full ' +
          'bg-surface-raised-strong shadow-[0_1px_2px_rgba(0,0,0,0.25)] ' +
          'border border-white/10 transition-transform duration-(--dur-segment) ease-segment'
        }
        style={{ transform: `translateX(${activeIndex * 100}%)` }}
      />
      {SEGMENTS.map(([m, label, glyph]) => {
        const active = m === mode;
        return (
          <button
            key={m}
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(m)}
            className={
              'relative z-10 flex flex-1 cursor-pointer items-center justify-center gap-1.5 ' +
              'rounded-full py-1 text-[12.5px] font-medium transition-colors duration-(--dur-fade) ' +
              'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ' +
              'focus-visible:outline-accent-agent ' +
              (active ? 'text-text-primary' : 'text-text-dim hover:text-text-primary')
            }
          >
            <Icon icon={glyph} size="sm" color={active ? 'primary' : 'secondary'} />
            {label}
          </button>
        );
      })}
    </div>
  );
}
