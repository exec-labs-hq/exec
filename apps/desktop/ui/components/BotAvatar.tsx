import { useId } from 'react';
import { appearanceLook, resolveAppearanceId } from '../entities/harness/model/personal-appearance.js';
import { BOT_SHAPE_PATHS } from './bot-shapes.js';

const SIZES = { xs: 20, sm: 24, md: 28, lg: 40 } as const;

export interface BotAvatarProps { preset?: string | null; size?: keyof typeof SIZES; label?: string; animated?: boolean }

const EYES = 'M9.9 11.3H14.1A2.5 2.5 0 1 1 14.1 12.7H9.9A2.5 2.5 0 1 1 9.9 11.3Z';

/** Static by default; active Voice surfaces opt into the shared mascot's CSS motion. */
export function BotAvatar({ preset, size = 'sm', label, animated = false }: BotAvatarProps): React.JSX.Element {
  const key = resolveAppearanceId(preset);
  const { shape, color } = appearanceLook(key);
  const body = BOT_SHAPE_PATHS[shape];
  const clipId = `bot-clip-${useId().replace(/\W/g, '')}`;
  return (
    <svg viewBox="0 0 32 32" width={SIZES[size]} height={SIZES[size]} className="bot-avatar shrink-0"
      data-preset={key} data-shape={shape} data-color={color} data-animated={animated || undefined} role={label ? 'img' : undefined} aria-label={label}
      aria-hidden={label ? undefined : true} focusable="false">
      <g className={animated ? 'pill-loader-head' : undefined}>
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
        </g> : <path d={EYES} transform="translate(4 5.5)" className="bot-avatar-eyes" />}
        <g clipPath={`url(#${clipId})`}>
          <path d="M10 6.5H18" className="bot-avatar-glint" />
          <circle cx="23" cy="7" r="0.7" className="bot-avatar-detail" />
        </g>
      </g>
    </svg>
  );
}
