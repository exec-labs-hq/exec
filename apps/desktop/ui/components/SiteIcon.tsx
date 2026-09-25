import { Icon } from '@astryxdesign/core/Icon';

import { BrowserGlyph } from './icons/index.js';

export interface SiteIconProps {
  /** The site's icon as a URL (usually `data:`); a globe shows without one. */
  url: string | null | undefined;
}

/** A site's small icon beside its name, as a browser lists sites. */
export function SiteIcon({ url }: SiteIconProps): React.JSX.Element {
  return (
    <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center text-icon-secondary">
      {url ? (
        <img src={url} alt="" className="size-4 rounded-sm object-contain" />
      ) : (
        <Icon icon={BrowserGlyph} size="xsm" color="inherit" />
      )}
    </span>
  );
}
