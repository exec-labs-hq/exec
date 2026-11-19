import type { PrPageInfo } from '../../../../platform/tauri/git/pull-request-types.js';
import { Action } from './SourceControlControls.js';
export function LoadMore({
  page,
  busy,
  onLoad,
}: {
  page: PrPageInfo;
  busy: boolean;
  onLoad: () => void;
}): React.JSX.Element | null {
  return page.hasNextPage ? (
    <div className="flex justify-center py-2">
      <Action disabled={busy || !page.endCursor} onClick={onLoad}>
        Load more
      </Action>
    </div>
  ) : null;
}
