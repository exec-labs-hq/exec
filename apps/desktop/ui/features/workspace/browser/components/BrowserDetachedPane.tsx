import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { OpenRefGlyph } from '../../../../components/icons/index.js';

interface BrowserDetachedPaneProps {
  url: string;
  onReturn: () => void;
}

/** What a browser pane shows while its page lives in its own window. */
export function BrowserDetachedPane({ url, onReturn }: BrowserDetachedPaneProps): React.JSX.Element {
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-background px-6 text-center">
      <span aria-hidden="true" className="text-icon-secondary">
        <Icon icon={OpenRefGlyph} size="sm" color="inherit" />
      </span>
      <div className="flex max-w-[320px] flex-col gap-1">
        <p className="text-[12px] font-medium text-foreground">Open in a separate window</p>
        {url && <p className="truncate text-[11px] text-muted-foreground">{url}</p>}
      </div>
      <Button label="Bring back here" variant="secondary" size="sm" onClick={onReturn} />
    </div>
  );
}
