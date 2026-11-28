import { useId } from 'react';
import { appearanceLook, resolveAppearanceId } from '../entities/harness/model/personal-appearance.js';
import { BOT_SHAPE_PATHS } from './bot-shapes.js';

const SIZES = { xs: 20, sm: 24, md: 28, lg: 40 } as const;

export interface BotAvatarProps {
  preset?: string | null; size?: keyof typeof SIZES; label?: string; animated?: boolean;
  /** Every bot moves by default (see `styles/bot-avatar-motion.css` and `useBotGaze`); pass false for
   *  a still preview. `seed`, such as the bot's id, gives it its own mood and rhythm. */
  lively?: boolean; seed?: string;
}

const EYES = 'M9.9 11.3H14.1A2.5 2.5 0 1 1 14.1 12.7H9.9A2.5 2.5 0 1 1 9.9 11.3Z';

/** Idle personalities; see `styles/bot-avatar-motion.css`. */
const MOODS = ['bouncy', 'curious', 'nodder', 'spinner'] as const;

/** A stable mood and offset per bot, so a list of bots is varied and never moves in unison. */
function personality(seed: string): { mood: string; style: React.CSSProperties } {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  return {
    mood: MOODS[hash % MOODS.length]!,
    style: { '--bot-rhythm': `-${(hash >>> 3) % 14000}ms` } as React.CSSProperties,
  };
}

/** Alive by default; Voice's call mark uses the shared mascot's motion (`animated`) instead. */
export function BotAvatar({ preset, size = 'sm', label, animated = false, lively = true, seed }: BotAvatarProps): React.JSX.Element {
  const key = resolveAppearanceId(preset);
  const { shape, color } = appearanceLook(key);
  const body = BOT_SHAPE_PATHS[shape];
  const clipId = `bot-clip-${useId().replace(/\W/g, '')}`;
  const alive = lively && !animated ? personality(seed ?? key) : null;
  return (
    <svg viewBox="0 0 32 32" width={SIZES[size]} height={SIZES[size]} className={`bot-avatar shrink-0 ${lively ? 'overflow-visible' : ''}`}
      data-preset={key} data-shape={shape} data-color={color} data-animated={animated || undefined}
      data-lively={alive ? true : undefined} data-mood={alive?.mood} style={alive?.style} role={label ? 'img' : undefined} aria-label={label}
      aria-hidden={label ? undefined : true} focusable="false">
      <g className={lively && !animated ? 'bot-avatar-perk' : undefined}>
      <g className={animated ? 'pill-loader-head' : lively ? 'bot-avatar-head' : undefined}>
        <clipPath id={clipId}><path d={body} /></clipPath>
        <path d={body} transform="translate(0 1)" className="bot-avatar-rim" />
        <path d={body} className="bot-avatar-shell" />
        {/* Lit top and right facets, clipped to whatever the outline is. */}
        <path d="M0 0H32V9H0ZM25.5 9H32V32H25.5Z" clipPath={`url(#${clipId})`} className="bot-avatar-bevel" />
        <rect x="6.5" y="10.5" width="19" height="14" rx="5.5" className="bot-avatar-visor-rim" />
        <rect x="7.5" y="11.5" width="17" height="12" rx="4.5" className="bot-avatar-visor" />
        {animated ? <g transform="translate(4 5.5)">
          <g className="bot-avatar-eyes pill-loader-eyes">
            <path d="M7.5 11.3H16.5V12.7H7.5Z" />
            <circle cx="7.5" cy="12" r="2.5" className="pill-loader-eye pill-loader-eye-left" />
            <circle cx="16.5" cy="12" r="2.5" className="pill-loader-eye pill-loader-eye-right" />
          </g>
        </g> : lively ? <g transform="translate(4 5.5)">
          <g className="bot-avatar-gaze"><g className="bot-avatar-glance"><path d={EYES} className="bot-avatar-eyes bot-avatar-blink" /></g></g>
        </g> : <path d={EYES} transform="translate(4 5.5)" className="bot-avatar-eyes" />}
        <g clipPath={`url(#${clipId})`}>
          <path d="M10 6.5H18" className="bot-avatar-glint" />
          <circle cx="23" cy="7" r="0.7" className="bot-avatar-detail" />
        </g>
      </g>
      </g>
    </svg>
  );
}
