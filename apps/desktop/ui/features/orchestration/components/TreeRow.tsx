import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph, ChevronRightGlyph } from '../../../components/icons/index.js';
import { SemanticToken } from '../../../components/SemanticToken.js';
import { HarnessIcon } from '../../agents/public.js';
import { directChildrenSummary, rollupLiveness, type OrchestrationTreeNode } from '../model/tree.js';
import { resolveWorkerLivenessToken } from '../model/worker-token.js';
import { SaveAsRoleMenuItem } from './SaveAsRoleMenuItem.js';

const GUTTER_PX = 12;
const INDENT_PX = 16;
/** The 16px expand arrow or logo, and the 8px gap after it. */
const LEADING_PX = 24;

function rowInsetPx(depth: number): number {
  return GUTTER_PX + Math.max(depth - 1, 0) * INDENT_PX;
}

/** Where a row's name starts, so what sits beneath a row lines up with it. */
export function nameInsetPx(depth: number, hasChildren: boolean): number {
  return rowInsetPx(depth) + (hasChildren ? LEADING_PX : 0) + LEADING_PX;
}

export interface TreeRowProps {
  node: OrchestrationTreeNode;
  expanded?: boolean;
  hasChildren?: boolean;
  onOpen?: () => void;
  onToggle?: () => void;
  /** Offered only for a worker made on the fly. */
  onSaveAsRole?: () => void;
}

/**
 * One agent in the tree panel: its logo, name and state, vertically centred on one row, with what
 * it is doing beneath its name. Rows are edge to edge with no dividers; hover is the only chrome.
 */
export function TreeRow({
  node,
  expanded = false,
  hasChildren = node.children.length > 0,
  onOpen,
  onToggle,
  onSaveAsRole,
}: TreeRowProps): React.JSX.Element {
  const liveness = hasChildren && !expanded ? rollupLiveness(node) : node.worker.liveness;
  const status = resolveWorkerLivenessToken(liveness);
  const { worker } = node;
  const detail = node.headline ?? (hasChildren ? directChildrenSummary(node.children) : null);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if ((event.key === 'Enter' || event.key === ' ') && onOpen) {
      event.preventDefault();
      onOpen();
      return;
    }
    if (event.key === 'ArrowRight' && hasChildren && !expanded && onToggle) {
      event.preventDefault();
      onToggle();
      return;
    }
    if (event.key === 'ArrowLeft' && hasChildren && expanded && onToggle) {
      event.preventDefault();
      onToggle();
    }
  };

  return (
    <div
      role="treeitem"
      aria-level={Math.max(node.depth, 1)}
      {...(hasChildren ? { 'aria-expanded': expanded } : {})}
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={onKeyDown}
      style={{ paddingLeft: rowInsetPx(node.depth) }}
      className="group/tree-row flex w-full min-w-0 items-center gap-2 py-2 pr-3 text-left outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
    >
      {hasChildren ? (
        <button
          type="button"
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.worker.title}`}
          tabIndex={-1}
          onClick={(event) => {
            event.stopPropagation();
            onToggle?.();
          }}
          className="flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        </button>
      ) : null}
      <HarnessIcon harnessId={worker.harnessId} label="" size="md" />
      <div className="min-w-0 flex-1">
        <span className="block truncate type-caption text-foreground">{worker.title}</span>
        {detail && <span className="block truncate type-micro text-muted-foreground">{detail}</span>}
      </div>
      {worker.roleSource === 'adhoc' && onSaveAsRole && <SaveAsRoleMenuItem saved={Boolean(worker.savedRoleId)} onSelect={onSaveAsRole} />}
      <SemanticToken tone={status.tone} label={status.label} className="shrink-0" />
    </div>
  );
}
