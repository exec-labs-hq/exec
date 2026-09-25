import { Icon } from '@astryxdesign/core/Icon';

import { ProfileGlyph } from './icons/index.js';

export interface ProfileAvatarProps {
  /** Image URL (including `data:` URLs). Falls back to a person glyph. */
  url: string | null | undefined;
  /** Accessible name; the avatar is decorative when a label is shown beside it. */
  name: string;
  /** `sm` fits a 24px toolbar button; `md` matches settings account rows. */
  size?: 'sm' | 'md';
}

const SIZE_CLASS = { sm: 'size-4', md: 'size-7' } as const;

/** A round account picture, the same look everywhere an account is shown. */
export function ProfileAvatar({ url, name, size = 'md' }: ProfileAvatarProps): React.JSX.Element {
  if (!url) {
    return (
      <span
        className={`flex ${SIZE_CLASS[size]} shrink-0 items-center justify-center rounded-pill bg-muted text-icon-secondary`}
        title={name}
      >
        <Icon icon={ProfileGlyph} size={size === 'sm' ? 'xsm' : 'sm'} color="inherit" />
      </span>
    );
  }
  return (
    <img
      src={url}
      alt=""
      aria-hidden="true"
      className={`${SIZE_CLASS[size]} shrink-0 rounded-pill border border-border object-cover`}
      title={name}
    />
  );
}
