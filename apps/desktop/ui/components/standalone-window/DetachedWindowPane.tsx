import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { OpenRefGlyph } from '../icons/index.js';

interface DetachedWindowPaneProps {
  /** What lives in the other window: an address, a canvas name. */
  detail: string;
  onReturn: () => void;
}

/** What a workspace pane shows while its content lives in its own window. */
export function DetachedWindowPane({ detail, onReturn }: DetachedWindowPaneProps): React.JSX.Element {
  return (
    <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-background px-6 text-center">
      <span aria-hidden="true" className="text-icon-secondary">
        <Icon icon={OpenRefGlyph} size="sm" color="inherit" />
      </span>
      <div className="flex max-w-[320px] flex-col gap-1">
        <p className="text-[12px] font-medium text-foreground">Open in a separate window</p>
        {detail && <p className="truncate text-[11px] text-muted-foreground">{detail}</p>}
      </div>
      <Button label="Bring back here" variant="secondary" size="sm" onClick={onReturn} />
    </div>
  );
}
