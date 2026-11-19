const SIZES = { xs: 20, sm: 24, md: 28, lg: 40 } as const;

export interface BotAvatarProps { preset?: string | null; size?: keyof typeof SIZES; label?: string; animated?: boolean }

// Recognizable shell outlines at rail size. The face keeps the original eye geometry.
const SHELLS: Readonly<Record<string, { body: string; bevel: string }>> = {
  teal: {
    body: 'M7 5H25L29 9V24L25 28H7L3 24V9Z',
    bevel: 'M7 5H25L29 9H7L3 13V9ZM25 9H29V24L25 28Z',
  },
  coral: {
    body: 'M9 4H25L30 9V22L23 28H3V10Z',
    bevel: 'M9 4H25L30 9H9L3 15V10ZM25 9H30V22L25 26Z',
  },
  violet: {
    body: 'M10 3H22L28 9V23L22 29H10L4 23V9Z',
    bevel: 'M10 3H22L28 9H10L4 15V9ZM23 9H28V23L23 28Z',
  },
  blue: {
    body: 'M7 7L25 3L31 15L25 27L7 25L2 16Z',
    bevel: 'M7 7L25 3L31 15L25 11L8 13L2 16ZM25 11L31 15L25 27L23 23Z',
  },
  amber: {
    body: 'M3 4H10V7H22V4H29V27H22V25H10V27H3Z',
    bevel: 'M3 4H10V7H22V4H29V9H7V27H3ZM25 9H29V27H25Z',
  },
  rose: {
    body: 'M5 6H23L29 12V26H11L5 20Z',
    bevel: 'M5 6H23L29 12H11L5 18ZM25 12H29V26H25Z',
  },
  slate: {
    body: 'M12 3H27V20L18 29H4V12Z',
    bevel: 'M12 3H27V8H13L4 17V12ZM23 8H27V20L23 24Z',
  },
  mint: {
    body: 'M9 4H23L29 10V19L23 27H9L3 19V10Z',
    bevel: 'M9 4H23L29 10H9L3 16V10ZM25 10H29V19L23 27L23 22Z',
  },
};
const EYES = 'M9.9 11.3H14.1A2.5 2.5 0 1 1 14.1 12.7H9.9A2.5 2.5 0 1 1 9.9 11.3Z';

/** Static by default; active Voice surfaces opt into the shared mascot's CSS motion. */
export function BotAvatar({ preset, size = 'sm', label, animated = false }: BotAvatarProps): React.JSX.Element {
  const key = preset && Object.hasOwn(SHELLS, preset) ? preset : 'slate';
  const shell = SHELLS[key]!;
  return (
    <svg viewBox="0 0 32 32" width={SIZES[size]} height={SIZES[size]} className="bot-avatar shrink-0"
      data-preset={key} data-animated={animated || undefined} role={label ? 'img' : undefined} aria-label={label}
      aria-hidden={label ? undefined : true} focusable="false">
      <g className={animated ? 'pill-loader-head' : undefined}>
        <path d={shell.body} transform="translate(0 1)" className="bot-avatar-rim" />
        <path d={shell.body} className="bot-avatar-shell" />
        <path d={shell.bevel} className="bot-avatar-bevel" />
        <rect x="6.5" y="10.5" width="19" height="14" rx="5.5" className="bot-avatar-visor-rim" />
        <rect x="7.5" y="11.5" width="17" height="12" rx="4.5" className="bot-avatar-visor" />
        {animated ? <g transform="translate(4 5.5)">
          <g className="bot-avatar-eyes pill-loader-eyes">
            <path d="M7.5 11.3H16.5V12.7H7.5Z" />
            <circle cx="7.5" cy="12" r="2.5" className="pill-loader-eye pill-loader-eye-left" />
            <circle cx="16.5" cy="12" r="2.5" className="pill-loader-eye pill-loader-eye-right" />
          </g>
        </g> : <path d={EYES} transform="translate(4 5.5)" className="bot-avatar-eyes" />}
        <path d="M10 6.5H18" className="bot-avatar-glint" />
        <circle cx="23" cy="7" r="0.7" className="bot-avatar-detail" />
      </g>
    </svg>
  );
}
