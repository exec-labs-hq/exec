import { ExecWordmark } from '../../../../components/ExecWordmark.js';
import type { BrowserProfile } from '../../../../platform/tauri/browser-profiles.js';

interface BrowserStartPageProps {
  /** The profile in use, shown once known. */
  profile: BrowserProfile | null;
}

/**
 * What a new tab shows before it goes anywhere. It loads no website: the
 * address bar above is the way on. Its lines rise in once (`browser-start`).
 */
export function BrowserStartPage({ profile }: BrowserStartPageProps): React.JSX.Element {
  const identity = profile ? [profile.email, profile.name].filter(Boolean).join(' · ') : '';
  return (
    <div className="browser-start absolute inset-0 flex select-none flex-col items-center justify-center gap-1.5 bg-background">
      <ExecWordmark />
      <p className="type-caption text-muted-foreground">Browse, research, and build</p>
      {identity && (
        <p className="type-hint normal-case tracking-normal text-muted-foreground/70">{identity}</p>
      )}
    </div>
  );
}
