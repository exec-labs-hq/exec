import { Icon } from '@astryxdesign/core/Icon';

import { CaptionsGlyph, MusicGlyph, VideoFileGlyph } from '../../../../components/icons/index.js';

const TICKS = [0, 3, 6, 9, 12, 15] as const;
const WAVE = Array.from({ length: 110 }, (_, i) => 14 + Math.round(Math.abs(Math.sin(i * 0.9) * Math.cos(i * 0.23) + Math.sin(i * 2.3) * 0.25) * 62));
const PLAYHEAD = 27;

interface Clip { readonly start: number; readonly end: number; readonly label: string; readonly tone: string }
const LANES = [
  { icon: VideoFileGlyph, clips: [
    { start: 0, end: 36, label: 'Hero', tone: 'bg-agent/30' },
    { start: 36, end: 70, label: 'Products', tone: 'bg-agent/20' },
    { start: 70, end: 100, label: 'Checkout', tone: 'bg-agent/30' },
  ] satisfies Clip[] },
  { icon: CaptionsGlyph, clips: [
    { start: 4, end: 30, label: 'Meet Ember', tone: 'bg-foreground/15' },
    { start: 72, end: 96, label: 'Shop beans', tone: 'bg-foreground/15' },
  ] satisfies Clip[] },
] as const;

/** A timeline of dummy clips, a waveform lane and a playhead. Static: the real lanes need the timeline engine. */
export function VideoTimeline(): React.JSX.Element {
  return (
    <div className="relative flex h-[150px] shrink-0 flex-col border-t border-border bg-sidebar/55">
      <div className="flex h-5 shrink-0 border-b border-border pl-9">
        <div className="relative flex-1">
          {TICKS.map((t) => (
            <span key={t} className="absolute top-1 -translate-x-1/2 font-mono type-micro tabular-nums text-muted-foreground" style={{ left: `${(t / 15) * 90 + 5}%` }}>{t}s</span>
          ))}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1 py-1.5">
        {LANES.map(({ icon, clips }, lane) => (
          <div key={lane} className="flex h-8 items-center">
            <span className="flex w-9 shrink-0 justify-center text-muted-foreground"><Icon icon={icon} size="xsm" color="inherit" /></span>
            <div className="relative h-full flex-1 pr-2">
              {clips.map((c) => (
                <span key={c.label} className={`absolute flex h-full items-center truncate rounded-sm border border-border px-1.5 type-micro text-foreground ${c.tone}`} style={{ left: `${c.start}%`, width: `calc(${c.end - c.start}% - 2px)` }}>{c.label}</span>
              ))}
            </div>
          </div>
        ))}
        <div className="flex h-8 items-center">
          <span className="flex w-9 shrink-0 justify-center text-muted-foreground"><Icon icon={MusicGlyph} size="xsm" color="inherit" /></span>
          <div className="mr-2 flex h-full flex-1 items-center justify-between overflow-hidden rounded-sm border border-border bg-foreground/5 px-1.5">
            {WAVE.map((h, i) => <span key={i} className="w-[2px] shrink-0 rounded-pill bg-agent/55" style={{ height: `${h}%` }} />)}
          </div>
        </div>
      </div>
      <span className="pointer-events-none absolute bottom-0 top-0 w-px bg-agent" style={{ left: `calc(36px + (100% - 44px) * ${PLAYHEAD / 100})` }}>
        <span className="absolute -left-[3px] top-0 size-[7px] rounded-pill bg-agent" />
      </span>
    </div>
  );
}
