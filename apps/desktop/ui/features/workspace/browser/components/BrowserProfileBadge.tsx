import { Tooltip } from '@astryxdesign/core/Tooltip';

import { ProfileAvatar } from '../../../../components/ProfileAvatar.js';
import type { BrowserProfile } from '../../../../platform/tauri/browser-profiles.js';

interface BrowserProfileBadgeProps {
  /** The profile the browser uses now; nothing shows until it is known. */
  profile: BrowserProfile | null;
  /** Whether the menu it opens is open. */
  expanded: boolean;
  /** Opens the browser menu, which lists the profiles. */
  onClick: () => void;
}

/**
 * The picture of the profile the browser uses, so it is always clear who the
 * pages see, and the way to switch profiles.
 */
export function BrowserProfileBadge({ profile, expanded, onClick }: BrowserProfileBadgeProps): React.JSX.Element | null {
  if (!profile) return null;

  const who = profile.email ? `${profile.name} (${profile.email})` : profile.name;
  return (
    <Tooltip content={`Profile: ${who}`} hasHoverIndication={false}>
      <button
        type="button"
        onClick={onClick}
        className={`flex size-6 shrink-0 items-center justify-center rounded-sm transition-colors interactive-surface ${expanded ? 'bg-muted' : ''}`}
        aria-label={`Browser profile: ${who}`}
        aria-haspopup="menu"
        aria-expanded={expanded}
      >
        <ProfileAvatar url={profile.picture} name={profile.name} size="sm" />
      </button>
    </Tooltip>
  );
}
