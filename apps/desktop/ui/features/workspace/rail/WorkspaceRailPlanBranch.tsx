import { Icon } from '@astryxdesign/core/Icon';
import type { ReactNode } from 'react';

import { BackGlyph } from '../../../components/icons/index.js';

interface WorkspaceRailPlanBranchProps {
  inspecting: boolean;
  onShowList: () => void;
  onInspectorHostChange?: (host: HTMLDivElement | null) => void;
  children: ReactNode;
}

/** Keeps a Plan inspector mounted beside its Plan list. */
export function WorkspaceRailPlanBranch({ inspecting, onShowList, onInspectorHostChange, children }: WorkspaceRailPlanBranchProps): React.JSX.Element {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {inspecting ? (
        <>
          <div className="flex h-9 shrink-0 items-center border-b border-border px-2">
            <button
              type="button"
              aria-label="All plans"
              onClick={onShowList}
              className="flex h-7 items-center gap-1.5 rounded-sm px-2 type-button text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            >
              <Icon icon={BackGlyph} size="xsm" color="inherit" />
              <span>All plans</span>
            </button>
          </div>
          <div ref={onInspectorHostChange} className="min-h-0 flex-1 overflow-hidden" />
        </>
      ) : children}
    </div>
  );
}
